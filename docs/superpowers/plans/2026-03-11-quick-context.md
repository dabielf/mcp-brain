# Quick Context Implementation Plan

> **For agentic workers:** REQUIRED: Use superpowers:subagent-driven-development (if subagents available) or superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a `manage_quick_context` MCP tool for ephemeral session handoff via KV, and rename the KV binding from `OAUTH_KV` to `BRAIN_KV`.

**Architecture:** New `src/context.ts` module handles KV read/write with `CTX:` prefix and 24h TTL. Single MCP tool with save/load/list/clear actions. Existing `OAUTH_KV` binding renamed to `BRAIN_KV` across all source files.

**Tech Stack:** Cloudflare Workers KV, TypeScript, Zod, MCP SDK

---

## Chunk 1: Rename OAUTH_KV → BRAIN_KV

### Task 1: Rename the KV binding

**Files:**
- Modify: `wrangler.jsonc:11-12`
- Modify: `src/env.ts:6`
- Modify: `src/settings.ts:10,20,30`
- Modify: `CLAUDE.md:77`

- [ ] **Step 1: Update `wrangler.jsonc`**

Change the binding name (same namespace ID):

```jsonc
"kv_namespaces": [
  {
    "binding": "BRAIN_KV",
    "id": "aefa156dd6854749a9c395d125c011d4"
  }
],
```

- [ ] **Step 2: Update `src/env.ts`**

```typescript
export interface Env {
  AI: Ai;
  SUPABASE_DB_URL: string;
  BRAIN_API_KEY: string;
  GEMINI_API_KEY?: string;
  BRAIN_KV: KVNamespace;
  OAUTH_PROVIDER: import("@cloudflare/workers-oauth-provider").OAuthHelpers;
}
```

- [ ] **Step 3: Update `src/settings.ts`**

Replace all 3 occurrences of `env.OAUTH_KV` with `env.BRAIN_KV`:

```typescript
// Line 10
const cached = await env.BRAIN_KV.get(KV_PREFIX + key);
// Line 20
await env.BRAIN_KV.put(KV_PREFIX + key, JSON.stringify(row.value));
// Line 30
await env.BRAIN_KV.delete(KV_PREFIX + key);
```

- [ ] **Step 4: Update `CLAUDE.md` bindings section**

Change line 77:

```
`AI`, `BRAIN_KV`, `SUPABASE_DB_URL` (secret), `BRAIN_API_KEY` (secret), `GEMINI_API_KEY` (secret, optional)
```

- [ ] **Step 5: Typecheck**

Run: `pnpm run typecheck`
Expected: PASS — no references to `OAUTH_KV` remain in source files.

- [ ] **Step 6: Commit**

```bash
git add wrangler.jsonc src/env.ts src/settings.ts CLAUDE.md
git commit -m "refactor: rename OAUTH_KV to BRAIN_KV"
```

---

## Chunk 2: Implement quick-context module

### Task 2: Create `src/context.ts`

**Files:**
- Create: `src/context.ts`

- [ ] **Step 1: Create the context module**

```typescript
import type { Env } from "./env.js";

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
```

- [ ] **Step 2: Typecheck**

Run: `pnpm run typecheck`
Expected: PASS

- [ ] **Step 3: Commit**

```bash
git add src/context.ts
git commit -m "feat: add quick-context KV module"
```

---

### Task 3: Register `manage_quick_context` MCP tool

**Files:**
- Modify: `src/mcp.ts:1-8` (imports)
- Modify: `src/mcp.ts:343-346` (before `return server`)

- [ ] **Step 1: Add import to `src/mcp.ts`**

Add after line 8 (after the playbooks import):

```typescript
import { saveContext, loadContext, listContexts, clearContext } from "./context.js";
```

- [ ] **Step 2: Register the tool**

Add before `return server;` (line 345):

```typescript
  server.registerTool(
    "manage_quick_context",
    {
      description: "Save or load ephemeral session context for handoff between agent windows. On 'sync': save a summary of the current session. On 'init': list/load to resume where you left off. Contexts auto-expire after 24h. Trigger phrases: 'sync', 'init', 'save context', 'resume context', 'where did we leave off', 'pass the torch'.",
      inputSchema: {
        action: z.enum(["save", "load", "list", "clear"]).describe("save: write session context. load: read by label. list: show all active contexts. clear: delete by label."),
        label: z.string().min(1).max(100).optional().describe("Context label (required for save/load/clear, auto-generated by agent — e.g. 'mcp-brain-kv-feature')"),
        project: z.string().optional().describe("Project name (for save)"),
        status: z.string().optional().describe("Current status — e.g. 'in-progress', 'blocked', 'ready-for-review' (for save)"),
        summary: z.string().optional().describe("Rich summary of the session: what was discussed, decided, built. Be thorough — this is the handoff note to the next agent. (required for save)"),
        next_steps: z.array(z.string()).optional().describe("Concrete next steps (for save)"),
        open_questions: z.array(z.string()).optional().describe("Unresolved questions (for save)"),
        relevant_files: z.array(z.string()).optional().describe("Key file paths for context (for save)"),
      },
    },
    async ({ action, label, project, status, summary, next_steps, open_questions, relevant_files }) => {
      if (action === "save") {
        if (!label) return { content: [{ type: "text", text: JSON.stringify({ error: "label is required for save." }) }] };
        if (!summary) return { content: [{ type: "text", text: JSON.stringify({ error: "summary is required for save." }) }] };
        const result = await saveContext({ label, project, status, summary, next_steps, open_questions, relevant_files }, env);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      }
      if (action === "load") {
        if (!label) return { content: [{ type: "text", text: JSON.stringify({ error: "label is required for load." }) }] };
        const result = await loadContext(label, env);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      }
      if (action === "list") {
        const result = await listContexts(env);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      }
      if (action === "clear") {
        if (!label) return { content: [{ type: "text", text: JSON.stringify({ error: "label is required for clear." }) }] };
        const result = await clearContext(label, env);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      }
      return { content: [{ type: "text", text: JSON.stringify({ error: `Unknown action: "${action}".` }) }] };
    }
  );
```

- [ ] **Step 3: Typecheck**

Run: `pnpm run typecheck`
Expected: PASS

- [ ] **Step 4: Commit**

```bash
git add src/mcp.ts
git commit -m "feat: add manage_quick_context MCP tool"
```

---

## Chunk 3: Update docs

### Task 4: Update CLAUDE.md

**Files:**
- Modify: `CLAUDE.md`

- [ ] **Step 1: Update tool count in two places**

- Structure section: `src/mcp.ts` line → change "17 tools" to "18 tools"
- MCP Tools header: `## MCP Tools (17)` → `## MCP Tools (18)`

- [ ] **Step 2: Add `src/context.ts` to Structure section**

After the `src/env.ts` line, add:

```
- `src/context.ts` — ephemeral session context (KV read/write, quick handoff)
```

- [ ] **Step 3: Add quick-context to MCP Tools list**

In the MCP Tools section, add under Utilities:

```
Utilities: get_stats, set_setting (timezone, ai_provider), manage_quick_context
```

- [ ] **Step 4: Add quick-context to Key Patterns**

Add a bullet:

```
- Quick-context: ephemeral session handoff via `BRAIN_KV` (prefix `CTX:`, 24h TTL). Not persisted to DB — agent writes on sync, loads on init.
```

- [ ] **Step 5: Fix Commands section — replace `npm` with `pnpm`**

```
- `pnpm run dev` — local dev
- `pnpm run deploy` — deploy to Cloudflare
- `pnpm run typecheck` — tsc --noEmit
```

- [ ] **Step 6: Commit**

```bash
git add CLAUDE.md
git commit -m "docs: add quick-context to CLAUDE.md"
```

---

## Chunk 4: Deploy and verify

### Task 5: Deploy and smoke test

- [ ] **Step 1: Deploy**

Run: `pnpm run deploy`
Expected: Successful deploy. The `BRAIN_KV` binding resolves to the same KV namespace (same ID).

- [ ] **Step 2: Smoke test — save a context**

Use the MCP tool via a client to call:
```json
{ "action": "save", "label": "test-deploy", "summary": "Smoke test after deploy.", "project": "mcp-brain" }
```
Expected: `{ "ok": true, "label": "test-deploy" }`

- [ ] **Step 3: Smoke test — list contexts**

```json
{ "action": "list" }
```
Expected: Shows the `test-deploy` context.

- [ ] **Step 4: Smoke test — load context**

```json
{ "action": "load", "label": "test-deploy" }
```
Expected: Returns the full context object.

- [ ] **Step 5: Smoke test — clear context**

```json
{ "action": "clear", "label": "test-deploy" }
```
Expected: `{ "ok": true, "label": "test-deploy" }`

- [ ] **Step 6: Verify existing settings still work**

Call `get_stats` or `search_nodes` to confirm the KV-cached settings (timezone, ai_provider) still resolve correctly after the binding rename.

- [ ] **Step 7: Commit any final adjustments, tag deploy**

```bash
git add -A && git commit -m "chore: post-deploy verification"
```
