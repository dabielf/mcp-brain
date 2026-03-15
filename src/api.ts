import { verifyApiKey } from "./auth.js";
import type { Env } from "./env.js";
import type { Database } from "./database.js";
import { searchNodes, createNode, updateNode, deleteNode, batchUpdate, exploreConnections, forgottenNodes, getStats, listTags, getNodeById, getGraphData } from "./nodes.js";
import { listTypes } from "./types.js";
import { getSetting, setSetting } from "./settings.js";
import { runConsolidationPipeline, getPipelineHistory } from "./consolidation.js";
import { listPlaybooks, loadPlaybook, managePlaybook } from "./playbooks.js";
import { createContext, getContext, updateContext, deleteContext, listContextsFn } from "./contexts.js";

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

  // Playbooks
  if (path === "/api/playbooks" && request.method === "GET") {
    return json(await listPlaybooks(ctx.db));
  }
  if (path.match(/^\/api\/playbooks\/[^/]+$/) && request.method === "GET") {
    const name = decodeURIComponent(path.split("/").pop()!);
    try {
      return json(await loadPlaybook(name, ctx.db));
    } catch {
      return json({ error: "Not found" }, 404);
    }
  }
  if (path === "/api/playbooks" && request.method === "POST") {
    const body = await request.json() as { name: string; description: string; content: string };
    if (!body.name || !body.description || !body.content) return json({ error: "name, description, and content are required" }, 400);
    try {
      return json(await managePlaybook("create", body.name, body.description, body.content, ctx.db, ctx.env));
    } catch (e: any) {
      return json({ error: e.message }, 400);
    }
  }
  if (path.match(/^\/api\/playbooks\/[^/]+$/) && request.method === "PATCH") {
    const name = decodeURIComponent(path.split("/").pop()!);
    const body = await request.json() as { description?: string; content?: string };
    try {
      return json(await managePlaybook("update", name, body.description ?? null, body.content ?? null, ctx.db, ctx.env));
    } catch (e: any) {
      return json({ error: e.message }, 400);
    }
  }
  if (path.match(/^\/api\/playbooks\/[^/]+$/) && request.method === "DELETE") {
    const name = decodeURIComponent(path.split("/").pop()!);
    try {
      return json(await managePlaybook("delete", name, null, null, ctx.db, ctx.env));
    } catch (e: any) {
      return json({ error: e.message }, 400);
    }
  }

  // Contexts
  if (path === "/api/contexts" && request.method === "GET") {
    return json(await listContextsFn(ctx.db, ctx.env));
  }
  if (path.match(/^\/api\/contexts\/[^/]+$/) && request.method === "GET") {
    const name = decodeURIComponent(path.split("/").pop()!);
    const row = await getContext(name, ctx.db, ctx.env);
    if (!row) return json({ error: "Not found" }, 404);
    return json(row);
  }
  if (path === "/api/contexts" && request.method === "POST") {
    const body = await request.json() as { name: string; contextType?: string; content: string; metadata?: Record<string, unknown>; pinned?: boolean };
    if (!body.name || !body.content) return json({ error: "name and content are required" }, 400);
    try {
      return json(await createContext(body, ctx.db, ctx.env), 201);
    } catch (e: any) {
      return json({ error: e.message }, 400);
    }
  }
  if (path.match(/^\/api\/contexts\/[^/]+$/) && request.method === "PATCH") {
    const name = decodeURIComponent(path.split("/").pop()!);
    const body = await request.json() as { content?: string; metadata?: Record<string, unknown>; pinned?: boolean; pendingUpdates?: unknown[] | null };
    try {
      return json(await updateContext(name, body, ctx.db, ctx.env));
    } catch (e: any) {
      return json({ error: e.message }, 400);
    }
  }
  if (path.match(/^\/api\/contexts\/[^/]+$/) && request.method === "DELETE") {
    const name = decodeURIComponent(path.split("/").pop()!);
    try {
      return json(await deleteContext(name, ctx.db, ctx.env));
    } catch (e: any) {
      return json({ error: e.message }, 400);
    }
  }

  // Project stats
  if (path === "/api/projects/stats" && request.method === "GET") {
    return handleProjectStats(ctx);
  }

  return null;
}

// ── Auth handlers ───────────────────────────────────────────────────────────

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

// ── Business handlers ───────────────────────────────────────────────────────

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
    ctx.env,
    Math.max(parseInt(p.get("offset") || "0"), 0)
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
      const projectName = (project.metadata as Record<string, unknown>).name as string;
      const tagged = await searchNodes(null, null, [projectName], 1, false, "newest", null, null, ctx.db, ctx.env);
      const actions = await searchNodes(null, "action", [projectName], 50, false, "newest", null, null, ctx.db, ctx.env);
      const pendingActions = actions.results.filter(a => !(a.metadata as Record<string, unknown>).resolved).length;
      return {
        id: project.id, name: projectName, status: (project.metadata as Record<string, unknown>).status,
        importance: project.importance, node_count: tagged.results.length, pending_actions: pendingActions,
      };
    })
  );
  return json({ projects: stats });
}

// ── JWT ─────────────────────────────────────────────────────────────────────

async function createJWT(env: Env): Promise<string> {
  const header = btoa(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = btoa(JSON.stringify({
    sub: "owner",
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 86400,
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

  const token = match[1]!;
  const parts = token.split(".");
  if (parts.length !== 3) return null;

  const header = parts[0]!;
  const payload = parts[1]!;
  const signature = parts[2]!;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(env.BRAIN_API_KEY),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"]
  );

  const data = `${header}.${payload}`;
  const sigBytes = Uint8Array.from(
    atob(signature.replace(/-/g, "+").replace(/_/g, "/")),
    c => c.charCodeAt(0)
  );
  const valid = await crypto.subtle.verify("HMAC", key, sigBytes, new TextEncoder().encode(data));
  if (!valid) return null;

  try {
    const claims = JSON.parse(atob(payload));
    if (claims.exp < Math.floor(Date.now() / 1000)) return null;
    return claims.sub;
  } catch {
    return null;
  }
}

// ── Helpers ─────────────────────────────────────────────────────────────────

function json(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...extraHeaders },
  });
}
