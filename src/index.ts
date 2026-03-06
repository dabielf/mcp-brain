import { OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { createMcpHandler } from "agents/mcp";
import { sql } from "drizzle-orm";
import type { Env } from "./env.js";
import { authenticate, jsonError, verifyApiKey, renderAuthorizePage } from "./auth.js";
import { createDb } from "./database.js";
import { createMcpBrainServer } from "./mcp.js";
import { nodeLinks } from "./schema.js";
import { getSetting } from "./settings.js";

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
    await db.delete(nodeLinks).where(sql`${nodeLinks.score} < ${threshold}`);
    console.log(`Cron: pruned links below ${threshold} score`);
  },
};
