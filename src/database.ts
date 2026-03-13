import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema.js";
import type { Env } from "./env.js";

export type Database = ReturnType<typeof createDb>;

export function createDb(env: Env) {
  // Hyperdrive provides a pooled connection string in production
  // Falls back to direct URL for local dev (wrangler dev doesn't support Hyperdrive)
  const connectionString = env.HYPERDRIVE?.connectionString ?? env.SUPABASE_DB_URL;
  const client = postgres(connectionString, { prepare: false });
  return drizzle(client, { schema });
}
