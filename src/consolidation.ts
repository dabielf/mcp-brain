import { eq, sql, isNull, inArray, and, ne } from "drizzle-orm";
import type { Env } from "./env.js";
import type { Database } from "./database.js";
import { nodes, nodeTypes, nodeTags, tags as tagsTable } from "./schema.js";
import { callLLM, embed, cleanJsonResponse } from "./ai.js";
import { getSetting, setSetting } from "./settings.js";
import { buildEmbedText } from "./validation.js";

const PROFILE_FACETS = ["identité", "préférences", "projets", "relations"] as const;

// ── Step 1: Importance Scoring ──────────────────────────────────────────────

export async function stepScore(
  db: Database,
  env: Env
): Promise<{ scored: number }> {
  // Find nodes with no importance score yet
  const unscored = await db
    .select({
      id: nodes.id,
      type: nodes.type,
      metadata: nodes.metadata,
    })
    .from(nodes)
    .where(isNull(nodes.importance))
    .orderBy(sql`${nodes.createdAt} DESC`)
    .limit(100);

  if (unscored.length === 0) return { scored: 0 };

  // Batch-fetch tags for all nodes
  const allNodeIds = unscored.map((n) => n.id);
  const tagRows = await db
    .select({ nodeId: nodeTags.nodeId, tagName: nodeTags.tagName })
    .from(nodeTags)
    .where(inArray(nodeTags.nodeId, allNodeIds));

  const tagsByNode = new Map<string, string[]>();
  for (const row of tagRows) {
    const existing = tagsByNode.get(row.nodeId) ?? [];
    existing.push(row.tagName);
    tagsByNode.set(row.nodeId, existing);
  }

  let totalScored = 0;

  // Process in batches of 20
  for (let i = 0; i < unscored.length; i += 20) {
    const batch = unscored.slice(i, i + 20);

    const nodeList = batch
      .map((n, idx) => {
        const meta = n.metadata as Record<string, unknown>;
        const nodeTagNames = tagsByNode.get(n.id) ?? [];
        const tagStr = nodeTagNames.length > 0 ? ` [tags: ${nodeTagNames.join(", ")}]` : "";
        return `${idx + 1}. (${n.type})${tagStr} ${JSON.stringify(meta)}`;
      })
      .join("\n");

    const raw = await callLLM(
      [
        {
          role: "system",
          content: `Score each node's lasting importance to the user on a 0.0-1.0 scale.

Guidelines:
- 0.9+: identity, values, life decisions, core relationships
- 0.7-0.9: active projects, close relationships, skills, recurring themes
- 0.4-0.7: ideas, bookmarks, one-off tasks, useful references
- 0.0-0.4: ephemeral notes, temporary details, outdated info

Return JSON only: {"scores": [{"index": 1, "score": 0.85}, ...]}
Include ALL nodes. One score per node.`,
        },
        { role: "user", content: nodeList },
      ],
      2048,
      env,
      db
    );

    try {
      const cleaned = cleanJsonResponse(raw);
      const parsed = JSON.parse(cleaned) as {
        scores: { index: number; score: number }[];
      };

      for (const entry of parsed.scores) {
        const node = batch[entry.index - 1];
        if (!node) continue;
        const score = Math.max(0, Math.min(1, entry.score));
        await db
          .update(nodes)
          .set({ importance: score })
          .where(eq(nodes.id, node.id));
        totalScored++;
      }
    } catch {
      // If parsing fails for this batch, skip — nodes stay unscored for next run
      console.log(
        JSON.stringify({
          event: "consolidation",
          step: "score",
          error: "parse_failed",
          batch_start: i,
        })
      );
    }
  }

  return { scored: totalScored };
}

// ── Step 2a: Cross-cutting Insights ─────────────────────────────────────────

export async function stepInsights(
  db: Database,
  env: Env
): Promise<{ insights_created: number; processed_ids: string[] }> {
  // Find nodes not yet processed by pipeline
  const unprocessed = await db
    .select({
      id: nodes.id,
      type: nodes.type,
      metadata: nodes.metadata,
    })
    .from(nodes)
    .where(isNull(nodes.pipelineProcessedAt))
    .orderBy(sql`${nodes.createdAt} DESC`)
    .limit(100);

  if (unprocessed.length < 3) return { insights_created: 0, processed_ids: [] };

  // Fetch type schemas for embed text building
  const typeNames = [...new Set(unprocessed.map((n) => n.type))];
  const typeRows = await db
    .select({ name: nodeTypes.name, schema: nodeTypes.schema })
    .from(nodeTypes)
    .where(inArray(nodeTypes.name, typeNames));
  const typeSchemas = Object.fromEntries(
    typeRows.map((t) => [t.name, t.schema as Record<string, unknown>])
  );

  // Build numbered node list
  const nodeList = unprocessed
    .map((n, idx) => {
      const schema = typeSchemas[n.type] ?? {};
      const text = buildEmbedText(
        n.type,
        n.metadata as Record<string, unknown>,
        schema
      );
      return `${idx + 1}. ${text}`;
    })
    .join("\n");

  const raw = await callLLM(
    [
      {
        role: "system",
        content: `You analyze a personal knowledge graph for cross-cutting patterns.
Given recent nodes, identify 0-5 meaningful patterns, themes, or insights that emerge across multiple nodes.

Rules:
- Only report patterns supported by 2+ nodes
- Focus on WHY patterns matter to the user, not just WHAT they contain
- Skip trivial observations ("user saves bookmarks")
- Write in the same language as the nodes
- Return JSON only: {"insights": [{"content": "the insight", "source_indices": [1, 3, 7]}]}
- Return {"insights": []} if no meaningful patterns found`,
      },
      { role: "user", content: nodeList },
    ],
    4096,
    env,
    db
  );

  let insightsCreated = 0;

  try {
    const cleaned = cleanJsonResponse(raw);
    const parsed = JSON.parse(cleaned) as {
      insights: { content: string; source_indices: number[] }[];
    };

    if (parsed.insights && parsed.insights.length > 0) {
      // Ensure 'insight' and 'consolidation' tags exist
      for (const tagName of ["insight", "consolidation"]) {
        const tagVector = await embed(tagName, env);
        await db
          .insert(tagsTable)
          .values({ name: tagName, createdAt: new Date(), embedding: tagVector })
          .onConflictDoNothing();
      }

      for (const insight of parsed.insights) {
        const sourceIds = insight.source_indices
          .map((idx) => unprocessed[idx - 1]?.id)
          .filter((id): id is string => !!id);

        if (sourceIds.length < 2) continue;

        const nodeId = crypto.randomUUID();
        const metadata: Record<string, unknown> = {
          content: insight.content,
          source_ids: sourceIds,
          derived: true,
        };

        const vector = await embed(`thought: ${insight.content}`, env);

        await db.insert(nodes).values({
          id: nodeId,
          type: "thought",
          metadata,
          createdAt: new Date(),
          embedding: vector,
          pipelineProcessedAt: new Date(),
        });

        // Tag the insight node
        for (const tagName of ["insight", "consolidation"]) {
          await db
            .insert(nodeTags)
            .values({ nodeId, tagName })
            .onConflictDoNothing();
        }

        insightsCreated++;
      }
    }
  } catch {
    console.log(
      JSON.stringify({
        event: "consolidation",
        step: "insights",
        error: "parse_failed",
      })
    );
  }

  // CRITICAL: Mark ALL unprocessed nodes as processed regardless of insight creation success
  // This prevents duplicate insights on retry
  const unprocessedIds = unprocessed.map((n) => n.id);
  await db
    .update(nodes)
    .set({ pipelineProcessedAt: sql`NOW()` })
    .where(inArray(nodes.id, unprocessedIds));

  return { insights_created: insightsCreated, processed_ids: unprocessedIds };
}

// ── Step 2b: Profile Synthesis ──────────────────────────────────────────────

export async function stepProfiles(
  db: Database,
  env: Env,
  processedIds: string[]
): Promise<{ profiles_updated: string[] }> {
  if (processedIds.length === 0) return { profiles_updated: [] };

  // Fetch the nodes that were just processed by stepInsights, excluding profile nodes
  const recentlyProcessed = await db
    .select({
      id: nodes.id,
      type: nodes.type,
      metadata: nodes.metadata,
    })
    .from(nodes)
    .where(and(inArray(nodes.id, processedIds), ne(nodes.type, "profile")));

  if (recentlyProcessed.length === 0) return { profiles_updated: [] };

  // Load existing profile nodes
  const existingProfiles = await db
    .select({
      id: nodes.id,
      metadata: nodes.metadata,
    })
    .from(nodes)
    .where(eq(nodes.type, "profile"));

  // Build facet → { id, content } map
  const profileMap = new Map<string, { id: string; content: string }>();
  for (const p of existingProfiles) {
    const meta = p.metadata as Record<string, unknown>;
    const facet = meta.facet as string | undefined;
    if (facet) {
      profileMap.set(facet, {
        id: p.id,
        content: (meta.content as string) ?? "",
      });
    }
  }

  // Fetch type schemas and build node list
  const typeNames = [...new Set(recentlyProcessed.map((n) => n.type))];
  const typeRows = await db
    .select({ name: nodeTypes.name, schema: nodeTypes.schema })
    .from(nodeTypes)
    .where(inArray(nodeTypes.name, typeNames));
  const typeSchemas = Object.fromEntries(
    typeRows.map((t) => [t.name, t.schema as Record<string, unknown>])
  );

  const nodeList = recentlyProcessed
    .map((n, idx) => {
      const schema = typeSchemas[n.type] ?? {};
      const text = buildEmbedText(
        n.type,
        n.metadata as Record<string, unknown>,
        schema
      );
      return `${idx + 1}. ${text}`;
    })
    .join("\n");

  // Build current profile contents for prompt
  const profileContents = PROFILE_FACETS.map((facet) => {
    const existing = profileMap.get(facet);
    return `- ${facet}: ${existing ? existing.content : "[vide]"}`;
  }).join("\n");

  const raw = await callLLM(
    [
      {
        role: "system",
        content: `You maintain profile syntheses for a personal knowledge graph.
Given new nodes and existing profiles, update only the profiles that have genuinely new information.

Profiles to maintain:
${profileContents}

Rules:
- Only update profiles where new nodes add real information
- Preserve existing content, integrate new facts naturally
- Write coherent prose, not bullet lists
- Write in the same language as the nodes (French if mixed)
- Return JSON only: {"profiles": {"identité": "updated content...", "projets": "updated content..."}, "unchanged": ["préférences", "relations"]}
- The "unchanged" array lists profiles with nothing new to add`,
      },
      { role: "user", content: nodeList },
    ],
    4096,
    env,
    db
  );

  const updatedFacets: string[] = [];

  try {
    const cleaned = cleanJsonResponse(raw);
    const parsed = JSON.parse(cleaned) as {
      profiles: Record<string, string>;
      unchanged: string[];
    };

    // Ensure 'profile' type exists (for first run)
    const [profileType] = await db
      .select({ name: nodeTypes.name })
      .from(nodeTypes)
      .where(eq(nodeTypes.name, "profile"));

    if (!profileType) {
      const typeVector = await embed(
        "profile: user identity preferences projects relationships synthesis",
        env
      );
      await db.insert(nodeTypes).values({
        name: "profile",
        description: "Synthesized user profile facets maintained by the consolidation pipeline",
        schema: {
          facet: { type: "string", required: true, primary: true },
          content: { type: "string", required: true },
        },
        createdAt: new Date(),
        embedding: typeVector,
      });
    }

    for (const [facet, content] of Object.entries(parsed.profiles)) {
      if (!PROFILE_FACETS.includes(facet as (typeof PROFILE_FACETS)[number])) continue;

      const existing = profileMap.get(facet);
      const metadata = { facet, content };
      const embedText = `profile: ${facet} — ${content}`;
      const vector = await embed(embedText, env);

      if (existing) {
        // Update existing profile — direct SQL, bypass dedup
        await db
          .update(nodes)
          .set({ metadata, embedding: vector })
          .where(eq(nodes.id, existing.id));
      } else {
        // Create new profile node — direct insert, bypass dedup
        await db.insert(nodes).values({
          id: crypto.randomUUID(),
          type: "profile",
          metadata,
          createdAt: new Date(),
          embedding: vector,
        });
      }

      updatedFacets.push(facet);
    }
  } catch {
    console.log(
      JSON.stringify({
        event: "consolidation",
        step: "profiles",
        error: "parse_failed",
      })
    );
  }

  return { profiles_updated: updatedFacets };
}

// ── Orchestrator ────────────────────────────────────────────────────────────

export async function runConsolidationPipeline(
  db: Database,
  env: Env
): Promise<{
  skipped: boolean;
  step1?: { scored: number };
  step2a?: { insights_created: number };
  step2b?: { profiles_updated: string[] };
  ms: number;
}> {
  const t0 = Date.now();

  // Check concurrency lock
  const lock = await getSetting<string>("consolidation_lock", db, env);
  if (lock) {
    const lockTime = new Date(lock).getTime();
    if (!isNaN(lockTime) && Date.now() - lockTime < 5 * 60 * 1000) {
      console.log(
        JSON.stringify({
          event: "consolidation",
          status: "skipped",
          reason: "lock_active",
          lock_age_ms: Date.now() - lockTime,
        })
      );
      return { skipped: true, ms: Date.now() - t0 };
    }
  }

  // Acquire lock
  await setSetting("consolidation_lock", new Date().toISOString(), db, env);

  try {
    // Step 1: Score importance
    const step1 = await stepScore(db, env);
    console.log(
      JSON.stringify({ event: "consolidation", step: "score", result: step1 })
    );

    // Step 2a: Detect insights
    const step2a = await stepInsights(db, env);
    console.log(
      JSON.stringify({
        event: "consolidation",
        step: "insights",
        result: step2a,
      })
    );

    // Step 2b: Update profiles (fed by IDs from step 2a)
    const step2b = await stepProfiles(db, env, step2a.processed_ids);
    console.log(
      JSON.stringify({
        event: "consolidation",
        step: "profiles",
        result: step2b,
      })
    );

    return { skipped: false, step1, step2a, step2b, ms: Date.now() - t0 };
  } finally {
    // Release lock
    await setSetting("consolidation_lock", "", db, env);
  }
}
