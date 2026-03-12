import type { Env } from "./env.js";
import { DEDUP_AUTO_MERGE, DEDUP_LLM_THRESHOLD } from "./env.js";
import { callLLMForDedup, cleanJsonResponse, embed } from "./ai.js";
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

    try {
      const raw = await callLLMForDedup([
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
      ], 64, env, db);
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
): Promise<{ id: string; type: string; metadata: Record<string, unknown>; created: boolean; near_match?: { id: string; metadata: Record<string, unknown> } }> {
  const primaryField = getPrimaryField(schema);
  const isPersonType = proposed.type === "person";

  // Tier 1: exact match on primary field within type
  let tier1Candidate: { id: string; metadata: Record<string, unknown> } | null = null;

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
      if (isPersonType) {
        // Don't auto-merge persons — collect as candidate for LLM
        tier1Candidate = { id: existing[0].id, metadata: existing[0].metadata as Record<string, unknown> };
      } else {
        const merged = { ...existing[0].metadata as Record<string, unknown>, ...proposed.metadata };
        if (Object.keys(proposed.metadata).length > 0) {
          await db.update(nodes).set({ metadata: merged }).where(eq(nodes.id, existing[0].id));
        }
        return { id: existing[0].id, type: proposed.type, metadata: merged, created: false };
      }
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
    if (isPersonType) {
      // Don't auto-merge persons — fall through to LLM
    } else {
      const merged = { ...bestMatch.metadata as Record<string, unknown>, ...proposed.metadata };
      if (Object.keys(proposed.metadata).length > 0) {
        await db.update(nodes).set({ metadata: merged }).where(eq(nodes.id, bestMatch.id));
      }
      return { id: bestMatch.id, type: proposed.type, metadata: merged, created: false };
    }
  }

  // For person nodes: build candidates from Tier 1 exact match + Tier 2 cosine matches
  let personCandidates: { id: string; metadata: Record<string, unknown>; score: number }[] = [];
  if (isPersonType) {
    // Add Tier 1 exact match if found
    if (tier1Candidate) {
      personCandidates.push({ ...tier1Candidate, score: 1.0 });
    }
    // Add cosine matches that aren't already in the list
    for (const m of matches.filter(m => m.score > DEDUP_LLM_THRESHOLD)) {
      if (!personCandidates.some(c => c.id === m.id)) {
        personCandidates.push({ id: m.id, metadata: m.metadata as Record<string, unknown>, score: m.score });
      }
    }
  }

  // Tier 3: LLM confirmation
  const shouldLLM = isPersonType
    ? personCandidates.length > 0
    : bestMatch && bestMatch.score > DEDUP_LLM_THRESHOLD;

  if (shouldLLM) {
    if (isPersonType) {
      // Person-specific: send full metadata to LLM
      const candidateDescriptions = personCandidates.map(c => ({
        ...c.metadata,
        id: c.id, // explicit last — wins over metadata.id if present
      }));

      try {
        const raw = await callLLMForDedup([
          {
            role: "system",
            content: `You decide if a proposed person is the same as an existing one.
Compare ALL available context (name, role, relationship, context, etc.), not just the name.
IMPORTANT: If both the proposed and an existing person have is_user: true, they are always the same person — return the match immediately.
Return JSON only.
If clearly the same person: {"match": "existing-id"}
If clearly different people: {"match": null}
If you can't tell (same name, insufficient context): {"match": null, "uncertain": true}`,
          },
          {
            role: "user",
            content: `Proposed person: ${JSON.stringify(proposed.metadata)}\nExisting people: ${JSON.stringify(candidateDescriptions)}`,
          },
        ], 64, env, db);
        const cleaned = cleanJsonResponse(raw);
        const parsed = JSON.parse(cleaned) as { match: string | null; uncertain?: boolean };

        if (parsed.match && personCandidates.some(c => c.id === parsed.match)) {
          // LLM confirmed match — merge
          const matchCandidate = personCandidates.find(c => c.id === parsed.match)!;
          const merged = { ...matchCandidate.metadata, ...proposed.metadata };
          await db.update(nodes).set({ metadata: merged }).where(eq(nodes.id, parsed.match));
          return { id: parsed.match, type: proposed.type, metadata: merged, created: false };
        }

        if (parsed.uncertain && personCandidates.length > 0) {
          // LLM uncertain — create new but flag near_match
          const best = personCandidates[0]!;
          const nodeId = crypto.randomUUID();
          await db.insert(nodes).values({
            id: nodeId,
            type: proposed.type,
            metadata: proposed.metadata,
            createdAt: new Date(),
            embedding: vector,
          });
          return {
            id: nodeId,
            type: proposed.type,
            metadata: proposed.metadata,
            created: true,
            near_match: { id: best.id, metadata: best.metadata },
          };
        }

        // LLM said clearly different — fall through to create new
      } catch {
        // Unparseable — fall through to create new (safe default for persons)
      }
    } else {
      // Non-person: original Tier 3 behavior
      const proposedLabel = primaryField ? String(proposed.metadata[primaryField]) : JSON.stringify(proposed.metadata);
      const candidates = matches
        .filter(m => m.score > DEDUP_LLM_THRESHOLD)
        .map(m => {
          const meta = m.metadata as Record<string, unknown>;
          const label = primaryField ? String(meta[primaryField] ?? "") : JSON.stringify(meta);
          return { id: m.id, label };
        });

      try {
        const raw = await callLLMForDedup([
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
        ], 64, env, db);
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

    try {
      const raw = await callLLMForDedup([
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
      ], 64, env, db);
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
