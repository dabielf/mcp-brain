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
  .saved-key { background: #f0f7f0; border: 1px solid #ccc; border-radius: 6px; padding: 12px; margin: 12px 0; }
  .saved-key span { font-weight: 600; }
  .saved-key button { margin-top: 6px; }
  .forget { background: none; color: #999; font-size: 0.8rem; padding: 4px; margin-top: 4px; border: 1px solid #ddd; }
  .forget:hover { color: #666; background: #f5f5f5; }
  .save-row { display: flex; gap: 8px; align-items: center; margin: 8px 0; }
  .save-row input[type="checkbox"] { width: auto; margin: 0; }
  .save-row label { font-size: 0.9rem; color: #555; }
  .save-row input[type="text"] { flex: 1; padding: 6px; font-size: 0.85rem; }
</style></head>
<body>
  <h1>MCP Brain</h1>
  <p>An application wants to access your brain.</p>
  <div id="saved" style="display:none" class="saved-key">
    <span id="savedName"></span>
    <button type="button" id="useSaved">Use saved key</button>
    <button type="button" class="forget" id="forgetKey">Forget</button>
  </div>
  <form method="POST" id="authForm">
    <input type="hidden" name="oauthReqUrl" value="${escaped}">
    <input type="password" name="api_key" id="apiKey" placeholder="Enter your API key" required autofocus>
    <div class="save-row">
      <input type="checkbox" id="saveCheck" checked>
      <label for="saveCheck">Remember</label>
      <input type="text" id="keyName" placeholder="Name (e.g. Claude.ai)">
    </div>
    <button type="submit">Authorize</button>
  </form>
  <script>
    const STORAGE_KEY = 'mcpbrain_saved_key';
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    const form = document.getElementById('authForm');
    const apiKeyInput = document.getElementById('apiKey');

    if (saved) {
      const el = document.getElementById('saved');
      el.style.display = 'block';
      document.getElementById('savedName').textContent = saved.name || 'Saved key';
      document.getElementById('useSaved').onclick = function() {
        apiKeyInput.value = saved.key;
        form.submit();
      };
      document.getElementById('forgetKey').onclick = function() {
        localStorage.removeItem(STORAGE_KEY);
        el.style.display = 'none';
      };
    }

    form.onsubmit = function() {
      if (document.getElementById('saveCheck').checked && apiKeyInput.value) {
        const name = document.getElementById('keyName').value || 'Default';
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ name: name, key: apiKeyInput.value }));
      }
    };
  </script>
</body></html>`;
  return new Response(html, { headers: { "Content-Type": "text/html" } });
}
