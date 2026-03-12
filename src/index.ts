import { OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { createMcpHandler } from "agents/mcp";
import type { Env } from "./env.js";
import { authenticate, jsonError, verifyApiKey, renderAuthorizePage } from "./auth.js";
import { createMcpBrainServer } from "./mcp.js";
import { createDb } from "./database.js";
import { runConsolidationPipeline } from "./consolidation.js";
import { ensureCoreTypes } from "./core-types.js";
import { handleApiRequest } from "./api.js";

export type { Env };

const oauthProvider = new OAuthProvider({
  apiRoute: "/mcp/oauth",
  apiHandler: {
    async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
      const db = createDb(env.SUPABASE_DB_URL);
      await ensureCoreTypes(db, env);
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
        const db = createDb(env.SUPABASE_DB_URL);
        await ensureCoreTypes(db, env);
        const server = createMcpBrainServer(env);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const handler = createMcpHandler(server as any);
        return handler(request, env, ctx);
      }

      // API routes (JWT cookie auth)
      if (url.pathname.startsWith("/api/")) {
        const db = createDb(env.SUPABASE_DB_URL);
        await ensureCoreTypes(db, env);
        const apiResponse = await handleApiRequest(request, { db, env });
        if (apiResponse) return apiResponse;
        return new Response("Not Found", { status: 404 });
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

      // Serve static assets (SPA fallback)
      const assetResponse = await env.ASSETS.fetch(request);
      if (assetResponse.status !== 404) return assetResponse;
      return env.ASSETS.fetch(new Request(new URL("/index.html", request.url), request));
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
    await ensureCoreTypes(db, env);
    ctx.waitUntil(runConsolidationPipeline(db, env));
  },
};
