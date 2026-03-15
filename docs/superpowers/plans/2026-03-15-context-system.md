# Context System Implementation Plan

> **For agentic workers:** REQUIRED: Use superpowers:subagent-driven-development (if subagents available) or superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a persistent context layer (`mb_contexts`) to mcp-brain — living summaries of projects, topics, and user profile, cached in KV for instant init, maintained by both agents and consolidation.

**Architecture:** New `mb_contexts` table separate from `mb_nodes`. Dual storage: DB for persistence + semantic search, KV for fast init. Consolidation proposes updates via `pending_updates`; agent reviews with user. `init_context` becomes KV-first (one read). `search_nodes` queries both tables in parallel.

**Tech Stack:** Drizzle ORM, pgvector, Cloudflare KV, Workers AI BGE-M3 embeddings

---

## Design Decisions

1. **Dual storage**: DB (persistent, embeddings, semantic search) + KV (single cache key for instant init)
2. **Three context types**: `personal` (always hot, one per user), `quick` (inter-agent handoff), `thematic` (projects, topics, emergent)
3. **No source_ids**: Contexts are autonomous syntheses — semantic search bridges to individual nodes when needed
4. **Authority split**: Consolidation proposes (`pending_updates` field), agent disposes with user confirmation
5. **Init = KV-first**: Single KV read (`INIT:cache`) returns everything. Zero DB queries on warm path.
6. **Goals/Actions stay as nodes**: Actions cached in KV init cache when open. Goals queried via search as today.
7. **Separate table**: `mb_contexts` (not a node type) — contexts are a layer above nodes
8. **Hot triggers**: (a) pinned explicitly, (b) has pending_updates, (c) touched within 72h, (d) personal/quick type always hot
9. **Search unification**: `search_nodes` queries both tables, returns `contexts[]` + `results[]`

---

## File Structure

### New Files
- `src/contexts.ts` — Context CRUD, semantic search, KV cache rebuild, init
- `src/sql/002-contexts.sql` — Migration SQL

### Modified Files
- `src/schema.ts` — Add `mb_contexts` table + indexes
- `src/context.ts` — Rewrite to delegate to new system (kept for backward compat)
- `src/consolidation.ts` — Add `stepContexts` after existing pipeline
- `src/nodes.ts` — Export `searchNodes` params needed by contexts.ts
- `src/mcp.ts` — Add `manage_context` tool, update `search_nodes` + `init_context` handlers, deprecate `manage_quick_context`
- `CLAUDE.md` — Update schema docs, init_context format, add contexts section

---

## Chunk 1: Schema + Context CRUD

### Task 1: Add mb_contexts to schema.ts

**Files:**
- Modify: `src/schema.ts`

- [ ] **Step 1: Add `boolean` to imports**

```typescript
// src/schema.ts line 1 — add boolean to the import
import { pgTable, text, uuid, jsonb, index, timestamp, primaryKey, integer, real, boolean } from "drizzle-orm/pg-core";
```

- [ ] **Step 2: Add contexts table definition after the playbooks table**

```typescript
export const contexts = pgTable(
  "mb_contexts",
  {
    name: text("name").primaryKey(),
    contextType: text("context_type").notNull().default("thematic"),
    content: text("content").notNull().default(""),
    pendingUpdates: jsonb("pending_updates").$type<unknown[] | null>(),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    embedding: vector("embedding", { dimensions: 1024 }),
    lastTouched: timestamp("last_touched", { withTimezone: true }).notNull(),
    pinned: boolean("pinned").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("idx_mb_contexts_type").on(table.contextType),
    index("idx_mb_contexts_last_touched").on(table.lastTouched),
    index("idx_mb_contexts_pinned").on(table.pinned),
    index("idx_mb_contexts_embedding").using("hnsw", table.embedding.op("vector_cosine_ops")),
  ]
);
```

- [ ] **Step 3: Typecheck**

Run: `pnpm run typecheck`
Expected: PASS

- [ ] **Step 4: Commit**

```bash
git add src/schema.ts
git commit -m "feat: add mb_contexts table to Drizzle schema"
```

---

### Task 2: Create and run migration SQL

**Files:**
- Create: `src/sql/002-contexts.sql`

- [ ] **Step 0: Create src/sql/ directory**

```bash
mkdir -p src/sql
```

- [ ] **Step 1: Create migration file**

```sql
-- src/sql/002-contexts.sql
-- Context system: persistent living summaries above raw nodes

CREATE TABLE IF NOT EXISTS mb_contexts (
  name TEXT PRIMARY KEY,
  context_type TEXT NOT NULL DEFAULT 'thematic',
  content TEXT NOT NULL DEFAULT '',
  pending_updates JSONB,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  embedding vector(1024),
  last_touched TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  pinned BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mb_contexts_type ON mb_contexts(context_type);
CREATE INDEX IF NOT EXISTS idx_mb_contexts_last_touched ON mb_contexts(last_touched);
CREATE INDEX IF NOT EXISTS idx_mb_contexts_pinned ON mb_contexts(pinned);
CREATE INDEX IF NOT EXISTS idx_mb_contexts_embedding ON mb_contexts USING hnsw (embedding vector_cosine_ops);
```

- [ ] **Step 2: Run migration against Supabase**

Connect to Supabase SQL editor or use psql with the direct connection string (NOT the pooler URL — Hyperdrive pooler doesn't support DDL):

```bash
psql "$SUPABASE_DB_URL" -f src/sql/002-contexts.sql
```

If no direct psql access, run the SQL via the Supabase dashboard SQL editor.

- [ ] **Step 3: Verify table exists**

```sql
SELECT column_name, data_type FROM information_schema.columns
WHERE table_name = 'mb_contexts' ORDER BY ordinal_position;
```

Expected: 10 columns (name, context_type, content, pending_updates, metadata, embedding, last_touched, pinned, created_at, updated_at)

- [ ] **Step 4: Commit**

```bash
git add src/sql/002-contexts.sql
git commit -m "feat: add mb_contexts migration SQL"
```

---

### Task 3: Create src/contexts.ts — CRUD + search

**Files:**
- Create: `src/contexts.ts`

- [ ] **Step 1: Create the file with types and CRUD**

```typescript
// src/contexts.ts — Context CRUD, search, KV cache

import { eq, and, or, gt, desc, sql, isNotNull, inArray } from "drizzle-orm";
import { contexts, nodes, nodeTags } from "./schema.js";
import { embed } from "./ai.js";
import type { Database } from "./database.js";
import type { Env } from "./env.js";

const INIT_CACHE_KEY = "INIT:cache";

// --- Types ---

export interface ContextInput {
  name: string;
  contextType?: "personal" | "quick" | "thematic";
  content: string;
  metadata?: Record<string, unknown>;
  pinned?: boolean;
}

export interface InitCache {
  personal: Record<string, unknown> | null;
  quick: Record<string, unknown>[];
  hot: Record<string, unknown>[];
  actions: Array<{
    id: string;
    metadata: Record<string, unknown>;
    tags: string[];
    created_at: string;
    importance: number | null;
  }>;
}

// --- CRUD ---

export async function createContext(
  input: ContextInput,
  db: Database,
  env: Env
) {
  const now = new Date();
  const embedText = `context: ${input.name} ${input.content}`;
  const embeddingVec = await embed(embedText, env);

  const [row] = await db.insert(contexts).values({
    name: input.name,
    contextType: input.contextType ?? "thematic",
    content: input.content,
    metadata: input.metadata ?? {},
    pinned: input.pinned ?? false,
    embedding: embeddingVec,
    lastTouched: now,
    createdAt: now,
    updatedAt: now,
  }).returning();

  rebuildInitCache(db, env).catch(() => {});
  return row;
}

export async function getContext(name: string, db: Database) {
  const [row] = await db.select().from(contexts)
    .where(eq(contexts.name, name)).limit(1);
  return row ?? null;
}

export async function updateContext(
  name: string,
  updates: {
    content?: string;
    metadata?: Record<string, unknown>;
    pendingUpdates?: unknown[] | null;
    pinned?: boolean;
  },
  db: Database,
  env: Env
) {
  const existing = await getContext(name, db);
  if (!existing) return null;

  const newContent = updates.content ?? existing.content;
  const contentChanged = newContent !== existing.content;

  // Only re-embed if content actually changed (embed call is ~1.5s)
  const embeddingVec = contentChanged
    ? await embed(`context: ${name} ${newContent}`, env)
    : undefined;

  const merged = updates.metadata
    ? { ...(existing.metadata as object), ...updates.metadata }
    : existing.metadata;

  const now = new Date();
  const setClause: Record<string, unknown> = {
    content: newContent,
    metadata: merged,
    pendingUpdates: updates.pendingUpdates !== undefined
      ? updates.pendingUpdates : existing.pendingUpdates,
    pinned: updates.pinned ?? existing.pinned,
    lastTouched: now,
    updatedAt: now,
  };
  if (embeddingVec) setClause.embedding = embeddingVec;

  const [row] = await db.update(contexts).set(setClause)
    .where(eq(contexts.name, name)).returning();

  rebuildInitCache(db, env).catch(() => {});
  return row;
}

export async function deleteContext(name: string, db: Database, env: Env) {
  const result = await db.delete(contexts)
    .where(eq(contexts.name, name))
    .returning({ name: contexts.name });

  if (result.length > 0) {
    rebuildInitCache(db, env).catch(() => {});
    return true;
  }
  return false;
}

export async function listContextsFn(
  db: Database,
  filters?: { contextType?: string; pinned?: boolean }
) {
  const conds = [];
  if (filters?.contextType) conds.push(eq(contexts.contextType, filters.contextType));
  if (filters?.pinned !== undefined) conds.push(eq(contexts.pinned, filters.pinned));

  const q = conds.length > 0
    ? db.select().from(contexts).where(and(...conds))
    : db.select().from(contexts);

  return q.orderBy(desc(contexts.updatedAt));
}

// --- Semantic Search ---

export async function searchContexts(
  query: string,
  db: Database,
  env: Env,
  limit = 3
) {
  const qEmbed = await embed(query, env);
  const vecStr = `[${qEmbed.join(",")}]`;

  const rows = await db.select({
    name: contexts.name,
    contextType: contexts.contextType,
    content: contexts.content,
    pendingUpdates: contexts.pendingUpdates,
    metadata: contexts.metadata,
    pinned: contexts.pinned,
    updatedAt: contexts.updatedAt,
    distance: sql<number>`${contexts.embedding} <=> ${vecStr}::vector`,
  })
    .from(contexts)
    .where(sql`${contexts.embedding} <=> ${vecStr}::vector < 0.7`)
    .orderBy(sql`${contexts.embedding} <=> ${vecStr}::vector`)
    .limit(limit);

  return rows.map(r => ({ ...r, score: +(1 - r.distance).toFixed(4) }));
}

// --- KV Init Cache ---

export async function rebuildInitCache(db: Database, env: Env) {
  const [hotContexts, openActions] = await Promise.all([
    db.select().from(contexts).where(or(
      eq(contexts.contextType, "personal"),
      eq(contexts.contextType, "quick"),
      eq(contexts.pinned, true),
      isNotNull(contexts.pendingUpdates),
      gt(contexts.lastTouched, sql`NOW() - INTERVAL '72 hours'`)
    )).orderBy(desc(contexts.updatedAt)),

    db.select({
      id: nodes.id, metadata: nodes.metadata,
      createdAt: nodes.createdAt, importance: nodes.importance,
    }).from(nodes).where(and(
      eq(nodes.type, "action"),
      sql`(${nodes.metadata}->>'resolved')::boolean IS NOT TRUE`
    )).orderBy(desc(nodes.createdAt)).limit(50),
  ]);

  // Tags for actions
  const ids = openActions.map(a => a.id);
  const tagMap: Record<string, string[]> = {};
  if (ids.length > 0) {
    const tagRows = await db.select().from(nodeTags)
      .where(inArray(nodeTags.nodeId, ids));
    for (const r of tagRows) {
      (tagMap[r.nodeId] ??= []).push(r.tagName);
    }
  }

  const cache: InitCache = {
    personal: hotContexts.find(c => c.contextType === "personal") ?? null,
    quick: hotContexts.filter(c => c.contextType === "quick"),
    hot: hotContexts.filter(c => c.contextType === "thematic"),
    actions: openActions.map(a => ({
      id: a.id,
      metadata: a.metadata as Record<string, unknown>,
      tags: tagMap[a.id] ?? [],
      created_at: a.createdAt?.toISOString() ?? "",
      importance: a.importance,
    })),
  };

  await env.BRAIN_KV.put(INIT_CACHE_KEY, JSON.stringify(cache));
}

export async function getInitCache(env: Env): Promise<InitCache | null> {
  const raw = await env.BRAIN_KV.get(INIT_CACHE_KEY);
  return raw ? JSON.parse(raw) : null;
}
```

- [ ] **Step 2: Typecheck**

Run: `pnpm run typecheck`
Expected: PASS (or minor type issues to fix — the `Database` type import may need adjustment; check `src/database.ts` for the exact export)

- [ ] **Step 3: Commit**

```bash
git add src/contexts.ts
git commit -m "feat: context CRUD, search, and KV cache layer"
```

---

## Chunk 2: Init Rewrite + MCP Tools

### Task 4: Rewrite initContext to KV-first

**Files:**
- Modify: `src/context.ts`

The existing `initContext` in `src/context.ts` runs 5-6 parallel DB queries. Replace it with a KV-first approach: one KV read for contexts + actions, one DB query for playbook.

- [ ] **Step 1: Update imports in context.ts**

Add import for the new contexts module at the top:

```typescript
import { getInitCache, rebuildInitCache } from "./contexts.js";
```

- [ ] **Step 2: Update InitResult interface**

Replace the existing `InitResult` interface:

```typescript
interface InitResult {
  personal: unknown | null;
  quick_contexts: unknown[];
  hot_contexts: unknown[];
  actions: Array<{
    id: string;
    metadata: Record<string, unknown>;
    tags: string[];
    created_at: string;
    importance: number | null;
  }>;
  playbook: { name: string; content: string } | null;
}
```

- [ ] **Step 3: Rewrite the initContext function**

Replace the entire `initContext` function body:

```typescript
export async function initContext(
  playbookName: string | null,
  db: Database,
  env: Env
): Promise<InitResult> {
  // KV-first: one read for all contexts + actions
  const [cache, playbook] = await Promise.all([
    getInitCache(env),
    playbookName ? loadPlaybook(playbookName, db).catch(() => null) : Promise.resolve(null),
  ]);

  if (cache) {
    return {
      personal: cache.personal,
      quick_contexts: cache.quick,
      hot_contexts: cache.hot,
      actions: cache.actions,
      playbook: playbook as { name: string; content: string } | null,
    };
  }

  // Cold start — rebuild from DB
  await rebuildInitCache(db, env);
  const fresh = await getInitCache(env);

  return {
    personal: fresh?.personal ?? null,
    quick_contexts: fresh?.quick ?? [],
    hot_contexts: fresh?.hot ?? [],
    actions: fresh?.actions ?? [],
    playbook: playbook as { name: string; content: string } | null,
  };
}
```

- [ ] **Step 4: Clean up imports**

Remove imports that are no longer used by the new `initContext`: `searchNodes` from `nodes.js`, `nodes` from schema, `sql`/`eq` from drizzle-orm.

**Keep these imports** — they're still needed:
- `loadPlaybook` from `"./playbooks.js"` — used in the new initContext
- `type Database` from `"./database.js"` — used in function signature
- `type Env` from `"./env.js"` — used in function signature

The `RECENT_LIMIT`, `ACTION_LIMIT`, `INSIGHT_LIMIT` constants can be removed.

Keep the quick context helper functions (`saveContext`, `loadContext`, `listContexts`, `clearContext`) — they'll be deprecated later but kept for backward compat.

- [ ] **Step 5: Typecheck**

Run: `pnpm run typecheck`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add src/context.ts
git commit -m "feat: rewrite initContext to KV-first — zero DB queries on warm path"
```

---

### Task 5: Add manage_context MCP tool

**Files:**
- Modify: `src/mcp.ts`

- [ ] **Step 1: Add imports at top of mcp.ts**

```typescript
import {
  createContext, getContext, updateContext, deleteContext,
  listContextsFn, rebuildInitCache,
} from "./contexts.js";
```

- [ ] **Step 2: Add the manage_context tool definition**

Add after the existing `manage_quick_context` tool. **Important:** Follow the existing `server.registerTool()` pattern with `withFallback`, NOT `server.tool()`:

```typescript
server.registerTool(
  "manage_context",
  {
    description:
      "Create, update, delete, list, or get persistent contexts — living summaries that serve as the agent's starting layer of knowledge. " +
      "Types: 'personal' (user profile synthesis, always loaded), 'quick' (session handoff between agents — replaces manage_quick_context), 'thematic' (project/topic summaries). " +
      "All hot contexts are loaded at init. Consolidation proposes updates in pending_updates — review with user before accepting. " +
      "To accept pending updates: read them, discuss with user, then call update with the merged content and pending_updates: null to clear. " +
      "Trigger: 'save context', 'update context', 'create context for X', 'sync', 'what contexts exist', 'resume'.",
    inputSchema: {
      action: z.enum(["create", "update", "delete", "list", "get"])
        .describe("Operation to perform"),
      name: z.string().max(100).optional()
        .describe("Context name (required for create/update/delete/get). Use lowercase-kebab: 'paperclip', 'personal', 'quick:session-label'"),
      context_type: z.enum(["personal", "quick", "thematic"]).optional()
        .describe("Required for create. personal=user profile, quick=session handoff, thematic=project/topic"),
      content: z.string().optional()
        .describe("The living summary text (required for create, partial update for update)"),
      metadata: z.record(z.unknown()).optional()
        .describe("Extra data. For quick: {project, status, next_steps[], open_questions[], relevant_files[]}"),
      pinned: z.boolean().optional()
        .describe("Pin to keep always loaded at init regardless of recency"),
      pending_updates: z.array(z.unknown()).nullable().optional()
        .describe("Set to null to clear after reviewing consolidation proposals"),
    },
  },
  async ({ action, name, context_type, content, metadata, pinned, pending_updates }) => withFallback(async () => {
    if (action === "list") {
      const rows = await listContextsFn(db, context_type ? { contextType: context_type } : undefined);
      return {
        content: [{ type: "text" as const, text: JSON.stringify({
          contexts: rows.map(r => ({
            name: r.name, context_type: r.contextType,
            content_preview: r.content.slice(0, 200),
            has_pending_updates: r.pendingUpdates != null,
            pinned: r.pinned, updated_at: r.updatedAt,
          })),
        }) }],
      };
    }

    if (!name) return { content: [{ type: "text" as const, text: JSON.stringify({ error: "name is required" }) }] };

    if (action === "get") {
      const ctx = await getContext(name, db);
      if (!ctx) return { content: [{ type: "text" as const, text: JSON.stringify({ error: `Context "${name}" not found` }) }] };
      return { content: [{ type: "text" as const, text: JSON.stringify(ctx) }] };
    }

    if (action === "create") {
      if (!content) return { content: [{ type: "text" as const, text: JSON.stringify({ error: "content is required for create" }) }] };
      const row = await createContext({ name, contextType: context_type, content, metadata, pinned }, db, env);
      return { content: [{ type: "text" as const, text: JSON.stringify({ ok: true, name: row.name, context_type: row.contextType }) }] };
    }

    if (action === "update") {
      const row = await updateContext(name, {
        content, metadata, pinned,
        pendingUpdates: pending_updates !== undefined ? pending_updates : undefined,
      }, db, env);
      if (!row) return { content: [{ type: "text" as const, text: JSON.stringify({ error: `Context "${name}" not found` }) }] };
      return { content: [{ type: "text" as const, text: JSON.stringify({ ok: true, name: row.name }) }] };
    }

    if (action === "delete") {
      const ok = await deleteContext(name, db, env);
      if (!ok) return { content: [{ type: "text" as const, text: JSON.stringify({ error: `Context "${name}" not found` }) }] };
      return { content: [{ type: "text" as const, text: JSON.stringify({ ok: true, deleted: name }) }] };
    }

    return { content: [{ type: "text" as const, text: JSON.stringify({ error: "Unknown action" }) }] };
  })
);
```

- [ ] **Step 3: Update manage_quick_context to redirect internally**

In the existing `manage_quick_context` handler, add a deprecation note to the description and internally redirect operations to the context system. At the top of the handler, add:

```typescript
// For "save": create or update a quick context
if (action === "save") {
  const ctxName = `quick:${label}`;
  const existing = await getContext(ctxName, db);
  if (existing) {
    await updateContext(ctxName, {
      content: summary!,
      metadata: { project, status, next_steps, open_questions, relevant_files },
    }, db, env);
  } else {
    await createContext({
      name: ctxName,
      contextType: "quick",
      content: summary!,
      metadata: { project, status, next_steps, open_questions, relevant_files },
    }, db, env);
  }
  return { content: [{ type: "text" as const, text: JSON.stringify({ ok: true, label }) }] };
}
```

Similar redirects for load/list/clear. Keep the old KV functions as fallback for any contexts not yet migrated.

- [ ] **Step 4: Typecheck**

Run: `pnpm run typecheck`

- [ ] **Step 5: Commit**

```bash
git add src/mcp.ts
git commit -m "feat: add manage_context MCP tool, redirect manage_quick_context"
```

---

### Task 6: Update search_nodes for unified search

**Files:**
- Modify: `src/mcp.ts`

- [ ] **Step 1: Import searchContexts**

```typescript
import { searchContexts } from "./contexts.js";
```

(May already be importable if grouped with earlier imports.)

- [ ] **Step 2: Modify search_nodes handler**

In the `search_nodes` tool handler, run both searches in **parallel** using `Promise.all`. Modify the result to include a `contexts` field:

```typescript
// Replace the existing searchNodes call with a parallel search:
const [nodeResults, contextMatches] = await Promise.all([
  searchNodes(query, type, tags, limit, include_links, sort, since, min_importance, db, env),
  query
    ? searchContexts(query, db, env, 3).then(rows => rows.map(c => ({
        name: c.name, context_type: c.contextType,
        content: c.content,
        has_pending_updates: c.pendingUpdates != null,
        pinned: c.pinned, score: c.score,
      })))
    : Promise.resolve([]),
]);

// Modify the return to include contexts:
return {
  content: [{ type: "text" as const, text: JSON.stringify({
    contexts: contextMatches,  // NEW — contexts matching the query
    ...nodeResults,            // existing results field
  }) }],
};
```

**Note:** The query embedding is computed twice (once in searchNodes, once in searchContexts). For V1 this is acceptable — Workers AI embed calls are fast. A future optimization can extract the embedding and share it.

- [ ] **Step 3: Typecheck**

Run: `pnpm run typecheck`

- [ ] **Step 4: Test manually**

Deploy to dev (`pnpm run dev`), call `search_nodes` with a query, verify the response includes a `contexts` array (empty if no contexts exist yet).

- [ ] **Step 5: Commit**

```bash
git add src/mcp.ts
git commit -m "feat: unified search — search_nodes returns contexts alongside nodes"
```

---

### Task 7: Update init_context MCP tool handler

**Files:**
- Modify: `src/mcp.ts`

The `init_context` tool handler currently returns `quick_contexts`, `user_profile`, `recent`, `actions`, `insights`, `playbook`. Update it to return the new format.

- [ ] **Step 1: Update the init_context handler return value**

The `initContext()` function already returns the new format (from Task 4). The MCP handler just needs to pass it through. Verify the handler calls `initContext(playbookName, db, env)` and returns the result as JSON.

If the handler previously did any post-processing of the old format (like filtering or transforming), remove it and pass the new result directly.

- [ ] **Step 2: Update the tool description**

Update the `init_context` tool description to reflect the new return format:

```typescript
"Initialize a conversation session. Returns: personal context (user profile synthesis), " +
"quick_contexts (session handoffs), hot_contexts (active project/topic summaries), " +
"actions (open tasks), and playbook. All loaded from KV cache — instant response. " +
"If a context has pending_updates, review consolidation proposals with the user."
```

- [ ] **Step 3: Commit**

```bash
git add src/mcp.ts
git commit -m "feat: update init_context to return new context-based format"
```

---

### Task 8: Wire action KV sync into node operations

**Files:**
- Modify: `src/mcp.ts`

When an action node is created, updated, or resolved, the KV init cache needs rebuilding so the actions list stays fresh.

- [ ] **Step 1: Add cache rebuild triggers in create_node handler**

After the `createNode()` call succeeds, check if the type is "action" and trigger a cache rebuild:

```typescript
// In create_node handler, after: const result = await createNode(...)
if (type === "action") {
  rebuildInitCache(db, env).catch(() => {}); // fire-and-forget
}
```

- [ ] **Step 2: Add cache rebuild trigger in update_node handler**

After `updateNode()`, check if the node is an action:

```typescript
// In update_node handler, after: const result = await updateNode(...)
// Need to know the node type — either from the result or by pre-fetching
if (result.ok) {
  // If the node is an action, rebuild cache
  // The result should include the type, or check the metadata for resolved field
  const nodeRow = await db.select({ type: nodes.type }).from(nodes)
    .where(eq(nodes.id, node_id)).limit(1);
  if (nodeRow[0]?.type === "action") {
    rebuildInitCache(db, env).catch(() => {});
  }
}
```

Alternatively, if `updateNode` already returns the type in its result, use that instead of an extra query.

- [ ] **Step 3: Typecheck + commit**

```bash
pnpm run typecheck
git add src/mcp.ts
git commit -m "feat: sync action cache on create/update node"
```

---

## Chunk 3: Consolidation + Migration

### Task 9: Add stepContexts to consolidation pipeline

**Files:**
- Modify: `src/consolidation.ts`

This new step runs after the existing pipeline (stepScore → stepInsights → stepConsolidate). It finds contexts that have semantically related new nodes and generates `pending_updates`.

- [ ] **Step 1: Add imports at top of consolidation.ts**

```typescript
import { contexts } from "./schema.js";
import { rebuildInitCache } from "./contexts.js";
```

(`callLLM`, `eq`, `or`, `gt`, `sql`, `and`, `nodes` should already be imported — verify and add any missing ones.)

- [ ] **Step 2: Add stepContexts function**

```typescript
async function stepContexts(
  db: Database,
  env: Env
): Promise<{ contexts_updated: string[] }> {
  // Get all thematic + personal contexts
  const allCtx = await db.select().from(contexts)
    .where(or(
      eq(contexts.contextType, "thematic"),
      eq(contexts.contextType, "personal")
    ));

  if (allCtx.length === 0) return { contexts_updated: [] };

  // IMPORTANT: Parallelize vector searches to avoid N+1 pattern
  // (This project had a critical N+1 incident with sequential queries)
  const ctxWithEmbeddings = allCtx.filter(c => c.embedding);
  const relatedByCtx = await Promise.all(
    ctxWithEmbeddings.map(ctx => {
      const vecStr = JSON.stringify(ctx.embedding);
      return db.select({
        id: nodes.id, type: nodes.type, metadata: nodes.metadata,
        distance: sql<number>`${nodes.embedding} <=> ${vecStr}::vector`,
      }).from(nodes).where(and(
        gt(nodes.createdAt, ctx.updatedAt),
        sql`${nodes.embedding} <=> ${vecStr}::vector < 0.5`
      )).orderBy(sql`${nodes.embedding} <=> ${vecStr}::vector`).limit(20);
    })
  );

  // Filter to contexts that have new related nodes
  const ctxWithUpdates = ctxWithEmbeddings
    .map((ctx, i) => ({ ctx, related: relatedByCtx[i] }))
    .filter(({ related }) => related.length > 0);

  if (ctxWithUpdates.length === 0) return { contexts_updated: [] };

  // Batch all contexts into a SINGLE LLM call to avoid N sequential LLM calls
  const batchPrompt = ctxWithUpdates.map(({ ctx, related }) => {
    const nodeList = related.map(n =>
      `- [${n.type}] ${JSON.stringify(n.metadata).slice(0, 200)}`
    ).join("\n");
    return `=== CONTEXT: "${ctx.name}" ===\nCurrent summary:\n${ctx.content}\n\nNew related info:\n${nodeList}`;
  }).join("\n\n---\n\n");

  // callLLM returns a string directly
  const resp = await callLLM([{
    role: "user",
    content: `You maintain living context summaries. For each context below, suggest updates based on new information. Return a JSON object where keys are context names and values are arrays of suggestions (each with a "content" field). Only suggest genuinely new info. Use empty array [] for contexts with nothing to update.\n\nFormat: {"context-name": [{"content": "..."}], ...}\n\n${batchPrompt}`,
  }], 1000, env, db);

  const updated: string[] = [];
  try {
    const match = resp.match(/\{[\s\S]*\}/);
    if (!match) return { contexts_updated: [] };
    const allSuggestions = JSON.parse(match[0]) as Record<string, unknown[]>;

    for (const { ctx } of ctxWithUpdates) {
      const suggestions = allSuggestions[ctx.name];
      if (!Array.isArray(suggestions) || suggestions.length === 0) continue;

      const existing = (ctx.pendingUpdates as unknown[]) ?? [];
      await db.update(contexts).set({
        pendingUpdates: [...existing, ...suggestions],
      }).where(eq(contexts.name, ctx.name));
      updated.push(ctx.name);
    }
  } catch { /* skip on parse failure */ }

  // Rebuild KV cache if any contexts were updated (rebuildInitCache imported statically at top)
  if (updated.length > 0) {
    await rebuildInitCache(db, env);
  }

  return { contexts_updated: updated };
}
```

- [ ] **Step 3: Add stepContexts to the pipeline orchestrator**

In `runConsolidationPipeline`, add `stepContexts` after `stepConsolidate`:

```typescript
// After: const consolidateResult = await stepConsolidate(db, env);
const contextResult = await stepContexts(db, env);
```

Include `contextResult` in the pipeline history stored in KV.

- [ ] **Step 4: Typecheck**

Run: `pnpm run typecheck`

- [ ] **Step 5: Commit**

```bash
git add src/consolidation.ts
git commit -m "feat: add stepContexts — consolidation proposes context updates"
```

---

### Task 10: Data migration — seed initial contexts

**Files:**
- Modify: `src/contexts.ts` (add migration function)
- Modify: `src/mcp.ts` or `src/index.ts` (trigger migration on first request)

- [ ] **Step 1: Add migration function to contexts.ts**

```typescript
import { getSetting, setSetting } from "./settings.js";
import { tags } from "./schema.js";
import { callLLM } from "./ai.js";

// Migration helper: create context WITHOUT triggering cache rebuild per call.
// This avoids N unnecessary fire-and-forget rebuilds during migration.
// We do one rebuild at the end.
async function createContextNoCache(
  input: ContextInput,
  db: Database,
  env: Env
) {
  const now = new Date();
  const embedText = `context: ${input.name} ${input.content}`;
  const embeddingVec = await embed(embedText, env);

  const [row] = await db.insert(contexts).values({
    name: input.name,
    contextType: input.contextType ?? "thematic",
    content: input.content,
    metadata: input.metadata ?? {},
    pinned: input.pinned ?? false,
    embedding: embeddingVec,
    lastTouched: now,
    createdAt: now,
    updatedAt: now,
  }).returning();

  return row;
}

export async function migrateToContexts(db: Database, env: Env) {
  const done = await getSetting<boolean>("contexts_migrated", db, env);
  if (done) return;

  // 1. Personal context from user profile node
  const [userProfile] = await db.select()
    .from(nodes)
    .where(sql`${nodes.type} = 'person' AND (${nodes.metadata}->>'is_user')::boolean = true`)
    .limit(1);

  if (userProfile) {
    const m = userProfile.metadata as Record<string, unknown>;
    const parts = [
      m.identité ? `## Identité\n${m.identité}` : "",
      m.préférences ? `## Préférences\n${m.préférences}` : "",
      m.projets ? `## Projets\n${m.projets}` : "",
      m.relations ? `## Relations\n${m.relations}` : "",
    ].filter(Boolean);

    await createContextNoCache({
      name: "personal",
      contextType: "personal",
      content: parts.join("\n\n") || `${m.name ?? "User"} profile`,
      metadata: { source_node_id: userProfile.id, name: m.name, email: m.email },
      pinned: true,
    }, db, env);
  }

  // 2. Migrate quick contexts from KV — parallelize reads
  const listed = await env.BRAIN_KV.list({ prefix: "CTX:" });
  const kvReads = await Promise.all(
    listed.keys.map(key => env.BRAIN_KV.get(key.name))
  );
  for (const raw of kvReads) {
    if (!raw) continue;
    const qc = JSON.parse(raw);
    try {
      await createContextNoCache({
        name: `quick:${qc.label}`,
        contextType: "quick",
        content: qc.summary,
        metadata: {
          project: qc.project, status: qc.status,
          next_steps: qc.next_steps, open_questions: qc.open_questions,
          relevant_files: qc.relevant_files,
        },
      }, db, env);
    } catch { /* skip duplicates */ }
  }

  // 3. Create thematic contexts from project tags
  // Note: sequential LLM calls are unavoidable here (each needs different input),
  // but this is a one-time migration so ~3s/tag is acceptable.
  const projectTags = await db.select().from(tags)
    .where(eq(tags.kind, "project"));

  for (const tag of projectTags) {
    const related = await db.select({
      type: nodes.type, metadata: nodes.metadata,
    }).from(nodes)
      .innerJoin(nodeTags, eq(nodeTags.nodeId, nodes.id))
      .where(eq(nodeTags.tagName, tag.name))
      .orderBy(desc(nodes.createdAt))
      .limit(15);

    if (related.length === 0) continue;

    const nodeList = related.map(n =>
      `- [${n.type}] ${JSON.stringify(n.metadata).slice(0, 300)}`
    ).join("\n");

    // callLLM returns a string directly
    const text = await callLLM([{
      role: "user",
      content: `Create a concise 2-4 paragraph context summary for the project/topic "${tag.name}" based on these notes:\n${nodeList}\n\nCover: what it is, current state, key decisions made, what's next. Write in the language that matches the notes (French or English).`,
    }], 500, env, db);

    if (text) {
      try {
        await createContextNoCache({
          name: tag.name,
          contextType: "thematic",
          content: text,
          metadata: { project_tag: tag.name },
        }, db, env);
      } catch { /* skip on failure */ }
    }
  }

  await setSetting("contexts_migrated", true, db, env);

  // Single cache rebuild at the end (NOT per-create)
  await rebuildInitCache(db, env);
}
```

- [ ] **Step 2: Trigger migration lazily**

The migration should NOT run on every request (it adds a KV read to the critical path). Instead, trigger it from the `init_context` tool handler — it only runs once per deploy and `init_context` is called once per conversation.

In the `init_context` handler in `src/mcp.ts`, add before the `initContext()` call:

```typescript
import { migrateToContexts } from "./contexts.js";

// Inside init_context handler, before initContext():
await migrateToContexts(db, env);
```

The `contexts_migrated` setting (KV-cached) prevents re-running. After first execution, it's a single KV read that returns immediately.

- [ ] **Step 3: Typecheck**

Run: `pnpm run typecheck`

- [ ] **Step 4: Test migration locally**

Run `pnpm run dev`, trigger any MCP call to fire the migration. Check:
- Personal context exists: `SELECT * FROM mb_contexts WHERE context_type = 'personal'`
- Quick contexts migrated: `SELECT * FROM mb_contexts WHERE context_type = 'quick'`
- Project contexts created: `SELECT * FROM mb_contexts WHERE context_type = 'thematic'`
- KV cache populated: check via `init_context` call

- [ ] **Step 5: Commit**

```bash
git add src/contexts.ts src/mcp.ts
git commit -m "feat: migrate existing data to context system"
```

---

### Task 11: Update CLAUDE.md

**Files:**
- Modify: `CLAUDE.md`

- [ ] **Step 1: Add contexts to the Schema section**

Add after the playbooks table:

```markdown
- `mb_contexts` — name (PK), context_type (personal|quick|thematic), content, pending_updates (jsonb), metadata (jsonb), embedding, last_touched, pinned (bool)
```

- [ ] **Step 2: Update the Structure section**

Add:
```markdown
- `src/contexts.ts` — context CRUD, semantic search, KV init cache, migration
```

- [ ] **Step 3: Update the Key Patterns section**

Add:
```markdown
- **Context system**: persistent living summaries in `mb_contexts` (separate from nodes). Dual storage: DB for persistence/search, KV (`INIT:cache`) for instant init. Three types: personal (always hot), quick (handoff), thematic (projects/topics). Consolidation proposes `pending_updates`; agent reviews with user.
- **KV-first init**: `init_context` reads one KV key for all hot contexts + open actions. Zero DB queries on warm path. Cache rebuilt on any context/action mutation.
- Quick-context functions in `src/context.ts` redirect to `manage_context` internally. Legacy `CTX:` KV prefix kept for backward compat.
```

- [ ] **Step 4: Update MCP Tools count and list**

Update the tool count and add `manage_context` to the list:
```markdown
## MCP Tools (23)
...
Context: manage_context (replaces manage_quick_context for new usage)
```

- [ ] **Step 5: Update init_context return format**

In the Key Patterns or wherever init_context is documented:
```markdown
- `init_context` returns: `{personal, quick_contexts[], hot_contexts[], actions[], playbook}`. All from KV cache except playbook (DB).
```

- [ ] **Step 6: Commit**

```bash
git add CLAUDE.md
git commit -m "docs: update CLAUDE.md for context system"
```

---

### Task 12: Deploy and verify

- [ ] **Step 1: Full typecheck**

Run: `pnpm run typecheck`
Expected: PASS

- [ ] **Step 2: Deploy**

Run: `pnpm run deploy`
Expected: Successful deployment

- [ ] **Step 3: Verify init_context**

Call `init_context` via MCP. Verify response includes:
- `personal` — the user profile context (non-null after migration)
- `quick_contexts` — any migrated session handoffs
- `hot_contexts` — project contexts from migration
- `actions` — open action nodes
- `playbook` — daily-focus content

- [ ] **Step 4: Verify manage_context**

Test each action:
- `manage_context(action: "list")` — lists all contexts
- `manage_context(action: "get", name: "personal")` — returns personal context
- `manage_context(action: "create", name: "test", context_type: "thematic", content: "test context")` — creates new context
- `manage_context(action: "delete", name: "test")` — deletes it

- [ ] **Step 5: Verify unified search**

Call `search_nodes(query: "paperclip")`. Verify response includes both `contexts` array and `results` array.

- [ ] **Step 6: Final commit (if any fixes needed)**

```bash
git add -A
git commit -m "fix: post-deploy adjustments for context system"
```

---

## Known Trade-offs (from historical pattern review)

1. **Fire-and-forget cache rebuild**: `rebuildInitCache(db, env).catch(() => {})` runs without `ctx.waitUntil()` — the Worker may terminate it after response is sent. Same risk as existing access count bumps. If dropped, cache stays stale until next mutation. Acceptable for V1. **Future fix:** thread `ExecutionContext` into `createMcpBrainServer` and use `ctx.waitUntil()`.

2. **Double embed in unified search**: `searchNodes` and `searchContexts` each call `embed()` separately (~1.5s each = ~3s total). This is a regression from current ~1.5s search. **V1 mitigation:** the searches run in `Promise.all` so it's still ~1.5s wall time (parallel embed calls). **Future fix:** extract embedding once and pass vector to both functions.

3. **Consolidation cron has no Hyperdrive fallback**: Pre-existing issue. `stepContexts` inherits this. Not a regression.

---

## Breaking Changes

**`init_context` response format changes:**
- `user_profile` → replaced by `personal` (the personal context, richer synthesis)
- `recent` → removed (agent can search if needed, contexts provide the summary layer)
- `insights` → removed (absorbed into context `pending_updates` by consolidation)
- `quick_contexts` → still present but now from `mb_contexts` table, not raw KV
- `hot_contexts` → NEW field with active thematic contexts
- `actions` → still present but now from KV cache, not live DB query

**Impact:** The user's `~/.claude/CLAUDE.md` references the old init format and must be updated manually after deploy. The project `CLAUDE.md` is updated by Task 11.

**`manage_quick_context`:** Still works but internally redirects to the new context system. Agents should migrate to `manage_context` over time.

---

## Future Enhancements (not in this plan)

- **Auto-context from goal pins**: When a goal is pinned for today and references a project, auto-promote that project's context to hot
- **"Focus du jour" auto-context**: A computed daily context that references pinned goals (not persisted, generated at init)
- **Context decay tuning**: Adjustable decay window (currently 72h hardcoded)
- **Context versioning**: Track content changes over time
- **Remove manage_quick_context**: Once all agents are updated to use manage_context
- **Playbook KV caching**: Cache the default playbook in KV for true zero-DB init
- **Double-embed optimization**: Share the query embedding between node search and context search in unified search
