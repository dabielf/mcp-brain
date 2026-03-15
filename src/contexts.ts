import { eq, sql, or, and, inArray, cosineDistance } from "drizzle-orm";
import type { Env } from "./env.js";
import type { Database } from "./database.js";
import { embed, callLLM, cleanJsonResponse } from "./ai.js";
import { getSetting, setSetting } from "./settings.js";
import { contexts, nodes, nodeTags, tags } from "./schema.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ContextInput {
  name: string;
  contextType?: string;
  content: string;
  metadata?: Record<string, unknown>;
  pinned?: boolean;
}

export interface ContextProposal {
  suggested_name: string;
  context_type: "thematic";
  reason: string;
  suggested_content: string;
  source_tags: string[];
  created_at: string;
}

export interface InitCache {
  personal: { name: string; contextType: string; content: string; metadata: Record<string, unknown>; pinned: boolean; lastTouched: string } | null;
  quick: { name: string; contextType: string; content: string; metadata: Record<string, unknown>; pinned: boolean; lastTouched: string }[];
  hot: { name: string; contextType: string; content: string; metadata: Record<string, unknown>; pinned: boolean; lastTouched: string }[];
  actions: { id: string; type: string; metadata: Record<string, unknown>; tags: string[]; created_at: string; importance: number | null }[];
  context_proposals: ContextProposal[];
}

const INIT_CACHE_KEY = "INIT:cache";

// ---------------------------------------------------------------------------
// CRUD
// ---------------------------------------------------------------------------

export async function createContext(input: ContextInput, db: Database, env: Env): Promise<{ name: string; created: boolean }> {
  const result = await createContextNoCache(input, db, env);
  rebuildInitCache(db, env).catch(() => {});
  return result;
}

export async function createContextNoCache(input: ContextInput, db: Database, env: Env): Promise<{ name: string; created: boolean }> {
  // Check existence BEFORE insert so we can accurately report created: false on conflict
  const [pre] = await db.select({ name: contexts.name }).from(contexts).where(eq(contexts.name, input.name));
  if (pre) return { name: input.name, created: false };

  const now = new Date();
  const embedding = await embed(`context: ${input.name} ${input.content}`, env);

  // onConflictDoNothing kept as a race-condition guard
  await db.insert(contexts).values({
    name: input.name,
    contextType: input.contextType ?? "thematic",
    content: input.content,
    metadata: input.metadata ?? {},
    pinned: input.pinned ?? false,
    embedding,
    lastTouched: now,
    createdAt: now,
    updatedAt: now,
  }).onConflictDoNothing();

  return { name: input.name, created: true };
}

export async function getContext(name: string, db: Database) {
  const [row] = await db
    .select()
    .from(contexts)
    .where(eq(contexts.name, name));
  return row ?? null;
}

export async function updateContext(
  name: string,
  updates: Partial<Omit<ContextInput, "name">> & { pendingUpdates?: unknown[] | null },
  db: Database,
  env: Env
): Promise<{ name: string; updated: boolean }> {
  const [existing] = await db
    .select({ content: contexts.content, metadata: contexts.metadata })
    .from(contexts)
    .where(eq(contexts.name, name));

  if (!existing) return { name, updated: false };

  const now = new Date();
  const newContent = updates.content ?? existing.content;
  const contentChanged = newContent !== existing.content;

  // Only re-embed if content changed (~1.5s per call)
  const embeddingVec = contentChanged
    ? await embed(`context: ${name} ${newContent}`, env)
    : undefined;

  const mergedMetadata = updates.metadata
    ? { ...(existing.metadata as Record<string, unknown>), ...updates.metadata }
    : undefined;

  const setClause: Record<string, unknown> = {
    updatedAt: now,
    lastTouched: now,
  };
  if (updates.content !== undefined) setClause.content = newContent;
  if (updates.contextType !== undefined) setClause.contextType = updates.contextType;
  if (updates.pinned !== undefined) setClause.pinned = updates.pinned;
  if (mergedMetadata !== undefined) setClause.metadata = mergedMetadata;
  if (embeddingVec !== undefined) setClause.embedding = embeddingVec;
  if (updates.pendingUpdates !== undefined) setClause.pendingUpdates = updates.pendingUpdates;

  await db.update(contexts).set(setClause).where(eq(contexts.name, name));

  rebuildInitCache(db, env).catch(() => {});
  return { name, updated: true };
}

export async function deleteContext(name: string, db: Database, env: Env): Promise<{ name: string; deleted: boolean }> {
  const [existing] = await db
    .select({ name: contexts.name })
    .from(contexts)
    .where(eq(contexts.name, name));

  if (!existing) return { name, deleted: false };

  await db.delete(contexts).where(eq(contexts.name, name));
  rebuildInitCache(db, env).catch(() => {});
  return { name, deleted: true };
}

export async function listContextsFn(
  db: Database,
  filters?: { contextType?: string; pinned?: boolean }
): Promise<{ name: string; contextType: string; content: string; metadata: Record<string, unknown>; pinned: boolean; lastTouched: string; createdAt: string }[]> {
  const conditions = [];
  if (filters?.contextType !== undefined) {
    conditions.push(eq(contexts.contextType, filters.contextType));
  }
  if (filters?.pinned !== undefined) {
    conditions.push(eq(contexts.pinned, filters.pinned));
  }

  const rows = conditions.length > 0
    ? await db.select().from(contexts).where(and(...conditions))
    : await db.select().from(contexts);

  return rows.map(r => ({
    name: r.name,
    contextType: r.contextType,
    content: r.content,
    metadata: r.metadata as Record<string, unknown>,
    pinned: r.pinned,
    lastTouched: r.lastTouched.toISOString(),
    createdAt: r.createdAt.toISOString(),
  }));
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

export async function searchContexts(
  query: string,
  db: Database,
  env: Env,
  limit = 3
): Promise<{ name: string; contextType: string; content: string; metadata: Record<string, unknown>; pinned: boolean; pendingUpdates: unknown[] | null; score: number }[]> {
  const queryEmbedding = await embed(query, env);
  const distanceExpr = cosineDistance(contexts.embedding, queryEmbedding);

  const rows = await db
    .select({
      name: contexts.name,
      contextType: contexts.contextType,
      content: contexts.content,
      metadata: contexts.metadata,
      pinned: contexts.pinned,
      pendingUpdates: contexts.pendingUpdates,
      distance: distanceExpr,
    })
    .from(contexts)
    .where(sql`${distanceExpr} < 0.7`)
    .orderBy(distanceExpr)
    .limit(limit);

  return rows.map(r => ({
    name: r.name,
    contextType: r.contextType,
    content: r.content,
    metadata: r.metadata as Record<string, unknown>,
    pinned: r.pinned,
    pendingUpdates: r.pendingUpdates ?? null,
    score: 1 - (r.distance as number),
  }));
}

// ---------------------------------------------------------------------------
// KV Cache
// ---------------------------------------------------------------------------

export async function rebuildInitCache(db: Database, env: Env): Promise<void> {
  const cutoff = new Date(Date.now() - 72 * 60 * 60 * 1000); // 72h ago

  // Parallel: hot contexts + open actions
  const [hotRows, actionRows] = await Promise.all([
    db.select().from(contexts).where(
      or(
        eq(contexts.contextType, "personal"),
        eq(contexts.contextType, "quick"),
        eq(contexts.pinned, true),
        sql`${contexts.pendingUpdates} IS NOT NULL`,
        sql`${contexts.lastTouched} >= ${cutoff.toISOString()}`
      )
    ),
    db
      .select({ id: nodes.id, type: nodes.type, metadata: nodes.metadata, createdAt: nodes.createdAt, importance: nodes.importance })
      .from(nodes)
      .where(
        and(
          eq(nodes.type, "action"),
          sql`(${nodes.metadata}->>'resolved')::boolean IS NOT TRUE`
        )
      )
      .limit(20),
  ]);

  // Batch tag fetch for all action node IDs (avoid N+1)
  let actionsWithTags: InitCache["actions"] = [];
  if (actionRows.length > 0) {
    const actionIds = actionRows.map(r => r.id);
    const tagRows = await db
      .select({ nodeId: nodeTags.nodeId, tagName: nodeTags.tagName })
      .from(nodeTags)
      .where(inArray(nodeTags.nodeId, actionIds));

    const tagsByNodeId = new Map<string, string[]>();
    for (const tr of tagRows) {
      const list = tagsByNodeId.get(tr.nodeId) ?? [];
      list.push(tr.tagName);
      tagsByNodeId.set(tr.nodeId, list);
    }

    actionsWithTags = actionRows.map(r => ({
      id: r.id,
      type: r.type,
      metadata: r.metadata as Record<string, unknown>,
      tags: tagsByNodeId.get(r.id) ?? [],
      created_at: r.createdAt instanceof Date ? r.createdAt.toISOString() : (r.createdAt ?? ""),
      importance: r.importance ?? null,
    }));
  }

  // Split hot contexts by type
  const personal = hotRows.find(r => r.contextType === "personal") ?? null;
  const quick = hotRows.filter(r => r.contextType === "quick");
  const hot = hotRows.filter(r => r.contextType !== "personal" && r.contextType !== "quick");

  const toRow = (r: typeof hotRows[number]) => ({
    name: r.name,
    contextType: r.contextType,
    content: r.content,
    metadata: r.metadata as Record<string, unknown>,
    pinned: r.pinned,
    lastTouched: r.lastTouched.toISOString(),
  });

  // Read context proposals from KV
  const proposalsRaw = await env.BRAIN_KV.get("CONTEXT_PROPOSALS");
  const context_proposals: ContextProposal[] = proposalsRaw ? JSON.parse(proposalsRaw) : [];

  const cache: InitCache = {
    personal: personal ? toRow(personal) : null,
    quick: quick.map(toRow),
    hot: hot.map(toRow),
    actions: actionsWithTags,
    context_proposals,
  };

  await env.BRAIN_KV.put(INIT_CACHE_KEY, JSON.stringify(cache));
}

export async function getInitCache(env: Env): Promise<InitCache | null> {
  const raw = await env.BRAIN_KV.get(INIT_CACHE_KEY);
  if (!raw) return null;
  return JSON.parse(raw) as InitCache;
}

// ---------------------------------------------------------------------------
// Context Proposals
// ---------------------------------------------------------------------------

export async function saveContextProposals(proposals: ContextProposal[], env: Env) {
  if (proposals.length === 0) {
    await env.BRAIN_KV.delete("CONTEXT_PROPOSALS");
  } else {
    await env.BRAIN_KV.put("CONTEXT_PROPOSALS", JSON.stringify(proposals));
  }
}

export async function clearContextProposal(name: string, env: Env) {
  const raw = await env.BRAIN_KV.get("CONTEXT_PROPOSALS");
  if (!raw) return;
  const proposals = JSON.parse(raw) as ContextProposal[];
  const filtered = proposals.filter(p => p.suggested_name !== name);
  await saveContextProposals(filtered, env);
}

// ---------------------------------------------------------------------------
// Migration
// ---------------------------------------------------------------------------

export async function migrateToContexts(db: Database, env: Env): Promise<{ migrated: boolean; reason?: string }> {
  // Guard: run once
  const alreadyMigrated = await getSetting<boolean>("contexts_migrated", db, env);
  if (alreadyMigrated) return { migrated: false, reason: "already migrated" };

  // 1. Fetch user profile node
  const [profileNode] = await db
    .select({ id: nodes.id, metadata: nodes.metadata })
    .from(nodes)
    .where(
      and(
        eq(nodes.type, "person"),
        sql`(${nodes.metadata}->>'is_user')::boolean = true`
      )
    );

  // 2. Fetch all quick contexts from KV
  const listed = await env.BRAIN_KV.list({ prefix: "CTX:" });
  const kvReads = await Promise.all(
    listed.keys.map(async (key) => {
      const raw = await env.BRAIN_KV.get(key.name);
      return raw ? { key: key.name, data: JSON.parse(raw) as Record<string, unknown> } : null;
    })
  );
  const quickContexts = kvReads.filter(Boolean) as { key: string; data: Record<string, unknown> }[];

  // 3. Fetch project tags for thematic contexts
  const projectTags = await db
    .select({ name: tags.name })
    .from(tags)
    .where(eq(tags.kind, "project"));

  // Run migrations without N fire-and-forget rebuilds
  const promises: Promise<unknown>[] = [];

  // Personal context from user profile
  if (profileNode) {
    const meta = profileNode.metadata as Record<string, unknown>;
    const content = [
      meta.identite ? `Identité: ${meta.identite}` : "",
      meta.preferences ? `Préférences: ${meta.preferences}` : "",
      meta.projets ? `Projets: ${meta.projets}` : "",
      meta.relations ? `Relations: ${meta.relations}` : "",
    ].filter(Boolean).join("\n\n");

    if (content) {
      promises.push(
        createContextNoCache(
          { name: "personal", contextType: "personal", content, metadata: { source: "user_profile" }, pinned: true },
          db,
          env
        )
      );
    }
  }

  // Quick contexts from KV
  for (const { data } of quickContexts) {
    const label = (data.label as string) || "unknown";
    const summary = (data.summary as string) || "";
    promises.push(
      createContextNoCache(
        {
          name: `quick:${label}`,
          contextType: "quick",
          content: summary,
          metadata: { original: data },
          pinned: false,
        },
        db,
        env
      )
    );
  }

  await Promise.all(promises);

  // Thematic contexts from project tags — sequential LLM calls (one-time migration, acceptable)
  for (const tag of projectTags) {
    // Fetch nodes for this project tag
    const taggedNodeIds = await db
      .select({ nodeId: nodeTags.nodeId })
      .from(nodeTags)
      .where(eq(nodeTags.tagName, tag.name));

    if (taggedNodeIds.length === 0) continue;

    const nodeIds = taggedNodeIds.map(r => r.nodeId);
    const projectNodes = await db
      .select({ id: nodes.id, type: nodes.type, metadata: nodes.metadata })
      .from(nodes)
      .where(inArray(nodes.id, nodeIds))
      .limit(20);

    if (projectNodes.length === 0) continue;

    const nodesSummary = projectNodes
      .map(n => `[${n.type}] ${JSON.stringify(n.metadata).slice(0, 200)}`)
      .join("\n");

    const raw = await callLLM(
      [
        {
          role: "system",
          content: "You summarize a set of knowledge graph nodes into a concise project context. Write in Markdown format: use a short ## heading for the project name, then bullet points or short paragraphs covering what the project is, its current state, and key entities involved. No JSON.",
        },
        {
          role: "user",
          content: `Project: "${tag.name}"\n\nNodes:\n${nodesSummary}`,
        },
      ],
      512,
      env,
      db
    );

    // callLLM returns string directly
    const content = raw.trim();
    if (content) {
      await createContextNoCache(
        {
          name: `project:${tag.name}`,
          contextType: "thematic",
          content,
          metadata: { source: "project_tag", tag: tag.name },
          pinned: false,
        },
        db,
        env
      );
    }
  }

  // Single cache rebuild at the end
  await rebuildInitCache(db, env);

  await setSetting("contexts_migrated", true, db, env);
  return { migrated: true };
}

export async function cleanupPersonFacets(db: Database, env: Env): Promise<void> {
  const done = await getSetting<boolean>('facets_cleaned', db, env);
  if (done) return;

  await db.update(nodes).set({
    metadata: sql`${nodes.metadata} - 'identité' - 'préférences' - 'projets' - 'relations'`,
  }).where(
    sql`${nodes.type} = 'person' AND (${nodes.metadata}->>'is_user')::boolean = true`
  );

  await setSetting('facets_cleaned', true, db, env);
}
