import type { Env } from "./env.js";
import type { Database } from "./database.js";
import { searchNodes } from "./nodes.js";
import { loadPlaybook } from "./playbooks.js";

const CTX_PREFIX = "CTX:";
const TTL_SECONDS = 86400; // 24h

// Hardcoded init limits — tweak here, not in prompts
const PROFILE_LIMIT = 4;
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

type InitResult =
  | { mode: "quick_context"; context: QuickContext }
  | { mode: "pick_context"; quick_contexts: Pick<QuickContext, "label" | "project" | "status" | "saved_at">[] }
  | { mode: "cold_start"; profiles: unknown[]; recent: unknown[]; actions: unknown[]; insights: unknown[]; playbook: { name: string; content: string } | null };

export async function initContext(
  playbookName: string | null,
  db: Database,
  env: Env
): Promise<InitResult> {
  // Step 1: check quick-contexts (KV only, fast)
  const listed = await env.BRAIN_KV.list({ prefix: CTX_PREFIX });
  const keys = listed.keys;

  if (keys.length === 1) {
    const raw = await env.BRAIN_KV.get(keys[0]!.name);
    if (raw) {
      return { mode: "quick_context", context: JSON.parse(raw) as QuickContext };
    }
  }

  if (keys.length > 1) {
    const quick_contexts: Pick<QuickContext, "label" | "project" | "status" | "saved_at">[] = [];
    for (const key of keys) {
      const raw = await env.BRAIN_KV.get(key.name);
      if (raw) {
        const ctx = JSON.parse(raw) as QuickContext;
        quick_contexts.push({ label: ctx.label, project: ctx.project, status: ctx.status, saved_at: ctx.saved_at });
      }
    }
    return { mode: "pick_context", quick_contexts };
  }

  // Step 2: cold start — parallel DB queries
  const queries = [
    searchNodes(null, "profile", null, PROFILE_LIMIT, false, "newest", null, null, db, env),
    searchNodes(null, null, null, RECENT_LIMIT, false, "newest", null, null, db, env),
    searchNodes(null, "action", null, ACTION_LIMIT, false, "newest", null, null, db, env),
    searchNodes(null, null, ["insight"], INSIGHT_LIMIT, false, "newest", null, null, db, env),
  ];

  const playbookPromise = playbookName
    ? loadPlaybook(playbookName, db).catch(() => null)
    : Promise.resolve(null);

  const [profiles, recent, actions, insights, playbook] = await Promise.all([
    ...queries,
    playbookPromise,
  ]);

  return {
    mode: "cold_start",
    profiles: (profiles as { results: unknown[] }).results,
    recent: (recent as { results: unknown[] }).results,
    actions: (actions as { results: unknown[] }).results,
    insights: (insights as { results: unknown[] }).results,
    playbook: playbook as { name: string; content: string } | null,
  };
}
