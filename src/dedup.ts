import type { Env } from "./env.js";
import { DEDUP_AUTO_MERGE, DEDUP_LLM_THRESHOLD } from "./env.js";
import { extractAiText, cleanJsonResponse, embed } from "./ai.js";
import { cosineDistance, sql, eq, and } from "drizzle-orm";
import { nodeTypes, nodes, tags as tagsTable } from "./schema.js";
import type { Database } from "./database.js";
import { getPrimaryField, buildEmbedText } from "./validation.js";

// --- resolveNodeType ---

export async function resolveNodeType(
  proposedName: string,
  description: string,
  schema: Record<string, unknown>,
  db: Database,
  env: Env
): Promise<{ name: string; created: boolean }> {
  const normalized = proposedName.toLowerCase().trim();

  // Tier 1: exact match
  const existing = await db
    .select({ name: nodeTypes.name })
    .from(nodeTypes)
    .where(eq(nodeTypes.name, normalized))
    .limit(1);
  if (existing[0]) return { name: existing[0].name, created: false };

  // Embed
  const vector = await embed(`${normalized}: ${description}`, env);

  // Tier 2: cosine > 0.85
  const similarity = sql<number>`1 - (${cosineDistance(nodeTypes.embedding, vector)})`;
  const matches = await db
    .select({ name: nodeTypes.name, score: similarity })
    .from(nodeTypes)
    .orderBy(cosineDistance(nodeTypes.embedding, vector))
    .limit(3);

  const bestMatch = matches[0];

  if (bestMatch && bestMatch.score > DEDUP_AUTO_MERGE) {
    return { name: bestMatch.name, created: false };
  }

  // Tier 3: LLM
  if (bestMatch && bestMatch.score > DEDUP_LLM_THRESHOLD) {
    const candidates = matches
      .filter(m => m.score > DEDUP_LLM_THRESHOLD)
      .map(m => m.name);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response = await env.AI.run("@cf/openai/gpt-oss-20b" as any, {
      messages: [
        {
          role: "system",
          content: `You decide if a proposed node type is the same as an existing one. Return JSON only.
If it matches an existing type, return: {"match": "existing-name"}
If it's genuinely new, return: {"match": null}`,
        },
        {
          role: "user",
          content: `Proposed: "${normalized}"\nExisting types: ${JSON.stringify(candidates)}`,
        },
      ],
      max_tokens: 64,
    });

    try {
      const raw = extractAiText(response);
      const cleaned = cleanJsonResponse(raw);
      const parsed = JSON.parse(cleaned) as { match: string | null };
      if (parsed.match && candidates.includes(parsed.match)) {
        return { name: parsed.match, created: false };
      }
    } catch {
      // unparseable = treat as new
    }
  }

  // Create new type
  await db.insert(nodeTypes).values({
    name: normalized,
    description,
    schema,
    createdAt: new Date(),
    embedding: vector,
  }).onConflictDoNothing();

  return { name: normalized, created: true };
}

// --- resolveNode ---

export async function resolveNode(
  proposed: { type: string; metadata: Record<string, unknown> },
  schema: Record<string, unknown>,
  db: Database,
  env: Env
): Promise<{ id: string; type: string; metadata: Record<string, unknown>; created: boolean }> {
  const primaryField = getPrimaryField(schema);

  // Tier 1: exact match on primary field within type
  if (primaryField && proposed.metadata[primaryField]) {
    const normalized = String(proposed.metadata[primaryField]).toLowerCase().trim();
    const existing = await db
      .select({
        id: nodes.id,
        metadata: nodes.metadata,
      })
      .from(nodes)
      .where(and(
        eq(nodes.type, proposed.type),
        sql`LOWER((${nodes.metadata}->>${primaryField})::text) = ${normalized}`
      ))
      .limit(1);

    if (existing[0]) {
      const merged = { ...existing[0].metadata as Record<string, unknown>, ...proposed.metadata };
      if (Object.keys(proposed.metadata).length > 0) {
        await db.update(nodes).set({ metadata: merged }).where(eq(nodes.id, existing[0].id));
      }
      return { id: existing[0].id, type: proposed.type, metadata: merged, created: false };
    }
  }

  // Embed using buildEmbedText
  const embedText = buildEmbedText(proposed.type, proposed.metadata, schema);
  const vector = await embed(embedText, env);

  // Tier 2: cosine > 0.85 (scoped by type)
  const similarity = sql<number>`1 - (${cosineDistance(nodes.embedding, vector)})`;
  const matches = await db
    .select({
      id: nodes.id,
      metadata: nodes.metadata,
      score: similarity,
    })
    .from(nodes)
    .where(eq(nodes.type, proposed.type))
    .orderBy(cosineDistance(nodes.embedding, vector))
    .limit(3);

  const bestMatch = matches[0];

  if (bestMatch && bestMatch.score > DEDUP_AUTO_MERGE) {
    const merged = { ...bestMatch.metadata as Record<string, unknown>, ...proposed.metadata };
    if (Object.keys(proposed.metadata).length > 0) {
      await db.update(nodes).set({ metadata: merged }).where(eq(nodes.id, bestMatch.id));
    }
    return { id: bestMatch.id, type: proposed.type, metadata: merged, created: false };
  }

  // Tier 3: LLM
  if (bestMatch && bestMatch.score > DEDUP_LLM_THRESHOLD) {
    const proposedLabel = primaryField ? String(proposed.metadata[primaryField]) : JSON.stringify(proposed.metadata);
    const candidates = matches
      .filter(m => m.score > DEDUP_LLM_THRESHOLD)
      .map(m => {
        const meta = m.metadata as Record<string, unknown>;
        const label = primaryField ? String(meta[primaryField] ?? "") : JSON.stringify(meta);
        return { id: m.id, label };
      });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response = await env.AI.run("@cf/openai/gpt-oss-20b" as any, {
      messages: [
        {
          role: "system",
          content: `You decide if a proposed node is the same as an existing one. Return JSON only.
If it matches an existing node, return: {"match": "existing-id"}
If it's genuinely new, return: {"match": null}`,
        },
        {
          role: "user",
          content: `Proposed: "${proposedLabel}" (type: ${proposed.type})\nExisting nodes: ${JSON.stringify(candidates)}`,
        },
      ],
      max_tokens: 64,
    });

    try {
      const raw = extractAiText(response);
      const cleaned = cleanJsonResponse(raw);
      const parsed = JSON.parse(cleaned) as { match: string | null };
      if (parsed.match && candidates.some(c => c.id === parsed.match)) {
        const matchId = parsed.match;
        const matchRow = matches.find(m => m.id === matchId);
        if (matchRow) {
          const merged = { ...matchRow.metadata as Record<string, unknown>, ...proposed.metadata };
          if (Object.keys(proposed.metadata).length > 0) {
            await db.update(nodes).set({ metadata: merged }).where(eq(nodes.id, matchId));
          }
          return { id: matchId, type: proposed.type, metadata: merged, created: false };
        }
      }
    } catch {
      // unparseable = treat as new
    }
  }

  // New node
  const nodeId = crypto.randomUUID();
  await db.insert(nodes).values({
    id: nodeId,
    type: proposed.type,
    metadata: proposed.metadata,
    createdAt: new Date(),
    embedding: vector,
  });

  return { id: nodeId, type: proposed.type, metadata: proposed.metadata, created: true };
}

// --- resolveTag ---

export async function resolveTag(
  proposedTag: string,
  db: Database,
  env: Env
): Promise<{ name: string; created: boolean }> {
  const normalized = proposedTag.toLowerCase().trim();

  const existing = await db
    .select({ name: tagsTable.name })
    .from(tagsTable)
    .where(eq(tagsTable.name, normalized))
    .limit(1);
  if (existing[0]) return { name: existing[0].name, created: false };

  const vector = await embed(normalized, env);
  const similarity = sql<number>`1 - (${cosineDistance(tagsTable.embedding, vector)})`;
  const matches = await db
    .select({ name: tagsTable.name, score: similarity })
    .from(tagsTable)
    .orderBy(cosineDistance(tagsTable.embedding, vector))
    .limit(3);

  const bestMatch = matches[0];

  if (bestMatch && bestMatch.score > DEDUP_AUTO_MERGE) {
    return { name: bestMatch.name, created: false };
  }

  if (bestMatch && bestMatch.score > DEDUP_LLM_THRESHOLD) {
    const candidates = matches
      .filter(m => m.score > DEDUP_LLM_THRESHOLD)
      .map(m => m.name);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response = await env.AI.run("@cf/openai/gpt-oss-20b" as any, {
      messages: [
        {
          role: "system",
          content: `You decide if a proposed tag is the same as an existing one. Return JSON only.
If it matches an existing tag, return: {"match": "existing-name"}
If it's genuinely new, return: {"match": null}`,
        },
        {
          role: "user",
          content: `Proposed: "${normalized}"\nExisting tags: ${JSON.stringify(candidates)}`,
        },
      ],
      max_tokens: 64,
    });

    try {
      const raw = extractAiText(response);
      const cleaned = cleanJsonResponse(raw);
      const parsed = JSON.parse(cleaned) as { match: string | null };
      if (parsed.match && candidates.includes(parsed.match)) {
        return { name: parsed.match, created: false };
      }
    } catch {
      // unparseable = treat as new
    }
  }

  await db.insert(tagsTable).values({
    name: normalized,
    createdAt: new Date(),
    embedding: vector,
  }).onConflictDoNothing();

  return { name: normalized, created: true };
}
