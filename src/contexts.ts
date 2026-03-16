import { eq, sql, or, and, inArray, cosineDistance } from "drizzle-orm";
import type { Env } from "./env.js";
import type { Database } from "./database.js";
import { embed } from "./ai.js";
import { contexts, nodes, nodeTags } from "./schema.js";
import { loadPlaybook } from "./playbooks.js";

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
  goals: { id: string; type: string; metadata: Record<string, unknown>; tags: string[]; created_at: string; importance: number | null }[];
  context_proposals: ContextProposal[];
}

const INIT_CACHE_KEY = "INIT:cache";

// ---------------------------------------------------------------------------
// CRUD
// ---------------------------------------------------------------------------

export async function createContext(input: ContextInput, db: Database, env: Env): Promise<{ name: string; created: boolean }> {
  // Quick contexts are KV-only — no DB, no embedding
  if (input.contextType === "quick") {
    const existing = await env.BRAIN_KV.get(`CTX:${input.name}`);
    if (existing) return { name: input.name, created: false };
    const data = {
      name: input.name,
      contextType: "quick" as const,
      content: input.content,
      metadata: input.metadata ?? {},
      pinned: false,
      pendingUpdates: null,
      lastTouched: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await env.BRAIN_KV.put(`CTX:${input.name}`, JSON.stringify(data));
    return { name: input.name, created: true };
  }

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

export async function getContext(name: string, db: Database, env: Env) {
  // Quick contexts live in KV only
  if (name.startsWith("quick:")) {
    const raw = await env.BRAIN_KV.get(`CTX:${name}`);
    return raw ? JSON.parse(raw) : null;
  }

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
  // Quick contexts live in KV only
  if (name.startsWith("quick:")) {
    const raw = await env.BRAIN_KV.get(`CTX:${name}`);
    if (!raw) return { name, updated: false };
    const existing = JSON.parse(raw);
    const updated = {
      ...existing,
      content: updates.content ?? existing.content,
      metadata: updates.metadata ? { ...existing.metadata, ...updates.metadata } : existing.metadata,
      lastTouched: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    if (updates.pendingUpdates !== undefined) updated.pendingUpdates = updates.pendingUpdates;
    await env.BRAIN_KV.put(`CTX:${name}`, JSON.stringify(updated));
    return { name, updated: true };
  }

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

  return { name, updated: true };
}

export async function deleteContext(name: string, db: Database, env: Env): Promise<{ name: string; deleted: boolean }> {
  // Quick contexts live in KV only
  if (name.startsWith("quick:")) {
    const existing = await env.BRAIN_KV.get(`CTX:${name}`);
    if (!existing) return { name, deleted: false };
    await env.BRAIN_KV.delete(`CTX:${name}`);
    return { name, deleted: true };
  }

  const [existing] = await db
    .select({ name: contexts.name })
    .from(contexts)
    .where(eq(contexts.name, name));

  if (!existing) return { name, deleted: false };

  await db.delete(contexts).where(eq(contexts.name, name));
  return { name, deleted: true };
}

export async function listContextsFn(
  db: Database,
  env: Env,
  filters?: { contextType?: string; pinned?: boolean }
): Promise<{ name: string; contextType: string; content: string; metadata: Record<string, unknown>; pinned: boolean; lastTouched: string; createdAt: string }[]> {
  // If filtering to quick only, skip DB entirely
  const wantQuick = !filters?.contextType || filters.contextType === "quick";
  const wantDb = !filters?.contextType || filters.contextType !== "quick";

  // DB contexts (non-quick)
  let dbResults: { name: string; contextType: string; content: string; metadata: Record<string, unknown>; pinned: boolean; lastTouched: string; createdAt: string }[] = [];
  if (wantDb) {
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

    dbResults = rows.map(r => ({
      name: r.name,
      contextType: r.contextType,
      content: r.content,
      metadata: r.metadata as Record<string, unknown>,
      pinned: r.pinned,
      lastTouched: r.lastTouched.toISOString(),
      createdAt: r.createdAt.toISOString(),
    }));
  }

  // KV quick contexts
  let kvResults: typeof dbResults = [];
  if (wantQuick) {
    // pinned filter: quick contexts are never pinned, so if pinned=true skip
    if (filters?.pinned !== true) {
      const kvList = await env.BRAIN_KV.list({ prefix: "CTX:quick:" });
      const kvContexts = await Promise.all(
        kvList.keys.map(async (key) => {
          const raw = await env.BRAIN_KV.get(key.name);
          return raw ? JSON.parse(raw) : null;
        })
      );
      kvResults = kvContexts.filter(Boolean).map((c: any) => ({
        name: c.name,
        contextType: c.contextType,
        content: c.content,
        metadata: c.metadata ?? {},
        pinned: c.pinned ?? false,
        lastTouched: c.lastTouched ?? c.updatedAt ?? "",
        createdAt: c.createdAt ?? "",
      }));
    }
  }

  return [...dbResults, ...kvResults];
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

  // Parallel: hot DB contexts (non-quick) + open actions + active goals + KV quick contexts
  const [hotRows, actionRows, goalRows, kvList] = await Promise.all([
    db.select().from(contexts).where(
      or(
        eq(contexts.contextType, "personal"),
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
    db
      .select({ id: nodes.id, type: nodes.type, metadata: nodes.metadata, createdAt: nodes.createdAt, importance: nodes.importance })
      .from(nodes)
      .where(
        and(
          eq(nodes.type, "goal"),
          sql`(${nodes.metadata}->>'status') IS DISTINCT FROM 'completed'`
        )
      ),
    env.BRAIN_KV.list({ prefix: "CTX:quick:" }),
  ]);

  // Fetch KV quick contexts
  const kvQuickContexts = await Promise.all(
    kvList.keys.map(async (key) => {
      const raw = await env.BRAIN_KV.get(key.name);
      return raw ? JSON.parse(raw) : null;
    })
  );
  const quickRows = kvQuickContexts.filter(Boolean).map((c: any) => ({
    name: c.name as string,
    contextType: c.contextType as string,
    content: c.content as string,
    metadata: (c.metadata ?? {}) as Record<string, unknown>,
    pinned: (c.pinned ?? false) as boolean,
    lastTouched: (c.lastTouched ?? c.updatedAt ?? "") as string,
  }));

  // Batch tag fetch for all action + goal node IDs (avoid N+1)
  const allNodeIds = [...actionRows, ...goalRows].map(r => r.id);
  const tagsByNodeId = new Map<string, string[]>();
  if (allNodeIds.length > 0) {
    const tagRows = await db
      .select({ nodeId: nodeTags.nodeId, tagName: nodeTags.tagName })
      .from(nodeTags)
      .where(inArray(nodeTags.nodeId, allNodeIds));

    for (const tr of tagRows) {
      const list = tagsByNodeId.get(tr.nodeId) ?? [];
      list.push(tr.tagName);
      tagsByNodeId.set(tr.nodeId, list);
    }
  }

  const hydrateRow = (r: typeof actionRows[number]) => ({
    id: r.id,
    type: r.type,
    metadata: r.metadata as Record<string, unknown>,
    tags: tagsByNodeId.get(r.id) ?? [],
    created_at: r.createdAt instanceof Date ? r.createdAt.toISOString() : (r.createdAt ?? ""),
    importance: r.importance ?? null,
  });

  const actionsWithTags: InitCache["actions"] = actionRows.map(hydrateRow);
  const goalsWithTags: InitCache["goals"] = goalRows.map(hydrateRow);

  // Split hot DB contexts by type
  const personal = hotRows.find(r => r.contextType === "personal") ?? null;
  const hot = hotRows.filter(r => r.contextType !== "personal");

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
    quick: quickRows,
    hot: hot.map(toRow),
    actions: actionsWithTags,
    goals: goalsWithTags,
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
// Init Context
// ---------------------------------------------------------------------------

type InitNode = {
  id: string;
  metadata: Record<string, unknown>;
  tags: string[];
  created_at: string;
  importance: number | null;
};

export interface InitResult {
  personal: unknown | null;
  quick_contexts: unknown[];
  hot_contexts: unknown[];
  actions: InitNode[];
  goals: InitNode[];
  context_proposals: unknown[];
  playbook: { name: string; content: string } | null;
}

export async function initContext(
  playbookName: string | null,
  db: Database,
  env: Env
): Promise<InitResult> {
  // KV-first: try cache + playbook in parallel
  const playbookPromise = playbookName
    ? loadPlaybook(playbookName, db).catch(() => null)
    : Promise.resolve(null);

  const [cache, playbook] = await Promise.all([
    getInitCache(env),
    playbookPromise,
  ]);

  const toInitNode = (a: InitCache["actions"][number]): InitNode => ({
    id: a.id, metadata: a.metadata, tags: a.tags, created_at: a.created_at, importance: a.importance,
  });

  // Cache hit — return immediately
  if (cache) {
    return {
      personal: cache.personal,
      quick_contexts: cache.quick,
      hot_contexts: cache.hot,
      actions: cache.actions.map(toInitNode),
      goals: (cache.goals ?? []).map(toInitNode),
      context_proposals: cache.context_proposals ?? [],
      playbook: playbook as { name: string; content: string } | null,
    };
  }

  // Cache miss — rebuild then read
  await rebuildInitCache(db, env);
  const freshCache = await getInitCache(env);

  return {
    personal: freshCache?.personal ?? null,
    quick_contexts: freshCache?.quick ?? [],
    hot_contexts: freshCache?.hot ?? [],
    actions: (freshCache?.actions ?? []).map(toInitNode),
    goals: (freshCache?.goals ?? []).map(toInitNode),
    context_proposals: freshCache?.context_proposals ?? [],
    playbook: playbook as { name: string; content: string } | null,
  };
}

