export interface Env {
  AI: Ai;
  HYPERDRIVE: Hyperdrive;
  SUPABASE_DB_URL: string;
  BRAIN_API_KEY: string;
  GEMINI_API_KEY?: string;  // Optional — only needed when ai_provider = "gemini"
  BRAIN_KV: KVNamespace;
  OAUTH_KV: KVNamespace; // Required by @cloudflare/workers-oauth-provider (hardcoded binding name)
  OAUTH_PROVIDER: import("@cloudflare/workers-oauth-provider").OAuthHelpers;
  ASSETS: Fetcher;
}

// Dedup thresholds
export const DEDUP_AUTO_MERGE = 0.85;
export const DEDUP_LLM_THRESHOLD = 0.5;
export const DUPLICATE_THRESHOLD = 0.92;
