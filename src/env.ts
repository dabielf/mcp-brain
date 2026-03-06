export interface Env {
  AI: Ai;
  SUPABASE_DB_URL: string;
  BRAIN_API_KEY: string;
  OAUTH_KV: KVNamespace;
  OAUTH_PROVIDER: import("@cloudflare/workers-oauth-provider").OAuthHelpers;
}

// Dedup thresholds
export const DEDUP_AUTO_MERGE = 0.85;
export const DEDUP_LLM_THRESHOLD = 0.5;
export const DUPLICATE_THRESHOLD = 0.92;

// Auto-link thresholds
export const AUTO_LINK_MIN = 0.5;
export const AUTO_LINK_MAX = 0.92;
