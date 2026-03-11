import type { Env } from "./env.js";
import type { Database } from "./database.js";
import { searchNodes } from "./nodes.js";
import { loadPlaybook } from "./playbooks.js";
import { nodes } from "./schema.js";
import { eq, sql } from "drizzle-orm";

const CTX_PREFIX = "CTX:";
const TTL_SECONDS = 86400; // 24h

// Hardcoded init limits — tweak here, not in prompts
const RECENT_LIMIT = 10;
const ACTION_LIMIT = 5;
const INSIGHT_LIMIT = 3;

export interface QuickContext {
  label: string;
  project?: string;
  status?: string;
  summary: string;
  next_steps?: string[];
  open_questions?: string[];
  relevant_files?: string[];
  saved_at: string;
}

export async function saveContext(ctx: Omit<QuickContext, "saved_at">, env: Env): Promise<{ ok: true; label: string }> {
  const toSave: QuickContext = { ...ctx, saved_at: new Date().toISOString() };
  await env.BRAIN_KV.put(CTX_PREFIX + toSave.label, JSON.stringify(toSave), { expirationTtl: TTL_SECONDS });
  return { ok: true, label: toSave.label };
}

export async function loadContext(label: string, env: Env): Promise<QuickContext | { error: string }> {
  const raw = await env.BRAIN_KV.get(CTX_PREFIX + label);
  if (!raw) return { error: `No context found with label "${label}".` };
  return JSON.parse(raw) as QuickContext;
}

export async function listContexts(env: Env): Promise<{ contexts: Pick<QuickContext, "label" | "project" | "status" | "saved_at">[] }> {
  const listed = await env.BRAIN_KV.list({ prefix: CTX_PREFIX });
  const contexts: Pick<QuickContext, "label" | "project" | "status" | "saved_at">[] = [];

  for (const key of listed.keys) {
    const raw = await env.BRAIN_KV.get(key.name);
    if (raw) {
      const ctx = JSON.parse(raw) as QuickContext;
      contexts.push({ label: ctx.label, project: ctx.project, status: ctx.status, saved_at: ctx.saved_at });
    }
  }
  return { contexts };
}

export async function clearContext(label: string, env: Env): Promise<{ ok: true; label: string } | { error: string }> {
  const key = CTX_PREFIX + label;
  const exists = await env.BRAIN_KV.get(key);
  if (!exists) return { error: `No context found with label "${label}".` };
  await env.BRAIN_KV.delete(key);
  return { ok: true, label };
}

interface InitResult {
  quick_contexts: QuickContext[];
  user_profile: unknown | null;
  recent: unknown[];
  actions: unknown[];
  insights: unknown[];
  playbook: { name: string; content: string } | null;
}

export async function initContext(
  playbookName: string | null,
  db: Database,
  env: Env
): Promise<InitResult> {
  // All queries run in parallel — KV + DB together
  const listed = await env.BRAIN_KV.list({ prefix: CTX_PREFIX });

  const quickContextPromises = listed.keys.map(async (key) => {
    const raw = await env.BRAIN_KV.get(key.name);
    return raw ? (JSON.parse(raw) as QuickContext) : null;
  });

  const userProfileQuery = db
    .select({ id: nodes.id, type: nodes.type, metadata: nodes.metadata, createdAt: nodes.createdAt })
    .from(nodes)
    .where(sql`${nodes.type} = 'person' AND (${nodes.metadata}->>'is_user')::boolean = true`)
    .limit(1)
    .then(rows => rows[0] ?? null);

  const playbookPromise = playbookName
    ? loadPlaybook(playbookName, db).catch(() => null)
    : Promise.resolve(null);

  const [quickContextResults, userProfile, recent, actions, insights, playbook] = await Promise.all([
    Promise.all(quickContextPromises),
    userProfileQuery,
    searchNodes(null, null, null, RECENT_LIMIT, false, "newest", null, null, db, env),
    searchNodes(null, "action", null, ACTION_LIMIT, false, "newest", null, null, db, env),
    searchNodes(null, null, ["insight"], INSIGHT_LIMIT, false, "newest", null, null, db, env),
    playbookPromise,
  ]);

  return {
    quick_contexts: quickContextResults.filter((c): c is QuickContext => c !== null),
    user_profile: userProfile,
    recent: (recent as { results: unknown[] }).results,
    actions: (actions as { results: unknown[] }).results,
    insights: (insights as { results: unknown[] }).results,
    playbook: playbook as { name: string; content: string } | null,
  };
}
