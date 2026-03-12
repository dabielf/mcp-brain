# GUI for mcp-brain — Implementation Plan

> **For agentic workers:** REQUIRED: Use superpowers:subagent-driven-development (if subagents available) or superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a React-based visual management interface for mcp-brain, integrated into the existing Cloudflare Worker.

**Architecture:** REST API routes added to the existing Worker alongside MCP. React SPA (Vite + shadcn/ui) served as static assets via Workers Static Assets. JWT cookie-based auth using the existing API key.

**Tech Stack:** React 19, Vite, TailwindCSS v4, shadcn/ui, React Router v7, React Flow, d3-force, jose (JWT)

**Spec:** `docs/superpowers/specs/2026-03-12-gui-design.md`

**Parallelization:** Task 1 (auth scaffold only) → Task 2 (all REST routes + new backend functions) → Task 3 (frontend setup). Tasks 4-11 can run in parallel once Task 3 is complete, EXCEPT Task 10 (Graph) depends on Task 4 (Explorer) for shared NodeDetail component. Task 12 runs last.

---

## Chunk 1: Backend

### Task 1: JWT Auth + Worker Routing Scaffold

**Files:**
- Create: `src/api.ts`
- Modify: `src/index.ts`
- Modify: `src/env.ts`

**Context:** The Worker uses `OAuthProvider` from `@cloudflare/workers-oauth-provider` which wraps all routing. The `defaultHandler` in `index.ts` currently handles `/authorize` (OAuth form) and passes MCP requests. We add `/api/*` routing inside `defaultHandler`, plus JWT session management. This task only creates the auth routes and routing scaffold — business routes are added in Task 2 to avoid referencing functions that don't exist yet.

**IMPORTANT:** This codebase uses `.js` extensions in TypeScript imports (ESM resolution for Cloudflare Workers). All imports in `src/` must use `.js` suffixes (e.g., `from "./auth.js"`).

- [ ] **Step 1: Add ASSETS binding to env.ts**

In `src/env.ts`, add the `ASSETS` binding to the `Env` interface:

```typescript
ASSETS: Fetcher;  // Workers Static Assets binding
```

- [ ] **Step 2: Create api.ts with auth routes and routing scaffold**

Create `src/api.ts`. Use a simple URL-pattern router (no framework — keep it lightweight). Only auth routes for now — business routes added in Task 2:

```typescript
import { verifyApiKey } from "./auth.js";
import type { Env } from "./env.js";
import type { Database } from "./database.js";

export type ApiContext = { db: Database; env: Env };

export async function handleApiRequest(
  request: Request,
  ctx: ApiContext
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;

  // Auth routes (no cookie required)
  if (path === "/api/auth/login" && request.method === "POST") {
    return handleLogin(request, ctx);
  }
  if (path === "/api/auth/logout" && request.method === "POST") {
    return handleLogout();
  }

  // All other /api/* routes require valid session
  const userId = await verifySession(request, ctx.env);
  if (!userId) {
    return json({ error: "Unauthorized" }, 401);
  }

  // Business routes — added in Task 2
  return null; // no match
}

async function handleLogin(request: Request, ctx: ApiContext): Promise<Response> {
  const body = await request.json() as { api_key?: string };
  if (!body.api_key || !verifyApiKey(body.api_key, ctx.env)) {
    return json({ error: "Invalid API key" }, 401);
  }
  const token = await createJWT(ctx.env);
  return json({ ok: true }, 200, {
    "Set-Cookie": `session=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=86400`,
  });
}

async function handleLogout(): Promise<Response> {
  return json({ ok: true }, 200, {
    "Set-Cookie": "session=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0",
  });
}

// JWT using Web Crypto API (no library needed for HMAC-SHA256)
async function createJWT(env: Env): Promise<string> {
  const header = btoa(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = btoa(JSON.stringify({
    sub: "owner",
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 86400, // 24h
  }));
  const data = `${header}.${payload}`;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(env.BRAIN_API_KEY),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  const signature = btoa(String.fromCharCode(...new Uint8Array(sig)))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return `${data}.${signature}`;
}

async function verifySession(request: Request, env: Env): Promise<string | null> {
  const cookie = request.headers.get("Cookie") || "";
  const match = cookie.match(/session=([^;]+)/);
  if (!match) return null;

  const token = match[1];
  const parts = token.split(".");
  if (parts.length !== 3) return null;

  const [header, payload, signature] = parts;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(env.BRAIN_API_KEY),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"]
  );

  // Reconstruct signature to verify
  const data = `${header}.${payload}`;
  const sigBytes = Uint8Array.from(
    atob(signature.replace(/-/g, "+").replace(/_/g, "/")),
    c => c.charCodeAt(0)
  );
  const valid = await crypto.subtle.verify("HMAC", key, sigBytes, new TextEncoder().encode(data));
  if (!valid) return null;

  // Check expiry
  try {
    const claims = JSON.parse(atob(payload));
    if (claims.exp < Math.floor(Date.now() / 1000)) return null;
    return claims.sub;
  } catch {
    return null;
  }
}

function json(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...extraHeaders },
  });
}
```

- [ ] **Step 3: Wire api.ts into index.ts defaultHandler**

In `src/index.ts`, inside the `defaultHandler.fetch()` method, add API routing before the MCP handler. Also add static asset fallback at the end:

```typescript
import { handleApiRequest } from "./api.js";

// Inside defaultHandler.fetch(), after DB init and core types seed:

// Handle API requests (before MCP handler)
if (url.pathname.startsWith("/api/")) {
  const apiResponse = await handleApiRequest(request, { db, env });
  if (apiResponse) return apiResponse;
  return new Response("Not Found", { status: 404 });
}

// ... existing MCP handling ...

// At the very end of defaultHandler.fetch(), for unmatched non-API routes:
// Serve static assets (SPA fallback)
const assetResponse = await env.ASSETS.fetch(request);
if (assetResponse.status !== 404) return assetResponse;
// SPA fallback: serve index.html for client-side routes
return env.ASSETS.fetch(new Request(new URL("/index.html", request.url), request));
```

- [ ] **Step 4: Run typecheck**

```bash
pnpm run typecheck
```

Fix any type errors.

- [ ] **Step 5: Commit**

```bash
git add src/api.ts src/index.ts src/env.ts
git commit -m "feat(gui): add JWT cookie auth and Worker routing scaffold"
```

---

### Task 2: New Backend Functions + All REST Routes

**Files:**
- Modify: `src/nodes.ts` (add `getNodeById`, `getGraphData`)
- Modify: `src/consolidation.ts` (add pipeline logging + `getPipelineHistory`)
- Modify: `src/api.ts` (add ALL business route handlers)

**Context:** This task adds new backend functions AND wires all REST API routes into `api.ts`. Kept together so all imports and references resolve — Task 1 only has the auth scaffold.

**IMPORTANT:** Use `.js` extensions in all imports.

- [ ] **Step 1: Add getNodeById to nodes.ts**

```typescript
export async function getNodeById(
  id: string,
  db: Database
): Promise<{
  id: string;
  type: string;
  metadata: Record<string, unknown>;
  tags: string[];
  created_at: string;
  access_count: number;
  last_accessed: string | null;
  importance: number | null;
  links: { node_id: string; label: string | null; metadata: Record<string, unknown> }[];
} | null> {
  const rows = await db
    .select()
    .from(nodes)
    .where(eq(nodes.id, id))
    .limit(1);

  if (rows.length === 0) return null;
  const row = rows[0];

  // Fetch tags
  const tagRows = await db
    .select({ tagName: nodeTags.tagName })
    .from(nodeTags)
    .where(eq(nodeTags.nodeId, id));

  // Fetch manual links
  const linkRows = await db
    .select()
    .from(nodeLinks)
    .where(or(eq(nodeLinks.nodeAId, id), eq(nodeLinks.nodeBId, id)));

  // Update access tracking
  await db
    .update(nodes)
    .set({ accessCount: sql`${nodes.accessCount} + 1`, lastAccessed: new Date() })
    .where(eq(nodes.id, id));

  return {
    id: row.id,
    type: row.type,
    metadata: row.metadata as Record<string, unknown>,
    tags: tagRows.map(t => t.tagName),
    created_at: row.createdAt.toISOString(),
    access_count: row.accessCount,
    last_accessed: row.lastAccessed?.toISOString() || null,
    importance: row.importance,
    links: linkRows.map(l => ({
      node_id: l.nodeAId === id ? l.nodeBId : l.nodeAId,
      label: l.label,
      metadata: l.metadata as Record<string, unknown>,
    })),
  };
}
```

- [ ] **Step 2: Add getGraphData to nodes.ts**

Server-side multi-level graph expansion. Caps total nodes to prevent explosion.

```typescript
export async function getGraphData(
  nodeId: string,
  depth: number,
  limit: number,
  db: Database
): Promise<{
  nodes: { id: string; type: string; label: string; importance: number | null }[];
  edges: { source: string; target: string; score: number }[];
}> {
  const maxDepth = Math.min(depth, 3);
  const maxNodes = Math.min(limit, 100);

  const seen = new Set<string>();
  const graphNodes: Map<string, { id: string; type: string; label: string; importance: number | null }> = new Map();
  const graphEdges: { source: string; target: string; score: number }[] = [];
  const queue: { id: string; level: number }[] = [{ id: nodeId, level: 0 }];

  // Fetch the root node first
  const rootRows = await db.select().from(nodes).where(eq(nodes.id, nodeId)).limit(1);
  if (rootRows.length === 0) return { nodes: [], edges: [] };
  const root = rootRows[0];
  const rootMeta = root.metadata as Record<string, unknown>;
  graphNodes.set(nodeId, {
    id: nodeId,
    type: root.type,
    label: (rootMeta.name || rootMeta.content || rootMeta.title || root.type) as string,
    importance: root.importance,
  });
  seen.add(nodeId);

  while (queue.length > 0 && graphNodes.size < maxNodes) {
    const { id, level } = queue.shift()!;
    if (level >= maxDepth) continue;

    const connections = await exploreConnections(id, "strongest", null, null, 15, db);
    for (const conn of connections.connections) {
      if (graphNodes.size >= maxNodes) break;

      graphEdges.push({ source: id, target: conn.id, score: conn.score });

      if (!seen.has(conn.id)) {
        seen.add(conn.id);
        graphNodes.set(conn.id, {
          id: conn.id,
          type: conn.type,
          label: conn.summary,
          importance: null, // Could fetch but keeping it light
        });
        queue.push({ id: conn.id, level: level + 1 });
      }
    }
  }

  return {
    nodes: Array.from(graphNodes.values()),
    edges: graphEdges,
  };
}
```

- [ ] **Step 3: Add project stats endpoint to api.ts**

```typescript
async function handleProjectStats(ctx: ApiContext): Promise<Response> {
  // Get all project nodes
  const projectResults = await searchNodes(
    null, "project", null, 50, false, "newest", null, null, ctx.db, ctx.env
  );

  const stats = await Promise.all(
    projectResults.results.map(async (project) => {
      const projectName = (project.metadata as any).name;
      // Count nodes with this project tag
      const tagged = await searchNodes(
        null, null, [projectName], 1, false, "newest", null, null, ctx.db, ctx.env
      );
      // Count pending actions with this tag
      const actions = await searchNodes(
        null, "action", [projectName], 50, false, "newest", null, null, ctx.db, ctx.env
      );
      const pendingActions = actions.results.filter(
        a => !(a.metadata as any).resolved
      ).length;

      return {
        id: project.id,
        name: projectName,
        status: (project.metadata as any).status,
        importance: project.importance,
        node_count: tagged.results.length,
        pending_actions: pendingActions,
      };
    })
  );

  return json({ projects: stats });
}
```

- [ ] **Step 4: Add consolidation run logging to consolidation.ts**

At the end of `runConsolidationPipeline()`, after computing the result, store it in KV:

```typescript
// At the end of runConsolidationPipeline, before returning result:
const runKey = `PIPELINE:${new Date().toISOString()}`;
await env.BRAIN_KV.put(runKey, JSON.stringify(result), { expirationTtl: 604800 }); // 7 days
```

Add a helper to retrieve pipeline history:

```typescript
export async function getPipelineHistory(env: Env): Promise<unknown[]> {
  const list = await env.BRAIN_KV.list({ prefix: "PIPELINE:" });
  const runs = await Promise.all(
    list.keys.slice(0, 50).map(async (key) => {
      const val = await env.BRAIN_KV.get(key.name);
      return val ? { timestamp: key.name.replace("PIPELINE:", ""), ...JSON.parse(val) } : null;
    })
  );
  return runs.filter(Boolean).reverse(); // newest first
}
```

- [ ] **Step 5: Add ALL business routes to api.ts**

Add imports and route handlers to `src/api.ts`. Replace the `// Business routes — added in Task 2` comment with the full routing:

```typescript
import { searchNodes, createNode, updateNode, deleteNode, batchUpdate, exploreConnections, forgottenNodes, getStats, listTags, getNodeById, getGraphData } from "./nodes.js";
import { listTypes } from "./types.js";
import { getSetting, setSetting } from "./settings.js";
import { runConsolidationPipeline, getPipelineHistory } from "./consolidation.js";

// Inside handleApiRequest, after auth check — replace the "Business routes" comment:

// Nodes
if (path === "/api/nodes" && request.method === "GET") {
  return handleSearchNodes(url, ctx);
}
if (path.match(/^\/api\/nodes\/[\w-]+$/) && request.method === "GET") {
  const id = path.split("/").pop()!;
  return handleGetNode(id, ctx);
}
if (path === "/api/nodes" && request.method === "POST") {
  return handleCreateNode(request, ctx);
}
if (path.match(/^\/api\/nodes\/[\w-]+$/) && request.method === "PATCH") {
  const id = path.split("/").pop()!;
  return handleUpdateNode(id, request, ctx);
}
if (path.match(/^\/api\/nodes\/[\w-]+$/) && request.method === "DELETE") {
  const id = path.split("/").pop()!;
  return handleDeleteNode(id, ctx);
}
if (path === "/api/nodes/batch" && request.method === "POST") {
  return handleBatchUpdate(request, ctx);
}

// Graph
if (path.match(/^\/api\/connections\/[\w-]+$/) && request.method === "GET") {
  const id = path.split("/").pop()!;
  return handleExploreConnections(id, url, ctx);
}
if (path.match(/^\/api\/graph\/[\w-]+$/) && request.method === "GET") {
  const id = path.split("/").pop()!;
  return handleGraphData(id, url, ctx);
}

// Types & Tags
if (path === "/api/types" && request.method === "GET") {
  const types = await listTypes(ctx.db);
  return json(types);
}
if (path === "/api/tags" && request.method === "GET") {
  const tags = await listTags(url.searchParams.get("type") ?? null, url.searchParams.get("kind") ?? null, ctx.db);
  return json(tags);
}

// Stats & Pipeline
if (path === "/api/stats" && request.method === "GET") {
  return json(await getStats(ctx.db));
}
if (path === "/api/forgotten" && request.method === "GET") {
  const result = await forgottenNodes(
    url.searchParams.get("type") ?? null,
    Math.min(parseInt(url.searchParams.get("limit") || "10"), 50),
    ctx.db
  );
  return json(result);
}
if (path === "/api/consolidation/trigger" && request.method === "POST") {
  return json(await runConsolidationPipeline(ctx.db, ctx.env));
}
if (path === "/api/pipeline/history" && request.method === "GET") {
  return json({ runs: await getPipelineHistory(ctx.env) });
}

// Settings
if (path === "/api/settings" && request.method === "GET") {
  const timezone = await getSetting<string>("user_timezone", ctx.db, ctx.env);
  const aiProvider = await getSetting<string>("ai_provider", ctx.db, ctx.env);
  return json({ timezone, ai_provider: aiProvider });
}
if (path === "/api/settings" && request.method === "PATCH") {
  const body = await request.json() as { key: string; value: unknown };
  const allowed = ["user_timezone", "ai_provider"];
  if (!allowed.includes(body.key)) return json({ error: "Invalid setting" }, 400);
  await setSetting(body.key, body.value, ctx.db, ctx.env);
  return json({ ok: true });
}

// Project stats
if (path === "/api/projects/stats" && request.method === "GET") {
  return handleProjectStats(ctx);
}
```

Then implement all handler functions:

```typescript
async function handleSearchNodes(url: URL, ctx: ApiContext): Promise<Response> {
  const p = url.searchParams;
  const result = await searchNodes(
    p.get("query"),
    p.get("type"),
    p.get("tags")?.split(",").filter(Boolean) || null,
    Math.min(parseInt(p.get("limit") || "20"), 50),
    p.get("include_links") === "true",
    (p.get("sort") as "relevance" | "newest" | "oldest") || "relevance",
    p.get("since"),
    p.get("min_importance") ? parseFloat(p.get("min_importance")!) : null,
    ctx.db,
    ctx.env
  );
  return json(result);
}

async function handleGetNode(id: string, ctx: ApiContext): Promise<Response> {
  const node = await getNodeById(id, ctx.db);
  if (!node) return json({ error: "Not found" }, 404);
  return json(node);
}

async function handleCreateNode(request: Request, ctx: ApiContext): Promise<Response> {
  const body = await request.json() as { type: string; metadata: Record<string, unknown>; tags?: string[] };
  const result = await createNode(body.type, body.metadata, body.tags || [], ctx.db, ctx.env);
  return json(result, 201);
}

async function handleUpdateNode(id: string, request: Request, ctx: ApiContext): Promise<Response> {
  const body = await request.json() as { metadata?: Record<string, unknown>; tags?: string[] };
  const result = await updateNode(id, body.metadata || null, body.tags || null, ctx.db, ctx.env);
  return json(result);
}

async function handleDeleteNode(id: string, ctx: ApiContext): Promise<Response> {
  const result = await deleteNode(id, ctx.db);
  return json(result);
}

async function handleBatchUpdate(request: Request, ctx: ApiContext): Promise<Response> {
  const body = await request.json() as { node_ids: string[]; add_tags?: string[]; remove_tags?: string[] };
  const result = await batchUpdate(body.node_ids, body.add_tags || [], body.remove_tags || [], ctx.db, ctx.env);
  return json(result);
}

async function handleExploreConnections(id: string, url: URL, ctx: ApiContext): Promise<Response> {
  const limit = Math.min(parseInt(url.searchParams.get("limit") || "20"), 50);
  const result = await exploreConnections(id, "strongest", null, null, limit, ctx.db);
  return json(result);
}

async function handleGraphData(id: string, url: URL, ctx: ApiContext): Promise<Response> {
  const depth = Math.min(parseInt(url.searchParams.get("depth") || "2"), 3);
  const limit = Math.min(parseInt(url.searchParams.get("limit") || "50"), 100);
  const result = await getGraphData(id, depth, limit, ctx.db);
  return json(result);
}

async function handleProjectStats(ctx: ApiContext): Promise<Response> {
  const projectResults = await searchNodes(
    null, "project", null, 50, false, "newest", null, null, ctx.db, ctx.env
  );
  const stats = await Promise.all(
    projectResults.results.map(async (project) => {
      const projectName = (project.metadata as any).name;
      const tagged = await searchNodes(null, null, [projectName], 1, false, "newest", null, null, ctx.db, ctx.env);
      const actions = await searchNodes(null, "action", [projectName], 50, false, "newest", null, null, ctx.db, ctx.env);
      const pendingActions = actions.results.filter(a => !(a.metadata as any).resolved).length;
      return {
        id: project.id, name: projectName, status: (project.metadata as any).status,
        importance: project.importance, node_count: tagged.results.length, pending_actions: pendingActions,
      };
    })
  );
  return json({ projects: stats });
}
```

- [ ] **Step 6: Run typecheck**

```bash
pnpm run typecheck
```

- [ ] **Step 7: Commit**

```bash
git add src/nodes.ts src/consolidation.ts src/api.ts
git commit -m "feat(gui): add all REST routes, getNodeById, getGraphData, pipeline logging"
```

---

## Chunk 2: Frontend Foundation

### Task 3: React Project Setup

**Files:**
- Create: `gui/` (entire directory)
- Create: `pnpm-workspace.yaml`
- Modify: `wrangler.jsonc`

**Context:** Set up the React project with Vite, TailwindCSS v4, shadcn/ui, and React Router. Wire it into the Worker via static assets.

- [ ] **Step 1: Create pnpm-workspace.yaml**

```yaml
packages:
  - "gui"
```

- [ ] **Step 2: Scaffold the React project**

```bash
cd /Users/optimaliste/Documents/Code/CloudFlare/mcp-brain
pnpm create vite gui --template react-ts
cd gui
pnpm install
```

- [ ] **Step 3: Install dependencies**

```bash
cd /Users/optimaliste/Documents/Code/CloudFlare/mcp-brain/gui
pnpm add react-router-dom @xyflow/react d3-force
pnpm add -D tailwindcss @tailwindcss/vite @types/d3-force
```

- [ ] **Step 4: Set up TailwindCSS v4**

Update `gui/vite.config.ts`:

```typescript
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "path";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
});
```

Replace `gui/src/index.css` with:

```css
@import "tailwindcss";
```

- [ ] **Step 5: Set up shadcn/ui**

```bash
cd /Users/optimaliste/Documents/Code/CloudFlare/mcp-brain/gui
pnpm dlx shadcn@latest init
```

Choose: TypeScript, default style, neutral color, CSS variables, `@/` import alias.

Then install needed components:

```bash
pnpm dlx shadcn@latest add button input card badge separator scroll-area dialog command sonner dropdown-menu tooltip tabs
```

- [ ] **Step 6: Create the API client**

Create `gui/src/lib/api.ts`:

```typescript
const BASE = "/api";

class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...options.headers,
    },
    credentials: "same-origin",
  });

  if (res.status === 401) {
    window.location.href = "/login";
    throw new ApiError(401, "Unauthorized");
  }

  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(res.status, (body as any).error || res.statusText);
  }

  return res.json();
}

export const api = {
  auth: {
    login: (apiKey: string) =>
      request<{ ok: boolean }>("/auth/login", {
        method: "POST",
        body: JSON.stringify({ api_key: apiKey }),
      }),
    logout: () => request<{ ok: boolean }>("/auth/logout", { method: "POST" }),
  },
  nodes: {
    search: (params: Record<string, string>) =>
      request<{ results: Node[] }>(`/nodes?${new URLSearchParams(params)}`),
    get: (id: string) => request<Node>(`/nodes/${id}`),
    create: (data: { type: string; metadata: Record<string, unknown>; tags?: string[] }) =>
      request<Node>("/nodes", { method: "POST", body: JSON.stringify(data) }),
    update: (id: string, data: { metadata?: Record<string, unknown>; tags?: string[] }) =>
      request<Node>(`/nodes/${id}`, { method: "PATCH", body: JSON.stringify(data) }),
    delete: (id: string) => request<{ ok: boolean }>(`/nodes/${id}`, { method: "DELETE" }),
    batch: (data: { node_ids: string[]; add_tags?: string[]; remove_tags?: string[] }) =>
      request<unknown>("/nodes/batch", { method: "POST", body: JSON.stringify(data) }),
  },
  graph: {
    connections: (id: string, limit = 20) =>
      request<{ connections: Connection[] }>(`/connections/${id}?limit=${limit}`),
    data: (id: string, depth = 2, limit = 50) =>
      request<GraphData>(`/graph/${id}?depth=${depth}&limit=${limit}`),
  },
  types: {
    list: () => request<NodeType[]>("/types"),
  },
  tags: {
    list: (kind?: string) =>
      request<{ tags: Tag[] }>(`/tags${kind ? `?kind=${kind}` : ""}`),
  },
  stats: () => request<Stats>("/stats"),
  forgotten: (limit = 10) => request<{ results: Node[] }>(`/forgotten?limit=${limit}`),
  pipeline: {
    trigger: () => request<unknown>("/consolidation/trigger", { method: "POST" }),
    history: () => request<{ runs: PipelineRun[] }>("/pipeline/history"),
  },
  projects: {
    stats: () => request<{ projects: ProjectStats[] }>("/projects/stats"),
  },
  settings: {
    get: () => request<Settings>("/settings"),
    set: (key: string, value: unknown) =>
      request<{ ok: boolean }>("/settings", {
        method: "PATCH",
        body: JSON.stringify({ key, value }),
      }),
  },
};

// Types
export type Node = {
  id: string;
  type: string;
  metadata: Record<string, unknown>;
  tags: string[];
  created_at: string;
  score: number;
  access_count: number;
  last_accessed: string | null;
  importance: number | null;
  links: { id: string; type: string; label: string | null; summary: string; score: number }[];
};

export type Connection = {
  id: string;
  type: string;
  label: string | null;
  summary: string;
  score: number;
};

export type GraphData = {
  nodes: { id: string; type: string; label: string; importance: number | null }[];
  edges: { source: string; target: string; score: number }[];
};

export type NodeType = {
  name: string;
  description: string;
  schema: Record<string, unknown>;
  created_at: string;
};

export type Tag = { name: string; kind: string; node_count: number };
export type Stats = {
  total_nodes: number;
  nodes_by_type: Record<string, number>;
  status_breakdown: Record<string, Record<string, number>>;
  total_links: number;
  total_tags: number;
};

export type PipelineRun = {
  timestamp: string;
  skipped: boolean;
  step1?: { scored: number };
  step2a?: { insights_created: number };
  step2b?: { anchors_consolidated: string[] };
  ms: number;
};

export type ProjectStats = {
  id: string;
  name: string;
  status: string;
  importance: number | null;
  node_count: number;
  pending_actions: number;
};

export type Settings = {
  timezone: string | null;
  ai_provider: string | null;
};
```

- [ ] **Step 7: Create the app layout with sidebar and routing**

Create `gui/src/App.tsx`:

```tsx
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { Toaster } from "@/components/ui/sonner";
import { Sidebar } from "@/components/sidebar";
import { Login } from "@/pages/login";
import { Explorer } from "@/pages/explorer";
import { GraphView } from "@/pages/graph";
import { Actions } from "@/pages/actions";
import { Projects } from "@/pages/projects";
import { People } from "@/pages/people";
import { Resources } from "@/pages/resources";
import { Pipeline } from "@/pages/pipeline";
import { Settings } from "@/pages/settings";

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/*" element={<AuthenticatedLayout />} />
      </Routes>
      <Toaster />
    </BrowserRouter>
  );
}

function AuthenticatedLayout() {
  return (
    <div className="flex h-screen bg-[#0f0f1a] text-[#e0e0e0]">
      <Sidebar />
      <main className="flex-1 overflow-auto">
        <Routes>
          <Route path="/" element={<Navigate to="/explorer" replace />} />
          <Route path="/explorer" element={<Explorer />} />
          <Route path="/graph/:nodeId?" element={<GraphView />} />
          <Route path="/actions" element={<Actions />} />
          <Route path="/projects" element={<Projects />} />
          <Route path="/people" element={<People />} />
          <Route path="/resources" element={<Resources />} />
          <Route path="/pipeline" element={<Pipeline />} />
          <Route path="/settings" element={<Settings />} />
        </Routes>
      </main>
    </div>
  );
}
```

Create `gui/src/components/sidebar.tsx`:

```tsx
import { NavLink } from "react-router-dom";
import { cn } from "@/lib/utils";

const nav = [
  { section: "Browse", items: [
    { to: "/explorer", label: "Explorer" },
    { to: "/graph", label: "Graph" },
  ]},
  { section: "Manage", items: [
    { to: "/actions", label: "Actions" },
    { to: "/projects", label: "Projects" },
    { to: "/people", label: "People" },
    { to: "/resources", label: "Resources" },
  ]},
  { section: "System", items: [
    { to: "/pipeline", label: "Pipeline" },
    { to: "/settings", label: "Settings" },
  ]},
];

export function Sidebar() {
  return (
    <aside className="w-52 bg-[#1a1a2e] border-r border-[#2a2a4a] flex flex-col shrink-0">
      <div className="p-4 font-semibold text-sm tracking-wide">OpenBrain</div>
      <nav className="flex-1 px-2 space-y-4">
        {nav.map((group) => (
          <div key={group.section}>
            <div className="text-[10px] uppercase text-[#6b6b8a] px-2 mb-1">{group.section}</div>
            {group.items.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                className={({ isActive }) =>
                  cn(
                    "block px-3 py-1.5 rounded-md text-sm transition-colors",
                    isActive ? "bg-[#2a2a4a] text-white" : "text-[#9b9bbb] hover:text-white hover:bg-[#2a2a4a]/50"
                  )
                }
              >
                {item.label}
              </NavLink>
            ))}
          </div>
        ))}
      </nav>
    </aside>
  );
}
```

- [ ] **Step 8: Create the login page**

Create `gui/src/pages/login.tsx`:

```tsx
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export function Login() {
  const [key, setKey] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError("");
    try {
      await api.auth.login(key);
      navigate("/explorer");
    } catch {
      setError("Invalid API key");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex items-center justify-center min-h-screen bg-[#0f0f1a]">
      <form onSubmit={handleSubmit} className="w-80 space-y-4">
        <h1 className="text-xl font-semibold text-white text-center">OpenBrain</h1>
        <Input
          type="password"
          placeholder="API Key"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          className="bg-[#1a1a2e] border-[#2a2a4a] text-white"
        />
        {error && <p className="text-red-400 text-sm">{error}</p>}
        <Button type="submit" className="w-full" disabled={loading || !key}>
          {loading ? "..." : "Login"}
        </Button>
      </form>
    </div>
  );
}
```

- [ ] **Step 9: Create stub pages for all views**

Create minimal placeholder components for each page so routing works. Each file exports a simple component:

`gui/src/pages/explorer.tsx`, `graph.tsx`, `actions.tsx`, `projects.tsx`, `people.tsx`, `resources.tsx`, `pipeline.tsx`, `settings.tsx`:

```tsx
// Example: gui/src/pages/explorer.tsx
export function Explorer() {
  return (
    <div className="p-6">
      <h2 className="text-lg font-semibold text-white">Explorer</h2>
      <p className="text-[#6b6b8a] mt-2">Coming soon...</p>
    </div>
  );
}
```

- [ ] **Step 10: Update wrangler.jsonc for static assets**

Add to `wrangler.jsonc`:

```jsonc
"assets": {
  "directory": "./gui/dist",
  "binding": "ASSETS",
  "run_worker_first": true
}
```

- [ ] **Step 11: Build and verify**

```bash
cd /Users/optimaliste/Documents/Code/CloudFlare/mcp-brain/gui
pnpm run build
cd ..
pnpm run typecheck
```

- [ ] **Step 12: Test locally**

```bash
pnpm run dev
```

Open http://localhost:8787 — should show the login page. After logging in with the API key, should see the sidebar + Explorer stub.

- [ ] **Step 13: Commit**

```bash
git add gui/ pnpm-workspace.yaml wrangler.jsonc
git commit -m "feat(gui): React frontend scaffold with layout, routing, and login"
```

---

## Chunk 3: Core Views

### Task 4: Explorer View

**Files:**
- Create: `gui/src/pages/explorer.tsx`
- Create: `gui/src/components/node-list.tsx`
- Create: `gui/src/components/node-detail.tsx`
- Create: `gui/src/components/type-badge.tsx`
- Create: `gui/src/lib/constants.ts`

**Context:** The main browsing view. Left side: searchable, filterable list of nodes. Right side: detail panel when a node is clicked. This is the most complex view and establishes shared components used by other views.

- [ ] **Step 1: Create shared constants (type colors, etc.)**

`gui/src/lib/constants.ts`:

```typescript
export const TYPE_COLORS: Record<string, string> = {
  thought: "#8b8baa",
  action: "#e8a44a",
  person: "#4ac0e8",
  goal: "#5ae85a",
  project: "#e85a8a",
  resource: "#c8a45a",
};

export function getNodeLabel(metadata: Record<string, unknown>): string {
  return (metadata.name || metadata.content || metadata.title || "Untitled") as string;
}

export function relativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}
```

- [ ] **Step 2: Create TypeBadge component**

`gui/src/components/type-badge.tsx`:

```tsx
import { TYPE_COLORS } from "@/lib/constants";

export function TypeBadge({ type }: { type: string }) {
  const color = TYPE_COLORS[type] || "#6b6b8a";
  return (
    <span
      className="text-[10px] px-1.5 py-0.5 rounded"
      style={{ color, backgroundColor: `${color}22` }}
    >
      {type}
    </span>
  );
}
```

- [ ] **Step 3: Create NodeList component**

`gui/src/components/node-list.tsx` — the filterable, sortable list:

- Uses `api.nodes.search()` with query params for filters/sort/pagination
- **Type filter pills** at the top — toggle buttons for each type (thought, action, person, etc.), colored per `TYPE_COLORS`
- **Sort dropdown** — newest, relevance (only with query), importance
- **Search input** at the top — on input change debounce 300ms then re-fetch. Semantic search happens server-side.
- **"Load more" button** at the bottom — increment offset by 20, append results
- **Multi-select** — checkbox on each row, shows bulk action bar when ≥1 selected. Bulk bar has: "Tag" (opens tag input) and "Delete" (confirm dialog). Uses `api.nodes.batch()` for tag operations.
- Each row: content/name, TypeBadge, tags, importance, relative time. Clickable to select.

- [ ] **Step 4: Create NodeDetail component**

`gui/src/components/node-detail.tsx` — the right panel:

- Uses `api.nodes.get(id)` for full details when a node is selected
- Shows: all metadata fields (rendered as key-value list, editable on click), tags (as pills, with add/remove), related connections from `api.graph.connections(id)` as a list with similarity scores
- **Edit**: click a metadata field → inline edit input, save on blur/Enter via `api.nodes.update()`
- **Delete**: button with confirmation dialog via `api.nodes.delete()`
- **"Show in graph"**: button that navigates to `/graph/<nodeId>`
- Uses shadcn ScrollArea for overflow

- [ ] **Step 5: Wire them together in Explorer page**

`gui/src/pages/explorer.tsx` — two-panel layout. NodeList on the left (flex-1), NodeDetail on the right (w-96, shown conditionally when a node is selected). Read `?tags=` query param from URL to support pre-filtered navigation from Projects view.

- [ ] **Step 6: Test manually and commit**

```bash
cd /Users/optimaliste/Documents/Code/CloudFlare/mcp-brain/gui && pnpm run build && cd .. && pnpm run dev
```

Verify: search works, type filters work, clicking a node shows detail, edit/delete work.

```bash
git add gui/src/
git commit -m "feat(gui): explorer view with search, filters, and detail panel"
```

---

### Task 5: Actions View (Kanban)

**Files:**
- Create: `gui/src/pages/actions.tsx`

**Context:** Two-column kanban: Pending / Resolved. Cards show content, priority, due date. Click to edit. Uses the same NodeDetail panel from Task 4.

- [ ] **Step 1: Implement the Actions page**

Fetches action nodes via `api.nodes.search({ type: "action", sort: "newest", limit: "50" })`. Splits into pending/resolved based on `metadata.resolved`. Each card has a button to toggle resolved status (click → `api.nodes.update(id, { metadata: { resolved: !current } })` — no drag-and-drop for MVP, keep it simple). Overdue items (due_date < today and !resolved) get red border.

- [ ] **Step 2: Test and commit**

```bash
git add gui/src/pages/actions.tsx
git commit -m "feat(gui): actions kanban view with pending/resolved columns"
```

---

### Task 6: Projects View

**Files:**
- Create: `gui/src/pages/projects.tsx`

**Context:** Card grid for project nodes. Each card shows name, status, importance, counters (node count, pending actions). Click → navigate to Explorer filtered by project tag.

- [ ] **Step 1: Implement Projects page**

Uses `api.projects.stats()` for the batched counters. Cards use shadcn Card component. Click navigates to `/explorer?tags=<projectName>`.

- [ ] **Step 2: Test and commit**

```bash
git add gui/src/pages/projects.tsx
git commit -m "feat(gui): projects view with cards and counters"
```

---

### Task 7: People View

**Files:**
- Create: `gui/src/pages/people.tsx`

**Context:** Card grid for person nodes. Avatar with initial letter, name, summary. "you" badge on is_user. Click → detail panel with all facets.

- [ ] **Step 1: Implement People page**

Fetches via `api.nodes.search({ type: "person", sort: "newest", limit: "50" })`. Uses NodeDetail from Task 4 for the detail panel.

- [ ] **Step 2: Test and commit**

```bash
git add gui/src/pages/people.tsx
git commit -m "feat(gui): people view with avatar cards and facets"
```

---

### Task 8: Resources View

**Files:**
- Create: `gui/src/pages/resources.tsx`

**Context:** List/card view for resource nodes. Filter tabs: All / Links. Files section is a placeholder banner.

- [ ] **Step 1: Implement Resources page**

Fetches via `api.nodes.search({ type: "resource", sort: "newest", limit: "50" })`. Simple card list. "Files" tab shows a "Coming soon — AutoRAG integration" placeholder.

- [ ] **Step 2: Test and commit**

```bash
git add gui/src/pages/resources.tsx
git commit -m "feat(gui): resources view with links and files placeholder"
```

---

## Chunk 4: Special Views & Integration

### Task 9: Pipeline View

**Files:**
- Create: `gui/src/pages/pipeline.tsx`

**Context:** Dashboard with stats cards, consolidation history, type breakdown bars, forgotten nodes carousel.

- [ ] **Step 1: Implement Pipeline page**

Uses `api.stats()` for stat cards, `api.pipeline.history()` for consolidation runs, `api.forgotten()` for neglected nodes. Type breakdown from stats `nodes_by_type`. Trigger consolidation button calls `api.pipeline.trigger()`.

- [ ] **Step 2: Test and commit**

```bash
git add gui/src/pages/pipeline.tsx
git commit -m "feat(gui): pipeline dashboard with stats, history, and forgotten nodes"
```

---

### Task 10: Graph View

**Files:**
- Create: `gui/src/pages/graph.tsx`
- Create: `gui/src/components/brain-graph.tsx`

**Context:** React Flow + d3-force for interactive graph. Focus on a node, show connections radiating outward. Click to refocus, double-click to open detail.

- [ ] **Step 1: Create BrainGraph component**

`gui/src/components/brain-graph.tsx` — wraps `@xyflow/react` with d3-force layout.

**d3-force + React Flow integration pattern:**

```tsx
import { forceSimulation, forceLink, forceManyBody, forceCenter, forceCollide } from "d3-force";
import { ReactFlow, useNodesState, useEdgesState } from "@xyflow/react";
import "@xyflow/react/dist/style.css";

// 1. Fetch graph data
const data = await api.graph.data(nodeId, depth, limit);

// 2. Run d3-force simulation (synchronously, not animated)
const simNodes = data.nodes.map(n => ({ ...n, x: 0, y: 0 }));
const simLinks = data.edges.map(e => ({ source: e.source, target: e.target }));

const sim = forceSimulation(simNodes)
  .force("link", forceLink(simLinks).id((d: any) => d.id).distance(150))
  .force("charge", forceManyBody().strength(-300))
  .force("center", forceCenter(400, 300))
  .force("collide", forceCollide(60))
  .stop();

// Run 300 ticks synchronously to get final positions
for (let i = 0; i < 300; i++) sim.tick();

// 3. Convert to React Flow format
const rfNodes = simNodes.map(n => ({
  id: n.id,
  position: { x: n.x, y: n.y },
  data: { label: n.label, type: n.type, importance: n.importance },
  style: {
    background: TYPE_COLORS[n.type] || "#6b6b8a",
    width: 20 + (n.importance || 0.5) * 40, // size by importance
  },
}));

const rfEdges = data.edges.map((e, i) => ({
  id: `e-${i}`,
  source: e.source,
  target: e.target,
  style: { strokeWidth: 1 + e.score * 3 }, // thickness by score
}));
```

Custom node component for rendering labels and type badges inside each graph node.

- [ ] **Step 2: Create Graph page**

`gui/src/pages/graph.tsx` — reads `nodeId` from URL params. Shows depth control (1-3 buttons), type filter toggles. If no nodeId, shows a search prompt to pick a starting node.

- [ ] **Step 3: Test and commit**

Note: "Show in graph" button is already in NodeDetail (created in Task 4).

```bash
git add gui/src/pages/graph.tsx gui/src/components/brain-graph.tsx
git commit -m "feat(gui): interactive graph view with d3-force layout"
```

---

### Task 11: Settings + Command Palette

**Files:**
- Create: `gui/src/pages/settings.tsx`
- Create: `gui/src/components/command-palette.tsx`
- Modify: `gui/src/App.tsx`

- [ ] **Step 1: Implement Settings page**

Simple form: timezone input, AI provider select (workers-ai / gemini), masked API key display. Uses `api.settings.get()` and `api.settings.set()`. Logout button calls `api.auth.logout()`.

- [ ] **Step 2: Create Command Palette**

`gui/src/components/command-palette.tsx` — uses shadcn `Command` component (already installed). Triggered by ⌘K globally. Two-stage: instant text filter on typed text (client-side over recently loaded nodes), semantic search on Enter (calls `api.nodes.search({ query })`). Results show node title + type badge. Clicking navigates to the relevant view or opens detail.

- [ ] **Step 3: Wire command palette into App.tsx**

Add the CommandPalette component inside `AuthenticatedLayout`, with a global keyboard listener for ⌘K.

- [ ] **Step 4: Test and commit**

```bash
git add gui/src/pages/settings.tsx gui/src/components/command-palette.tsx gui/src/App.tsx
git commit -m "feat(gui): settings page and command palette (Cmd+K)"
```

---

### Task 12: Build, Deploy & Verify

**Files:**
- Possibly modify: `package.json` (add build scripts)
- Possibly modify: `wrangler.jsonc`

- [ ] **Step 1: Add build script to root package.json**

```json
{
  "scripts": {
    "build:gui": "cd gui && pnpm run build",
    "dev": "pnpm run build:gui && wrangler dev",
    "deploy": "pnpm run build:gui && wrangler deploy"
  }
}
```

- [ ] **Step 2: Build and deploy**

```bash
pnpm run deploy
```

- [ ] **Step 3: Verify on production**

Open the deployed URL. Test: login, explorer search, type filters, graph navigation, actions kanban, pipeline stats.

- [ ] **Step 4: Commit any final fixes**

```bash
git add -A
git commit -m "feat(gui): build integration and deployment config"
```
