import { eq, sql, isNull, inArray, and, or, cosineDistance, gt, desc } from "drizzle-orm";
import type { Env } from "./env.js";
import type { Database } from "./database.js";
import { nodes, nodeTypes, nodeTags, tags as tagsTable, contexts } from "./schema.js";
import { callLLM, embed, cleanJsonResponse } from "./ai.js";
import { getSetting, setSetting } from "./settings.js";
import { buildEmbedText } from "./validation.js";
import { CORE_TYPES } from "./core-types.js";
import { rebuildInitCache, saveContextProposals, type ContextProposal } from "./contexts.js";

const CONSOLIDATION_THRESHOLD = 3;
const MAX_ANCHORS_PER_RUN = 5;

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
): Promise<{ insights_created: number; processed_ids: string[]; insight_ids: string[] }> {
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

  if (unprocessed.length < 3) return { insights_created: 0, processed_ids: [], insight_ids: [] };

  // Batch-fetch tags for all unprocessed nodes
  const allUnprocessedIds = unprocessed.map((n) => n.id);
  const sourceTagRows = await db
    .select({ nodeId: nodeTags.nodeId, tagName: nodeTags.tagName })
    .from(nodeTags)
    .where(inArray(nodeTags.nodeId, allUnprocessedIds));

  const tagsByNodeId = new Map<string, string[]>();
  for (const row of sourceTagRows) {
    const arr = tagsByNodeId.get(row.nodeId) ?? [];
    arr.push(row.tagName);
    tagsByNodeId.set(row.nodeId, arr);
  }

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
  const insightIds: string[] = [];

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

        // Propagate source node tags to insight (tags already exist in mb_tags since source nodes have them)
        const sourceTags = new Set<string>();
        for (const srcId of sourceIds) {
          const srcTags = tagsByNodeId.get(srcId) ?? [];
          for (const t of srcTags) sourceTags.add(t);
        }
        for (const tagName of sourceTags) {
          if (tagName === "insight" || tagName === "consolidation") continue;
          await db
            .insert(nodeTags)
            .values({ nodeId, tagName })
            .onConflictDoNothing();
        }

        insightIds.push(nodeId);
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

  return { insights_created: insightsCreated, processed_ids: unprocessedIds, insight_ids: insightIds };
}

// ── Step 2b: Anchor Consolidation ───────────────────────────────────────────

export async function stepConsolidate(
  db: Database,
  env: Env,
  processedIds: string[],
  excludeInsightIds: string[]
): Promise<{ anchors_consolidated: string[] }> {
  if (processedIds.length === 0) return { anchors_consolidated: [] };

  // 1. Collect all tags from processed nodes
  const processedTagRows = await db
    .select({ nodeId: nodeTags.nodeId, tagName: nodeTags.tagName })
    .from(nodeTags)
    .where(inArray(nodeTags.nodeId, processedIds));

  const processedTags = new Set<string>();
  for (const row of processedTagRows) {
    processedTags.add(row.tagName);
  }

  if (processedTags.size === 0) return { anchors_consolidated: [] };

  // 2. Find candidate anchors: person, project, resource + insight thoughts
  const anchorTypes = ["person", "project", "resource"];
  const tagArray = [...processedTags];

  // Entity anchors
  const entityAnchors = await db
    .select({
      id: nodes.id,
      type: nodes.type,
      metadata: nodes.metadata,
      consolidatedAt: nodes.consolidatedAt,
    })
    .from(nodes)
    .innerJoin(nodeTags, eq(nodes.id, nodeTags.nodeId))
    .where(and(inArray(nodes.type, anchorTypes), inArray(nodeTags.tagName, tagArray)))
    .groupBy(nodes.id, nodes.type, nodes.metadata, nodes.consolidatedAt);

  // Insight anchors (thought nodes tagged "insight")
  const insightAnchors = await db
    .select({
      id: nodes.id,
      type: nodes.type,
      metadata: nodes.metadata,
      consolidatedAt: nodes.consolidatedAt,
    })
    .from(nodes)
    .innerJoin(nodeTags, eq(nodes.id, nodeTags.nodeId))
    .where(
      and(
        eq(nodes.type, "thought"),
        sql`${nodes.id} IN (SELECT node_id FROM mb_node_tags WHERE tag_name = 'insight')`,
        inArray(nodeTags.tagName, tagArray)
      )
    )
    .groupBy(nodes.id, nodes.type, nodes.metadata, nodes.consolidatedAt);

  const allAnchors = [...entityAnchors, ...insightAnchors];

  // Exclude insights created in this pipeline run
  const excludeSet = new Set(excludeInsightIds);
  const filteredAnchors = allAnchors.filter((a) => !excludeSet.has(a.id));

  if (filteredAnchors.length === 0) return { anchors_consolidated: [] };

  // 3. Fetch tags for each anchor
  const anchorIds = filteredAnchors.map((a) => a.id);
  const anchorTagRows = await db
    .select({ nodeId: nodeTags.nodeId, tagName: nodeTags.tagName })
    .from(nodeTags)
    .where(inArray(nodeTags.nodeId, anchorIds));

  const tagsByAnchor = new Map<string, Set<string>>();
  for (const row of anchorTagRows) {
    const set = tagsByAnchor.get(row.nodeId) ?? new Set();
    set.add(row.tagName);
    tagsByAnchor.set(row.nodeId, set);
  }

  // 4. Count new material for each anchor
  type ScoredAnchor = (typeof filteredAnchors)[number] & {
    newMaterialCount: number;
    sharedTags: string[];
  };

  const scoredAnchors: ScoredAnchor[] = [];

  for (const anchor of filteredAnchors) {
    const anchorTags = tagsByAnchor.get(anchor.id) ?? new Set();
    const shared = tagArray.filter((t) => anchorTags.has(t));
    if (shared.length === 0) continue;

    // Count processed nodes sharing a tag, filtered by consolidated_at if set
    const dateConditions = anchor.consolidatedAt
      ? [sql`${nodes.createdAt} > ${anchor.consolidatedAt.toISOString()}::timestamptz`]
      : [];

    const newMaterialRows = await db
      .select({ id: nodes.id })
      .from(nodes)
      .innerJoin(nodeTags, eq(nodes.id, nodeTags.nodeId))
      .where(
        and(
          inArray(nodes.id, processedIds),
          inArray(nodeTags.tagName, shared),
          ...dateConditions
        )
      )
      .groupBy(nodes.id);

    if (newMaterialRows.length >= CONSOLIDATION_THRESHOLD) {
      scoredAnchors.push({ ...anchor, newMaterialCount: newMaterialRows.length, sharedTags: shared });
    }
  }

  // 5. Sort: highest material count first, then oldest consolidated_at
  scoredAnchors.sort((a, b) => {
    if (b.newMaterialCount !== a.newMaterialCount) return b.newMaterialCount - a.newMaterialCount;
    const aTime = a.consolidatedAt?.getTime() ?? 0;
    const bTime = b.consolidatedAt?.getTime() ?? 0;
    return aTime - bTime;
  });

  const toConsolidate = scoredAnchors.slice(0, MAX_ANCHORS_PER_RUN);
  const consolidatedIds: string[] = [];

  // 6. Enrich each anchor
  for (const anchor of toConsolidate) {
    try {
      await enrichAnchor(anchor, anchor.sharedTags, processedIds, db, env);
      consolidatedIds.push(anchor.id);
    } catch (err) {
      console.log(JSON.stringify({
        event: "consolidation",
        step: "consolidate",
        error: "enrich_failed",
        anchor_id: anchor.id,
        message: err instanceof Error ? err.message : "unknown",
      }));
    }
  }

  return { anchors_consolidated: consolidatedIds };
}

async function enrichAnchor(
  anchor: { id: string; type: string; metadata: unknown },
  sharedTags: string[],
  processedIds: string[],
  db: Database,
  env: Env
): Promise<void> {
  const anchorMeta = anchor.metadata as Record<string, unknown>;

  // Fetch related processed nodes sharing tags with this anchor
  const relatedRows = await db
    .select({ id: nodes.id, type: nodes.type, metadata: nodes.metadata })
    .from(nodes)
    .innerJoin(nodeTags, eq(nodes.id, nodeTags.nodeId))
    .where(and(inArray(nodes.id, processedIds), inArray(nodeTags.tagName, sharedTags)))
    .groupBy(nodes.id, nodes.type, nodes.metadata)
    .limit(20);

  if (relatedRows.length === 0) return;

  // Get type schema from CORE_TYPES or DB
  const coreSchema = CORE_TYPES[anchor.type]?.schema;
  let typeSchema: Record<string, unknown>;
  if (coreSchema) {
    typeSchema = coreSchema;
  } else {
    const [typeRow] = await db
      .select({ schema: nodeTypes.schema })
      .from(nodeTypes)
      .where(eq(nodeTypes.name, anchor.type));
    typeSchema = (typeRow?.schema as Record<string, unknown>) ?? {};
  }

  const isInsight = anchor.type === "thought";

  // Fetch schemas for related node types
  const relatedTypes = [...new Set(relatedRows.map((n) => n.type))];
  const typeRows = await db
    .select({ name: nodeTypes.name, schema: nodeTypes.schema })
    .from(nodeTypes)
    .where(inArray(nodeTypes.name, relatedTypes));
  const typeSchemas = Object.fromEntries(typeRows.map((t) => [t.name, t.schema as Record<string, unknown>]));

  const relatedText = relatedRows
    .map((n, i) => {
      const schema = typeSchemas[n.type] ?? {};
      return `[${i + 1}] ${buildEmbedText(n.type, n.metadata as Record<string, unknown>, schema)}`;
    })
    .join("\n");

  // Build LLM prompt based on anchor type
  const schemaDesc = Object.entries(typeSchema)
    .map(([k, v]) => {
      const def = v as { type: string; primary?: boolean };
      return `${k} (${def.type}${def.primary ? ", primary — DO NOT modify" : ""})`;
    })
    .join(", ");

  const systemPrompt = isInsight
    ? `You refine an insight in a personal knowledge graph based on new evidence.
Given the current insight and new related nodes, produce an updated version that is stronger, more nuanced, or better supported.

Current insight: ${JSON.stringify(anchorMeta)}

Rules:
- Preserve the core observation, refine with new evidence
- Write coherent prose, same language as the source
- Return JSON only: {"content": "refined insight text"}
- If nothing meaningful to add, return {"content": null}`
    : `You enrich a node in a personal knowledge graph based on related nodes.
Given the target node and new material, update its metadata fields with synthesized information.

Target (${anchor.type}): ${JSON.stringify(anchorMeta)}
Schema fields: ${schemaDesc}

Rules:
- Only update fields from the schema (except the primary field — never modify it)
- Synthesize information from multiple sources, don't just copy
- Write coherent prose for text fields, same language as the source
- Return JSON only: {"updates": {"field": "new value", ...}}
- If nothing meaningful to add, return {"updates": {}}`;

  const raw = await callLLM(
    [
      { role: "system", content: systemPrompt },
      { role: "user", content: relatedText },
    ],
    4096,
    env,
    db
  );

  const cleaned = cleanJsonResponse(raw);
  let newMeta = { ...anchorMeta };

  try {
    const parsed = JSON.parse(cleaned);

    if (isInsight) {
      if (parsed.content && parsed.content !== null) {
        newMeta.content = parsed.content;
      } else {
        await db.update(nodes).set({ consolidatedAt: new Date() }).where(eq(nodes.id, anchor.id));
        return;
      }
    } else {
      const updates = parsed.updates ?? {};
      const primaryField = Object.entries(typeSchema).find(([, v]) => (v as { primary?: boolean }).primary)?.[0];
      if (primaryField) delete updates[primaryField];

      if (Object.keys(updates).length === 0) {
        await db.update(nodes).set({ consolidatedAt: new Date() }).where(eq(nodes.id, anchor.id));
        return;
      }

      newMeta = { ...anchorMeta, ...updates };
    }
  } catch {
    console.log(JSON.stringify({ event: "consolidation", step: "consolidate", error: "parse_failed", anchor_id: anchor.id }));
    return;
  }

  // Re-embed and update — NEVER touch pipelineProcessedAt
  const embedText = buildEmbedText(anchor.type, newMeta, typeSchema);
  const vector = await embed(embedText, env);
  await db
    .update(nodes)
    .set({ metadata: newMeta, embedding: vector, consolidatedAt: new Date() })
    .where(eq(nodes.id, anchor.id));
}

// ── Step 3: Context Updates ──────────────────────────────────────────────────

export async function stepContexts(
  db: Database,
  env: Env
): Promise<{ contexts_updated: number }> {
  // 1. Fetch all thematic + personal contexts with embeddings
  const ctxRows = await db
    .select({
      name: contexts.name,
      contextType: contexts.contextType,
      content: contexts.content,
      pendingUpdates: contexts.pendingUpdates,
      embedding: contexts.embedding,
      updatedAt: contexts.updatedAt,
    })
    .from(contexts)
    .where(or(eq(contexts.contextType, "thematic"), eq(contexts.contextType, "personal")));

  if (ctxRows.length === 0) return { contexts_updated: 0 };

  // Only contexts that have an embedding
  const ctxWithEmbedding = ctxRows.filter((c) => c.embedding !== null);
  if (ctxWithEmbedding.length === 0) return { contexts_updated: 0 };

  // 2. Parallelize vector searches: for each context find new related nodes
  const searchResults = await Promise.all(
    ctxWithEmbedding.map(async (ctx) => {
      const distanceExpr = cosineDistance(nodes.embedding, ctx.embedding as number[]);
      const relatedNodes = await db
        .select({
          id: nodes.id,
          type: nodes.type,
          metadata: nodes.metadata,
        })
        .from(nodes)
        .where(
          and(
            sql`${distanceExpr} < 0.5`,
            ctx.updatedAt
              ? sql`${nodes.createdAt} > ${ctx.updatedAt.toISOString()}::timestamptz`
              : sql`true`
          )
        )
        .orderBy(distanceExpr)
        .limit(20);
      return { ctx, relatedNodes };
    })
  );

  // 3. Filter to contexts that have related new nodes
  const relevant = searchResults.filter((r) => r.relatedNodes.length > 0);
  if (relevant.length === 0) return { contexts_updated: 0 };

  // 4. Build a single batch LLM prompt
  const contextBlocks = relevant
    .map(({ ctx, relatedNodes }) => {
      const nodesText = relatedNodes
        .map((n) => `  - [${n.type}] ${JSON.stringify(n.metadata).slice(0, 300)}`)
        .join("\n");
      return `### Context: "${ctx.name}" (${ctx.contextType})\nCurrent content: ${ctx.content.slice(0, 500)}\nNew related nodes:\n${nodesText}`;
    })
    .join("\n\n");

  const raw = await callLLM(
    [
      {
        role: "system",
        content: `You maintain living context summaries. For each context below, suggest updates based on new information. Return a JSON object where keys are context names and values are arrays of suggestions (each with a "content" field). Only suggest genuinely new info. Use empty array [] for contexts with nothing to update.

Write suggestions in Markdown format (use headers, lists, bold for emphasis). Each suggestion should be a self-contained paragraph or section that can be integrated into the existing Markdown-formatted context.

Format: {"context-name": [{"content": "..."}], ...}`,
      },
      { role: "user", content: contextBlocks },
    ],
    2048,
    env,
    db
  );

  // 5. Parse and apply suggestions
  let contextsUpdated = 0;
  try {
    const jsonMatch = cleanJsonResponse(raw).match(/\{[\s\S]*\}/);
    if (!jsonMatch) return { contexts_updated: 0 };

    const parsed = JSON.parse(jsonMatch[0]) as Record<string, { content: string }[]>;

    const updatePromises = relevant
      .map(async ({ ctx }) => {
        const suggestions = parsed[ctx.name];
        if (!suggestions || suggestions.length === 0) return false;

        const existing = (ctx.pendingUpdates ?? []) as { content: string }[];
        const merged = [...existing, ...suggestions];

        await db
          .update(contexts)
          .set({ pendingUpdates: merged })
          .where(eq(contexts.name, ctx.name));
        return true;
      });

    const results = await Promise.all(updatePromises);
    contextsUpdated = results.filter(Boolean).length;
  } catch {
    console.log(JSON.stringify({ event: "consolidation", step: "contexts", error: "parse_failed" }));
  }

  // 6. Propose new contexts for uncovered clusters

  // Get all tags with 3+ nodes created in the last 7 days
  const allCtx = ctxRows;
  try {
    const recentTagCounts = await db.select({
      tagName: nodeTags.tagName,
      count: sql<number>`count(*)::int`,
    }).from(nodeTags)
      .innerJoin(nodes, eq(nodeTags.nodeId, nodes.id))
      .where(gt(nodes.createdAt, sql`NOW() - INTERVAL '7 days'`))
      .groupBy(nodeTags.tagName)
      .having(sql`count(*) >= 3`);

    // Filter out tags that already have a matching context
    const existingNames = allCtx.map(c => c.name.toLowerCase());
    const uncoveredTags = recentTagCounts.filter(t => {
      const tag = t.tagName.toLowerCase();
      return !existingNames.some(name =>
        name.includes(tag) || tag.includes(name.replace('project:', '').replace('quick:', ''))
      );
    });

    if (uncoveredTags.length > 0) {
      // Get sample nodes for each uncovered tag
      const tagSamples = await Promise.all(
        uncoveredTags.slice(0, 5).map(async (t) => {
          const samples = await db.select({ type: nodes.type, metadata: nodes.metadata })
            .from(nodes)
            .innerJoin(nodeTags, eq(nodeTags.nodeId, nodes.id))
            .where(eq(nodeTags.tagName, t.tagName))
            .orderBy(desc(nodes.createdAt))
            .limit(5);
          return { tag: t.tagName, count: t.count, samples };
        })
      );

      // Batch LLM call to generate proposals
      const proposalPrompt = tagSamples.map(({ tag, count, samples }) => {
        const nodeList = samples.map(n =>
          `- [${n.type}] ${JSON.stringify(n.metadata).slice(0, 200)}`
        ).join("\n");
        return `=== TAG: "${tag}" (${count} recent nodes) ===\n${nodeList}`;
      }).join("\n\n---\n\n");

      const proposalResp = await callLLM([{
        role: "user",
        content: `You analyze a personal knowledge graph to detect emerging themes that deserve their own context summary.

For each tag cluster below, decide if it represents a coherent theme worth creating a context for. If yes, write a brief Markdown summary (2-3 paragraphs with ## heading) that could serve as the initial context content.

Return a JSON array of proposals. Each proposal has: suggested_name (lowercase kebab), reason (why this deserves a context), suggested_content (Markdown summary). Return [] for tags that don't need a context (too generic, already implicitly covered, etc).

Format: [{"suggested_name": "...", "reason": "...", "suggested_content": "## ..."}]

${proposalPrompt}`,
      }], 2048, env, db);

      try {
        const match = cleanJsonResponse(proposalResp).match(/\[[\s\S]*\]/);
        if (match) {
          const newProposals = JSON.parse(match[0]) as Array<{
            suggested_name: string;
            reason: string;
            suggested_content: string;
          }>;

          if (newProposals.length > 0) {
            // Load existing proposals, append new ones (avoid duplicates by name)
            const existingRaw = await env.BRAIN_KV.get("CONTEXT_PROPOSALS");
            const existing = existingRaw ? JSON.parse(existingRaw) as ContextProposal[] : [];
            const existingProposalNames = new Set(existing.map(p => p.suggested_name));

            const fresh = newProposals
              .filter(p => !existingProposalNames.has(p.suggested_name))
              .map(p => ({
                ...p,
                context_type: "thematic" as const,
                source_tags: tagSamples
                  .filter(t => p.suggested_name.includes(t.tag) || t.tag.includes(p.suggested_name))
                  .map(t => t.tag),
                created_at: new Date().toISOString(),
              }));

            if (fresh.length > 0) {
              await saveContextProposals([...existing, ...fresh], env);
            }
          }
        }
      } catch { /* skip parse failures */ }
    }
  } catch (err) {
    console.log(JSON.stringify({ event: "consolidation", step: "context_proposals", error: err instanceof Error ? err.message : "unknown" }));
  }

  // 7. Rebuild init cache if anything changed
  if (contextsUpdated > 0) {
    await rebuildInitCache(db, env);
  }

  return { contexts_updated: contextsUpdated };
}

export async function getPipelineHistory(env: Env): Promise<unknown[]> {
  const list = await env.BRAIN_KV.list({ prefix: "PIPELINE:" });
  const runs = await Promise.all(
    list.keys.slice(0, 50).map(async (key) => {
      const val = await env.BRAIN_KV.get(key.name);
      return val ? { timestamp: key.name.replace("PIPELINE:", ""), ...JSON.parse(val) } : null;
    })
  );
  return runs.filter(Boolean).reverse();
}

// ── Orchestrator ────────────────────────────────────────────────────────────

export async function runConsolidationPipeline(
  db: Database,
  env: Env
): Promise<{
  skipped: boolean;
  step1?: { scored: number };
  step2a?: { insights_created: number };
  step2b?: { anchors_consolidated: string[] };
  step3?: { contexts_updated: number };
  ms: number;
}> {
  const t0 = Date.now();

  const lock = await getSetting<string>("consolidation_lock", db, env);
  if (lock) {
    const lockTime = new Date(lock).getTime();
    if (!isNaN(lockTime) && Date.now() - lockTime < 5 * 60 * 1000) {
      console.log(JSON.stringify({
        event: "consolidation", status: "skipped", reason: "lock_active",
        lock_age_ms: Date.now() - lockTime,
      }));
      return { skipped: true, ms: Date.now() - t0 };
    }
  }

  await setSetting("consolidation_lock", new Date().toISOString(), db, env);

  try {
    const step1 = await stepScore(db, env);
    console.log(JSON.stringify({ event: "consolidation", step: "score", result: step1 }));

    const step2a = await stepInsights(db, env);
    console.log(JSON.stringify({ event: "consolidation", step: "insights", result: { insights_created: step2a.insights_created, processed: step2a.processed_ids.length } }));

    const step2b = await stepConsolidate(db, env, step2a.processed_ids, step2a.insight_ids);
    console.log(JSON.stringify({ event: "consolidation", step: "consolidate", result: step2b }));

    const step3 = await stepContexts(db, env);
    console.log(JSON.stringify({ event: "consolidation", step: "contexts", result: step3 }));

    const result = {
      skipped: false,
      step1,
      step2a: { insights_created: step2a.insights_created },
      step2b,
      step3,
      ms: Date.now() - t0,
    };

    // Store run history in KV (7 day TTL)
    const runKey = `PIPELINE:${new Date().toISOString()}`;
    await env.BRAIN_KV.put(runKey, JSON.stringify(result), { expirationTtl: 604800 });

    return result;
  } finally {
    await setSetting("consolidation_lock", "", db, env);
  }
}
