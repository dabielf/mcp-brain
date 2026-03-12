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
  return null;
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

function json(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...extraHeaders },
  });
}
