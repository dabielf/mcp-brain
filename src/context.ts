import type { Env } from "./env.js";
import type { Database } from "./database.js";
import { loadPlaybook } from "./playbooks.js";
import { getInitCache, rebuildInitCache } from "./contexts.js";

const CTX_PREFIX = "CTX:";
const TTL_SECONDS = 86400; // 24h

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
  personal: unknown | null;
  quick_contexts: unknown[];
  hot_contexts: unknown[];
  actions: Array<{
    id: string;
    metadata: Record<string, unknown>;
    tags: string[];
    created_at: string;
    importance: number | null;
  }>;
  context_proposals: unknown[];
  playbook: { name: string; content: string } | null;
}

export async function initContext(
  playbookName: string | null,
  db: Database,
  env: Env
): Promise<InitResult> {
  // KV-first: try cache + playbook in parallel
  const playbookPromise = playbookName
    ? loadPlaybook(playbookName, db).catch(() => null)
    : Promise.resolve(null);

  const [cache, playbook] = await Promise.all([
    getInitCache(env),
    playbookPromise,
  ]);

  // Cache hit — return immediately
  if (cache) {
    return {
      personal: cache.personal,
      quick_contexts: cache.quick,
      hot_contexts: cache.hot,
      actions: cache.actions.map(a => ({
        id: a.id,
        metadata: a.metadata,
        tags: a.tags,
        created_at: a.created_at,
        importance: a.importance,
      })),
      context_proposals: cache.context_proposals ?? [],
      playbook: playbook as { name: string; content: string } | null,
    };
  }

  // Cache miss — rebuild then read
  await rebuildInitCache(db, env);
  const freshCache = await getInitCache(env);

  return {
    personal: freshCache?.personal ?? null,
    quick_contexts: freshCache?.quick ?? [],
    hot_contexts: freshCache?.hot ?? [],
    actions: (freshCache?.actions ?? []).map(a => ({
      id: a.id,
      metadata: a.metadata,
      tags: a.tags,
      created_at: a.created_at,
      importance: a.importance,
    })),
    context_proposals: freshCache?.context_proposals ?? [],
    playbook: playbook as { name: string; content: string } | null,
  };
}
