import type { Env } from "./env.js";

export function jsonError(message: string, status = 400): Response {
  return Response.json({ error: message }, { status });
}

function timingSafeEqual(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const bufA = encoder.encode(a);
  const bufB = encoder.encode(b);
  if (bufA.byteLength !== bufB.byteLength) return false;
  return crypto.subtle.timingSafeEqual(bufA, bufB);
}

export function authenticate(request: Request, env: Env): Response | null {
  const header = request.headers.get("Authorization");
  if (!header || !header.startsWith("Bearer ")) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const token = header.slice(7);
  if (!timingSafeEqual(token, env.BRAIN_API_KEY)) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  return null;
}

export function verifyApiKey(apiKey: string, env: Env): boolean {
  return timingSafeEqual(apiKey, env.BRAIN_API_KEY);
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function renderAuthorizePage(oauthReqUrl: string): Response {
  const escaped = escapeHtml(oauthReqUrl);
  const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>MCP Brain — Authorize</title>
<style>
  body { font-family: system-ui; max-width: 400px; margin: 80px auto; padding: 0 20px; }
  h1 { font-size: 1.4rem; }
  input { width: 100%; padding: 10px; margin: 8px 0; box-sizing: border-box; font-size: 1rem; }
  button { width: 100%; padding: 12px; background: #000; color: #fff; border: none; font-size: 1rem; cursor: pointer; margin-top: 8px; }
  button:hover { background: #333; }
  .error { color: red; font-size: 0.9rem; }
</style></head>
<body>
  <h1>MCP Brain</h1>
  <p>An application wants to access your brain.</p>
  <form method="POST">
    <input type="hidden" name="oauthReqUrl" value="${escaped}">
    <input type="password" name="api_key" placeholder="Enter your API key" required autofocus>
    <button type="submit">Authorize</button>
  </form>
</body></html>`;
  return new Response(html, { headers: { "Content-Type": "text/html" } });
}
