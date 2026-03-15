import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema.js";
import type { Env } from "./env.js";

export type Database = ReturnType<typeof createDb>;

export function createDb(env: Env) {
  // Bypassing Hyperdrive — direct Supabase connection. Testing whether N+1 elimination
  // and query parallelization already provide enough perf without the pooling overhead.
  // To re-enable: const connectionString = env.HYPERDRIVE?.connectionString ?? env.SUPABASE_DB_URL;
  const connectionString = env.SUPABASE_DB_URL;
  const client = postgres(connectionString, { prepare: false });
  return drizzle(client, { schema });
}
