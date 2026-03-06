# Link Scoring & Memory Consolidation Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add scored links to mcp-brain so connections have strength, consolidation weakens absorbed links, and a daily cron prunes weak links — simulating how real memory works.

**Architecture:** Add `score` column to `mb_node_links`, new `mb_settings` table with KV cache, modify `createNode`/`searchNodes`/`consolidateNode`/`linkManager`, add `explore_connections` tool and cron handler. Backfill existing links.

**Tech Stack:** Cloudflare Workers (TypeScript), Drizzle ORM, Supabase Postgres, Workers AI (`@cf/baai/bge-m3` for embeddings), KV for settings cache.

**Reference:** Design doc at `docs/plans/2026-03-06-link-scoring-design.md`. mcp-brain at `/Users/optimaliste/Documents/Code/CloudFlare/mcp-brain/`.

---

### Task 1: Schema Changes — Add `score` Column and `mb_settings` Table

**Files:**
- Modify: `/Users/optimaliste/Documents/Code/CloudFlare/mcp-brain/src/schema.ts`

**Step 1: Add `score` column to `nodeLinks` in schema.ts**

Add `real` import and the `score` column + index. The `nodeLinks` table definition (lines 36-50) becomes:

```typescript
import { pgTable, text, uuid, jsonb, index, timestamp, primaryKey, integer, real } from "drizzle-orm/pg-core";
```

Add to the `nodeLinks` columns (after `createdAt`):

```typescript
    score: real("score").notNull().default(0.5),
```

Add to the `nodeLinks` indexes (after the `b_idx`):

```typescript
    index("mb_node_links_score_idx").on(table.score),
```

**Step 2: Add `mb_settings` table to schema.ts**

Add at the end of schema.ts, before the closing:

```typescript
export const settings = pgTable("mb_settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").$type<unknown>().notNull(),
});
```

**Step 3: Run the schema migration via raw SQL**

Since `drizzle-kit push` doesn't work with Supabase pooler, run raw SQL:

```bash
cd /Users/optimaliste/Documents/Code/CloudFlare/mcp-brain && npx tsx -e "
import postgres from 'postgres';
const sql = postgres(process.env.SUPABASE_DB_URL || '$(grep SUPABASE_DB_URL .dev.vars | cut -d= -f2-)', { prepare: false });
await sql\`ALTER TABLE mb_node_links ADD COLUMN IF NOT EXISTS score real NOT NULL DEFAULT 0.5\`;
await sql\`CREATE INDEX IF NOT EXISTS mb_node_links_score_idx ON mb_node_links (score)\`;
await sql\`CREATE TABLE IF NOT EXISTS mb_settings (key text PRIMARY KEY, value jsonb NOT NULL)\`;
await sql\`INSERT INTO mb_settings (key, value) VALUES ('auto_consolidate_types', '\"[\\\"person\\\", \\\"book\\\", \\\"bookmark\\\", \\\"video\\\", \\\"substack-post\\\"]\"'::jsonb) ON CONFLICT (key) DO NOTHING\`;
await sql\`INSERT INTO mb_settings (key, value) VALUES ('decay_factor', '0.7'::jsonb) ON CONFLICT (key) DO NOTHING\`;
await sql\`INSERT INTO mb_settings (key, value) VALUES ('prune_threshold', '0.2'::jsonb) ON CONFLICT (key) DO NOTHING\`;
await sql.end();
console.log('Migration done');
"
```

Note: the `SUPABASE_DB_URL` secret is in `.dev.vars` file. Read it from there.

**Step 4: Run typecheck**

```bash
cd /Users/optimaliste/Documents/Code/CloudFlare/mcp-brain && npm run typecheck
```

Expected: PASS

**Step 5: Commit**

```bash
git add src/schema.ts
git commit -m "feat: add score column to mb_node_links and mb_settings table"
```

---

### Task 2: Settings Helper with KV Cache

**Files:**
- Create: `/Users/optimaliste/Documents/Code/CloudFlare/mcp-brain/src/settings.ts`

**Step 1: Create the settings helper**

```typescript
import { eq } from "drizzle-orm";
import { settings } from "./schema.js";
import type { Database } from "./database.js";
import type { Env } from "./env.js";

const KV_PREFIX = "SETTINGS:";

export async function getSetting<T>(key: string, db: Database, env: Env): Promise<T | null> {
  // Try KV cache first
  const cached = await env.OAUTH_KV.get(KV_PREFIX + key);
  if (cached !== null) {
    return JSON.parse(cached) as T;
  }

  // Fallback to DB
  const [row] = await db.select({ value: settings.value }).from(settings).where(eq(settings.key, key));
  if (!row) return null;

  // Cache in KV (no TTL — invalidate on write)
  await env.OAUTH_KV.put(KV_PREFIX + key, JSON.stringify(row.value));
  return row.value as T;
}

export async function setSetting(key: string, value: unknown, db: Database, env: Env): Promise<void> {
  await db.insert(settings).values({ key, value }).onConflictDoUpdate({
    target: settings.key,
    set: { value },
  });
  // Invalidate KV cache
  await env.OAUTH_KV.delete(KV_PREFIX + key);
}
```

**Step 2: Run typecheck**

```bash
cd /Users/optimaliste/Documents/Code/CloudFlare/mcp-brain && npm run typecheck
```

Expected: PASS

**Step 3: Commit**

```bash
git add src/settings.ts
git commit -m "feat: add settings helper with KV cache"
```

---

### Task 3: Store Score on Link Creation

**Files:**
- Modify: `/Users/optimaliste/Documents/Code/CloudFlare/mcp-brain/src/nodes.ts`

**Step 1: Modify `createNode` auto-linking to store score**

In `createNode` (line 73), the `db.insert(nodeLinks).values(...)` call currently has `metadata: {}`. Add `score: r.score`:

Replace lines 72-79:
```typescript
    for (const r of toLink) {
      await db.insert(nodeLinks).values({
        nodeAId: result.id,
        nodeBId: r.id,
        label: null,
        metadata: {},
        createdAt: new Date(),
      }).onConflictDoNothing();
```

With:
```typescript
    for (const r of toLink) {
      await db.insert(nodeLinks).values({
        nodeAId: result.id,
        nodeBId: r.id,
        label: null,
        metadata: {},
        score: r.score,
        createdAt: new Date(),
      }).onConflictDoNothing();
```

**Step 2: Modify `linkManager` to compute and store score**

In `linkManager` (lines 351-384), add embedding fetch + cosine similarity computation for manual links. The function currently takes `db: Database` — add `env: Env` parameter.

Replace the entire `linkManager` function:

```typescript
export async function linkManager(
  action: "link" | "unlink",
  nodeAId: string,
  nodeBId: string,
  label: string | null,
  metadata: Record<string, unknown>,
  db: Database,
  env: Env
): Promise<{ ok: true; action: string; node_a: string; node_b: string; score?: number }> {
  const [nodeA] = await db.select({ id: nodes.id, embedding: nodes.embedding }).from(nodes).where(eq(nodes.id, nodeAId));
  const [nodeB] = await db.select({ id: nodes.id, embedding: nodes.embedding }).from(nodes).where(eq(nodes.id, nodeBId));
  if (!nodeA) throw new Error(`Node ${nodeAId} not found`);
  if (!nodeB) throw new Error(`Node ${nodeBId} not found`);

  if (action === "link") {
    // Compute cosine similarity if both have embeddings
    let score = 0.5;
    if (nodeA.embedding && nodeB.embedding) {
      const [row] = await db.select({
        score: sql<number>`1 - (${cosineDistance(nodes.embedding, nodeB.embedding)})`,
      }).from(nodes).where(eq(nodes.id, nodeAId));
      if (row) score = row.score;
    }

    await db.insert(nodeLinks).values({
      nodeAId,
      nodeBId,
      label,
      metadata,
      score,
      createdAt: new Date(),
    }).onConflictDoNothing();

    return { ok: true, action, node_a: nodeAId, node_b: nodeBId, score };
  } else {
    await db.delete(nodeLinks).where(and(
      eq(nodeLinks.nodeAId, nodeAId),
      eq(nodeLinks.nodeBId, nodeBId),
    ));
    await db.delete(nodeLinks).where(and(
      eq(nodeLinks.nodeAId, nodeBId),
      eq(nodeLinks.nodeBId, nodeAId),
    ));
    return { ok: true, action, node_a: nodeAId, node_b: nodeBId };
  }
}
```

**Step 3: Update `linkManager` call in mcp.ts**

In `/Users/optimaliste/Documents/Code/CloudFlare/mcp-brain/src/mcp.ts`, the `link_manager` tool calls `linkManager(action, node_a_id, node_b_id, label ?? null, metadata as Record<string, unknown>, db)`. Add `env` as the last argument:

```typescript
      const result = await linkManager(action, node_a_id, node_b_id, label ?? null, metadata as Record<string, unknown>, db, env);
```

**Step 4: Run typecheck**

```bash
cd /Users/optimaliste/Documents/Code/CloudFlare/mcp-brain && npm run typecheck
```

Expected: PASS

**Step 5: Commit**

```bash
git add src/nodes.ts src/mcp.ts
git commit -m "feat: store cosine similarity score on link creation"
```

---

### Task 4: Search Changes — `include_links` Param and Score-Based Limiting

**Files:**
- Modify: `/Users/optimaliste/Documents/Code/CloudFlare/mcp-brain/src/nodes.ts`
- Modify: `/Users/optimaliste/Documents/Code/CloudFlare/mcp-brain/src/mcp.ts`

**Step 1: Add `includeLinks` param to `searchNodes` function**

Change the function signature (line 95-101) — add `includeLinks: boolean` parameter after `limit`:

```typescript
export async function searchNodes(
  query: string,
  type: string | null,
  tagFilter: string[] | null,
  limit: number,
  includeLinks: boolean,
  db: Database,
  env: Env
): Promise<{
```

**Step 2: Update links type to include score**

Change the links type in the return (line 112):

```typescript
    links: { id: string; type: string; label: string | null; summary: string; score: number }[];
```

**Step 3: Gate the link-fetching logic**

Replace the link-fetching block (lines 169-210) with:

```typescript
    const links: { id: string; type: string; label: string | null; summary: string; score: number }[] = [];

    if (includeLinks) {
      const linkedA = await db
        .select({ id: nodeLinks.nodeBId, label: nodeLinks.label, score: nodeLinks.score })
        .from(nodeLinks)
        .where(eq(nodeLinks.nodeAId, r.id));

      const linkedB = await db
        .select({ id: nodeLinks.nodeAId, label: nodeLinks.label, score: nodeLinks.score })
        .from(nodeLinks)
        .where(eq(nodeLinks.nodeBId, r.id));

      const allLinks = [...linkedA, ...linkedB];

      if (allLinks.length > 0) {
        // Sort by score descending
        allLinks.sort((a, b) => b.score - a.score);

        // Cap at 10; if more than 10, also apply 0.4 threshold
        let filtered = allLinks;
        if (allLinks.length > 10) {
          filtered = allLinks.filter(l => l.score >= 0.4).slice(0, 10);
        } else {
          filtered = allLinks.slice(0, 10);
        }

        const linkedNodes = await db
          .select({ id: nodes.id, type: nodes.type, metadata: nodes.metadata })
          .from(nodes)
          .where(inArray(nodes.id, filtered.map(l => l.id)));

        const linkedTypes = [...new Set(linkedNodes.map(n => n.type))];
        const typeRowsForLinks = await db
          .select({ name: nodeTypes.name, schema: nodeTypes.schema })
          .from(nodeTypes)
          .where(inArray(nodeTypes.name, linkedTypes));
        const typeSchemas = Object.fromEntries(typeRowsForLinks.map(t => [t.name, t.schema as Record<string, unknown>]));

        for (const ln of linkedNodes) {
          const linkInfo = filtered.find(l => l.id === ln.id);
          const schema = typeSchemas[ln.type] ?? {};
          const primary = getPrimaryField(schema);
          const meta = ln.metadata as Record<string, unknown>;
          const primaryVal = primary ? String(meta[primary] ?? "") : JSON.stringify(meta);
          const summary = primaryVal.length > 100 ? primaryVal.slice(0, 100) + "..." : primaryVal;
          links.push({
            id: ln.id,
            type: ln.type,
            label: linkInfo?.label ?? null,
            summary,
            score: linkInfo?.score ?? 0,
          });
        }

        // Re-sort links by score (DB fetch may reorder)
        links.sort((a, b) => b.score - a.score);
      }
    }
```

**Step 4: Update the MCP tool registration in mcp.ts**

Update the `search_nodes` tool (lines 80-93) to add `include_links` param and update description:

```typescript
  server.tool(
    "search_nodes",
    "Search the user's personal knowledge graph. Use whenever the user asks about their own ideas, projects, people they know, tasks, saved links, books, or anything they may have previously recorded. Semantic search — works with natural language in French and English. Set include_links to true when you need to see how results connect to other nodes.",
    {
      query: z.string().describe("Search query (works in French and English)"),
      type: z.string().optional().describe("Filter by node type"),
      tags: z.array(z.string()).optional().describe("Filter by tags (returns nodes that have at least one of these tags)"),
      limit: z.coerce.number().min(1).max(50).default(10).describe("Max results"),
      include_links: z.boolean().default(false).describe("Include linked nodes in results (default: false for faster, lighter responses)"),
    },
    async ({ query, type, tags, limit, include_links }) => {
      const result = await searchNodes(query, type ?? null, tags ?? null, limit, include_links, db, env);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );
```

**Step 5: Run typecheck**

```bash
cd /Users/optimaliste/Documents/Code/CloudFlare/mcp-brain && npm run typecheck
```

Expected: PASS

**Step 6: Commit**

```bash
git add src/nodes.ts src/mcp.ts
git commit -m "feat: add include_links param to search, score-based link limiting"
```

---

### Task 5: `explore_connections` MCP Tool

**Files:**
- Modify: `/Users/optimaliste/Documents/Code/CloudFlare/mcp-brain/src/nodes.ts`
- Modify: `/Users/optimaliste/Documents/Code/CloudFlare/mcp-brain/src/mcp.ts`

**Step 1: Add `exploreConnections` function to nodes.ts**

Add at end of `nodes.ts`, before `consolidateNode`:

```typescript
export async function exploreConnections(
  nodeId: string,
  sort: "strongest" | "weakest",
  minScore: number | null,
  maxScore: number | null,
  limit: number,
  db: Database
): Promise<{
  node_id: string;
  connections: { id: string; type: string; label: string | null; summary: string; score: number }[];
}> {
  const [target] = await db.select({ id: nodes.id }).from(nodes).where(eq(nodes.id, nodeId));
  if (!target) throw new Error("Node not found");

  const linkedA = await db
    .select({ id: nodeLinks.nodeBId, label: nodeLinks.label, score: nodeLinks.score })
    .from(nodeLinks)
    .where(eq(nodeLinks.nodeAId, nodeId));
  const linkedB = await db
    .select({ id: nodeLinks.nodeAId, label: nodeLinks.label, score: nodeLinks.score })
    .from(nodeLinks)
    .where(eq(nodeLinks.nodeBId, nodeId));

  let allLinks = [...linkedA, ...linkedB];

  // Apply score filters
  if (minScore !== null) allLinks = allLinks.filter(l => l.score >= minScore);
  if (maxScore !== null) allLinks = allLinks.filter(l => l.score <= maxScore);

  // Sort
  if (sort === "strongest") {
    allLinks.sort((a, b) => b.score - a.score);
  } else {
    allLinks.sort((a, b) => a.score - b.score);
  }

  allLinks = allLinks.slice(0, limit);

  if (allLinks.length === 0) {
    return { node_id: nodeId, connections: [] };
  }

  const linkedNodes = await db
    .select({ id: nodes.id, type: nodes.type, metadata: nodes.metadata })
    .from(nodes)
    .where(inArray(nodes.id, allLinks.map(l => l.id)));

  const linkedTypes = [...new Set(linkedNodes.map(n => n.type))];
  const typeRows = await db
    .select({ name: nodeTypes.name, schema: nodeTypes.schema })
    .from(nodeTypes)
    .where(inArray(nodeTypes.name, linkedTypes));
  const typeSchemas = Object.fromEntries(typeRows.map(t => [t.name, t.schema as Record<string, unknown>]));

  const connections = allLinks.map(link => {
    const ln = linkedNodes.find(n => n.id === link.id);
    if (!ln) return null;
    const schema = typeSchemas[ln.type] ?? {};
    const primary = getPrimaryField(schema);
    const meta = ln.metadata as Record<string, unknown>;
    const primaryVal = primary ? String(meta[primary] ?? "") : JSON.stringify(meta);
    const summary = primaryVal.length > 100 ? primaryVal.slice(0, 100) + "..." : primaryVal;
    return {
      id: ln.id,
      type: ln.type,
      label: link.label,
      summary,
      score: link.score,
    };
  }).filter((c): c is NonNullable<typeof c> => c !== null);

  return { node_id: nodeId, connections };
}
```

**Step 2: Register MCP tool in mcp.ts**

Add to the import from `./nodes.js`:

```typescript
import { createNode, searchNodes, updateNode, deleteNode, getStats, linkManager, weeklyReview, forgottenNodes, consolidateNode, exploreConnections } from "./nodes.js";
```

Add tool registration before `return server;`:

```typescript
  server.tool(
    "explore_connections",
    "Explore a node's connections in detail. Use when the user wants to see how something relates to other ideas, find weak or creative associations, or understand the full context around a node. Sort by 'weakest' to find surprising or forgotten connections.",
    {
      node_id: z.string().describe("The node ID to explore connections for"),
      sort: z.enum(["strongest", "weakest"]).default("strongest").describe("Sort order for connections"),
      min_score: z.coerce.number().min(0).max(1).optional().describe("Minimum link score filter"),
      max_score: z.coerce.number().min(0).max(1).optional().describe("Maximum link score filter"),
      limit: z.coerce.number().min(1).max(50).default(20).describe("Max connections to return"),
    },
    async ({ node_id, sort, min_score, max_score, limit }) => {
      const result = await exploreConnections(node_id, sort, min_score ?? null, max_score ?? null, limit, db);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );
```

**Step 3: Run typecheck**

```bash
cd /Users/optimaliste/Documents/Code/CloudFlare/mcp-brain && npm run typecheck
```

Expected: PASS

**Step 4: Commit**

```bash
git add src/nodes.ts src/mcp.ts
git commit -m "feat: add explore_connections MCP tool"
```

---

### Task 6: Consolidation Decay + Auto-Consolidation

**Files:**
- Modify: `/Users/optimaliste/Documents/Code/CloudFlare/mcp-brain/src/nodes.ts`

**Step 1: Add decay to `consolidateNode`**

After the metadata merge and re-embed section (after line 681 `await db.update(nodes)...`), add link decay. Import `getSetting` at the top of nodes.ts:

```typescript
import { getSetting } from "./settings.js";
```

After the `if (fieldsAdded.length > 0 || fieldsUpdated.length > 0)` block, add:

```typescript
  // Decay all links that were read during consolidation
  const decayFactor = (await getSetting<number>("decay_factor", db, env)) ?? 0.7;
  if (linkedIds.length > 0) {
    await db.update(nodeLinks)
      .set({ score: sql`${nodeLinks.score} * ${decayFactor}` })
      .where(or(
        and(eq(nodeLinks.nodeAId, nodeId), inArray(nodeLinks.nodeBId, linkedIds)),
        and(eq(nodeLinks.nodeBId, nodeId), inArray(nodeLinks.nodeAId, linkedIds)),
      ));
  }
```

**Step 2: Add auto-consolidation to `createNode`**

After the auto-linking loop (after line 82 `}`), add:

```typescript
    // Auto-consolidate linked entity-type nodes
    if (autoLinks.length > 0) {
      const consolidateTypes = (await getSetting<string[]>("auto_consolidate_types", db, env)) ?? [];
      if (consolidateTypes.length > 0) {
        const linkedNodeRows = await db
          .select({ id: nodes.id, type: nodes.type })
          .from(nodes)
          .where(inArray(nodes.id, autoLinks));
        for (const ln of linkedNodeRows) {
          if (consolidateTypes.includes(ln.type)) {
            await consolidateNode(ln.id, db, env);
          }
        }
      }
    }
```

Note: `consolidateNode` is defined later in the same file, so this is fine — no circular dependency since it's a runtime call, not an import.

**Step 3: Run typecheck**

```bash
cd /Users/optimaliste/Documents/Code/CloudFlare/mcp-brain && npm run typecheck
```

Expected: PASS

**Step 4: Commit**

```bash
git add src/nodes.ts
git commit -m "feat: consolidation decay and auto-consolidation on link"
```

---

### Task 7: Daily Cron Pruning

**Files:**
- Modify: `/Users/optimaliste/Documents/Code/CloudFlare/mcp-brain/src/index.ts`
- Modify: `/Users/optimaliste/Documents/Code/CloudFlare/mcp-brain/wrangler.jsonc`

**Step 1: Add `[triggers]` to wrangler.jsonc**

Add at the end of the JSON object (before the closing `}`):

```jsonc
  "triggers": {
    "crons": ["0 3 * * *"]
  }
```

**Step 2: Add scheduled handler to index.ts**

The current `index.ts` exports an `OAuthProvider` as the default export. Cloudflare Workers supports a `scheduled` export alongside the default fetch handler. However, since the default export is an `OAuthProvider` object (not a plain `{ fetch, scheduled }` object), we need to add the scheduled handler differently.

Create a wrapper. Replace the entire `index.ts` with:

```typescript
import { OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { createMcpHandler } from "agents/mcp";
import type { Env } from "./env.js";
import { authenticate, jsonError, verifyApiKey, renderAuthorizePage } from "./auth.js";
import { createMcpBrainServer } from "./mcp.js";
import { createDb } from "./database.js";
import { getSetting } from "./settings.js";
import { nodeLinks } from "./schema.js";
import { sql } from "drizzle-orm";

export type { Env };

const oauthProvider = new OAuthProvider({
  apiRoute: "/mcp/oauth",
  apiHandler: {
    async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
      const server = createMcpBrainServer(env);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const handler = createMcpHandler(server as any, { route: "/mcp/oauth" });
      return handler(request, env, ctx);
    },
  },
  defaultHandler: {
    async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
      const url = new URL(request.url);

      // MCP endpoint (Bearer auth) — bypasses OAuth for CLI/SSE clients
      if (url.pathname === "/mcp" || url.pathname.startsWith("/mcp/message")) {
        const authErr = authenticate(request, env);
        if (authErr) return authErr;
        const server = createMcpBrainServer(env);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const handler = createMcpHandler(server as any);
        return handler(request, env, ctx);
      }

      if (url.pathname === "/authorize" && request.method === "GET") {
        return renderAuthorizePage(request.url);
      }

      if (url.pathname === "/authorize" && request.method === "POST") {
        const formData = await request.formData();
        const apiKey = formData.get("api_key") as string;
        const oauthReqUrl = formData.get("oauthReqUrl") as string;

        if (!verifyApiKey(apiKey, env)) {
          return new Response(
            renderAuthorizePage(oauthReqUrl).body,
            { status: 401, headers: { "Content-Type": "text/html" } }
          );
        }

        const oauthReq = new Request(oauthReqUrl);
        const oauthReqInfo = await env.OAUTH_PROVIDER.parseAuthRequest(oauthReq);
        if (!oauthReqInfo.clientId) {
          return jsonError("Invalid OAuth request", 400);
        }

        const { redirectTo } = await env.OAUTH_PROVIDER.completeAuthorization({
          request: oauthReqInfo,
          userId: "owner",
          metadata: { label: "MCP Brain owner" },
          scope: oauthReqInfo.scope,
          props: { role: "owner" },
        });

        return Response.redirect(redirectTo, 302);
      }

      return jsonError("Not found", 404);
    },
  },
  authorizeEndpoint: "/authorize",
  tokenEndpoint: "/token",
  clientRegistrationEndpoint: "/register",
});

export default {
  fetch: oauthProvider.fetch.bind(oauthProvider),

  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
    const db = createDb(env.SUPABASE_DB_URL);
    const threshold = (await getSetting<number>("prune_threshold", db, env)) ?? 0.2;
    const result = await db.delete(nodeLinks).where(sql`${nodeLinks.score} < ${threshold}`);
    console.log(`Cron: pruned links below ${threshold} score`);
  },
};
```

Important: the `OAuthProvider` instance is no longer the default export. Instead, we export a plain object with `fetch` (delegating to the provider) and `scheduled`. Check that the OAuthProvider's `fetch` method can be called this way — it's a standard Workers handler, so `oauthProvider.fetch.bind(oauthProvider)` should work. If not, the implementer should wrap it: `fetch(req, env, ctx) { return oauthProvider.fetch(req, env, ctx); }`.

**Step 3: Run typecheck**

```bash
cd /Users/optimaliste/Documents/Code/CloudFlare/mcp-brain && npm run typecheck
```

Expected: PASS

**Step 4: Commit**

```bash
git add src/index.ts wrangler.jsonc
git commit -m "feat: add daily cron to prune weak links"
```

---

### Task 8: Backfill Existing Links with Scores

**Files:**
- Create: `/Users/optimaliste/Documents/Code/CloudFlare/mcp-brain/scripts/backfill-link-scores.ts`

**Step 1: Create the backfill script**

```typescript
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq, sql } from "drizzle-orm";
import { cosineDistance } from "drizzle-orm";
import * as schema from "../src/schema.js";

const DB_URL = process.env.SUPABASE_DB_URL;
if (!DB_URL) throw new Error("Set SUPABASE_DB_URL env var");

const client = postgres(DB_URL, { prepare: false });
const db = drizzle(client, { schema });

const links = await db.select({
  nodeAId: schema.nodeLinks.nodeAId,
  nodeBId: schema.nodeLinks.nodeBId,
}).from(schema.nodeLinks);

console.log(`Found ${links.length} links to backfill`);

let updated = 0;
for (const link of links) {
  // Fetch node A's embedding
  const [nodeA] = await db.select({ embedding: schema.nodes.embedding }).from(schema.nodes).where(eq(schema.nodes.id, link.nodeAId));
  const [nodeB] = await db.select({ embedding: schema.nodes.embedding }).from(schema.nodes).where(eq(schema.nodes.id, link.nodeBId));

  if (!nodeA?.embedding || !nodeB?.embedding) {
    console.log(`Skipping ${link.nodeAId} <-> ${link.nodeBId}: missing embedding`);
    continue;
  }

  // Compute cosine similarity using pgvector
  const [result] = await db.select({
    score: sql<number>`1 - (${cosineDistance(schema.nodes.embedding, nodeB.embedding)})`,
  }).from(schema.nodes).where(eq(schema.nodes.id, link.nodeAId));

  if (result) {
    await db.update(schema.nodeLinks)
      .set({ score: result.score })
      .where(sql`${schema.nodeLinks.nodeAId} = ${link.nodeAId} AND ${schema.nodeLinks.nodeBId} = ${link.nodeBId}`);
    updated++;
    if (updated % 50 === 0) console.log(`Updated ${updated}/${links.length}`);
  }
}

console.log(`Done. Updated ${updated} links.`);
await client.end();
```

**Step 2: Run the backfill**

```bash
cd /Users/optimaliste/Documents/Code/CloudFlare/mcp-brain && source .dev.vars && npx tsx scripts/backfill-link-scores.ts
```

Expected: `Done. Updated ~617 links.`

**Step 3: Delete the script (one-time use)**

```bash
rm scripts/backfill-link-scores.ts
```

**Step 4: Commit (nothing to commit — script deleted)**

No commit needed.

---

### Task 9: Deploy and Test

**Step 1: Deploy**

```bash
cd /Users/optimaliste/Documents/Code/CloudFlare/mcp-brain && npm run deploy
```

**Step 2: Test search without links (default)**

```bash
curl -s -X POST https://mcp-brain.dabielf.workers.dev/mcp \
  -H "Authorization: Bearer OFNW867KmpeQflmx9Nd8b0/RobnoZ8jd9z0YwPHu8jE=" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"search_nodes","arguments":{"query":"Olivia","limit":5}}}'
```

Expected: results with `links: []` for each result.

**Step 3: Test search with links**

```bash
curl -s -X POST https://mcp-brain.dabielf.workers.dev/mcp \
  -H "Authorization: Bearer OFNW867KmpeQflmx9Nd8b0/RobnoZ8jd9z0YwPHu8jE=" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"search_nodes","arguments":{"query":"Olivia","limit":5,"include_links":true}}}'
```

Expected: results with links including `score` field, sorted by score, max 10 per result.

**Step 4: Test explore_connections**

```bash
curl -s -X POST https://mcp-brain.dabielf.workers.dev/mcp \
  -H "Authorization: Bearer OFNW867KmpeQflmx9Nd8b0/RobnoZ8jd9z0YwPHu8jE=" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"explore_connections","arguments":{"node_id":"8a32465e-246d-4f3b-b823-8bb2e12ecd8b","sort":"weakest","limit":5}}}'
```

Expected: Olivia's 5 weakest connections with scores.

**Step 5: Test consolidation + decay**

Call `consolidate_node` on a person node, then check that the links' scores decreased via `explore_connections`.

**Step 6: Verify auto-consolidation**

Create a new thought mentioning a person. Check that the person node's metadata is automatically enriched and link scores are decayed.
