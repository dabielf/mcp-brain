import { eq } from "drizzle-orm";
import { settings } from "./schema.js";
import type { Database } from "./database.js";
import type { Env } from "./env.js";

const KV_PREFIX = "SETTINGS:";

export async function getSetting<T>(key: string, db: Database, env: Env): Promise<T | null> {
  // Try KV cache first
  const cached = await env.OAUTH_KV.get(KV_PREFIX + key);
  if (cached !== null) {
    return JSON.parse(cached) as T;
  }

  // Fallback to DB
  const [row] = await db.select({ value: settings.value }).from(settings).where(eq(settings.key, key));
  if (!row) return null;

  // Cache in KV (no TTL — invalidate on write)
  await env.OAUTH_KV.put(KV_PREFIX + key, JSON.stringify(row.value));
  return row.value as T;
}

export async function setSetting(key: string, value: unknown, db: Database, env: Env): Promise<void> {
  await db.insert(settings).values({ key, value }).onConflictDoUpdate({
    target: settings.key,
    set: { value },
  });
  // Invalidate KV cache
  await env.OAUTH_KV.delete(KV_PREFIX + key);
}
