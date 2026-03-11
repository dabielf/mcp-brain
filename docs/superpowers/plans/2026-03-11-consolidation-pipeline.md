# Consolidation Pipeline + Gemini Integration — Implementation Plan

> **For agentic workers:** REQUIRED: Use superpowers:subagent-driven-development (if subagents available) or superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a consolidation pipeline that auto-maintains profile nodes, detects cross-cutting insights, scores node importance, and supports swappable AI providers (Workers AI / Gemini).

**Architecture:** Hourly cron runs a 3-step pipeline (score → insights → profiles). AI calls routed through a `callLLM()` abstraction that reads provider config from settings. Profile nodes bypass dedup for direct upsert. New `pipeline_processed_at` column tracks what's been consumed.

**Tech Stack:** Cloudflare Workers, Drizzle ORM, Supabase Postgres, Gemini REST API, Workers AI BGE-M3

**Spec:** `docs/superpowers/specs/2026-03-11-consolidation-pipeline-design.md`

**No test framework** in this project. Verification = `pnpm run typecheck` + deploy + manual MCP tool testing.

---

## Task 1: AI Provider Abstraction (`src/ai.ts`)

**Files:**
- Modify: `src/ai.ts`
- Modify: `src/env.ts`

- [ ] **Step 1: Add `GEMINI_API_KEY` to Env interface**

In `src/env.ts`, add optional `GEMINI_API_KEY`:
```ts
export interface Env {
  AI: Ai;
  SUPABASE_DB_URL: string;
  BRAIN_API_KEY: string;
  GEMINI_API_KEY?: string;  // Optional — only needed when ai_provider = "gemini"
  OAUTH_KV: KVNamespace;
  OAUTH_PROVIDER: import("@cloudflare/workers-oauth-provider").OAuthHelpers;
}
```

- [ ] **Step 2: Add `callLLM()` function to `src/ai.ts`**

Add imports for `getSetting`, `Env`, and `Database`. Add the provider-routing function:

```ts
import { getSetting } from "./settings.js";
import type { Database } from "./database.js";

type LLMMessage = { role: "system" | "user"; content: string };

export async function callLLM(
  messages: LLMMessage[],
  maxTokens: number,
  env: Env,
  db: Database
): Promise<string> {
  const provider = (await getSetting<string>("ai_provider", db, env)) ?? "workers-ai";

  if (provider === "gemini") {
    return callGemini(messages, maxTokens, env);
  }
  return callWorkersAI(messages, maxTokens, env);
}
```

Note: `callLLM` needs `db` param because `getSetting` reads from DB/KV. This is different from `embed()` which doesn't need settings.

- [ ] **Step 3: Implement `callWorkersAI()` (extract from existing pattern)**

```ts
async function callWorkersAI(messages: LLMMessage[], maxTokens: number, env: Env): Promise<string> {
  // Use QWQ-32B as default (matches existing consolidation/synthesis calls)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const response = await env.AI.run("@cf/qwen/qwq-32b" as any, {
    messages,
    max_tokens: maxTokens,
  });
  return extractAiText(response);
}
```

- [ ] **Step 4: Implement `callGemini()`**

```ts
async function callGemini(messages: LLMMessage[], maxTokens: number, env: Env): Promise<string> {
  if (!env.GEMINI_API_KEY) {
    throw new Error("GEMINI_API_KEY not configured. Set it via `wrangler secret put GEMINI_API_KEY`.");
  }

  // Convert messages to Gemini format
  const systemInstruction = messages.find(m => m.role === "system");
  const contents = messages
    .filter(m => m.role !== "system")
    .map(m => ({ role: m.role === "user" ? "user" : "model", parts: [{ text: m.content }] }));

  const body: Record<string, unknown> = {
    contents,
    generationConfig: { maxOutputTokens: maxTokens },
  };
  if (systemInstruction) {
    body.systemInstruction = { parts: [{ text: systemInstruction.content }] };
  }

  // TODO: verify exact model ID for Gemini 3.1 Flash Lite at implementation time
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash-lite:generateContent?key=${env.GEMINI_API_KEY}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }
  );

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Gemini API error ${res.status}: ${err}`);
  }

  const data = (await res.json()) as {
    candidates?: { content?: { parts?: { text?: string }[] } }[];
  };
  const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) throw new Error("Gemini returned no content");
  return text;
}
```

**IMPORTANT:** The model ID `gemini-2.0-flash-lite` is a placeholder. Before implementing, look up the correct model ID for Gemini 3.1 Flash Lite on the Google AI docs. The user specifically does NOT want 2.0 Flash Lite.

- [ ] **Step 5: Add `callLLMForDedup()` — lighter wrapper for dedup calls**

Dedup uses GPT-OSS-20B on Workers AI (fast, simple yes/no). When on Gemini, it should also use `callLLM()`:

```ts
export async function callLLMForDedup(
  messages: LLMMessage[],
  maxTokens: number,
  env: Env,
  db: Database
): Promise<string> {
  const provider = (await getSetting<string>("ai_provider", db, env)) ?? "workers-ai";

  if (provider === "gemini") {
    return callGemini(messages, maxTokens, env);
  }

  // Workers AI: use GPT-OSS-20B for dedup (lighter than QWQ-32B)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const response = await env.AI.run("@cf/openai/gpt-oss-20b" as any, {
    messages,
    max_tokens: maxTokens,
  });
  return extractAiText(response);
}
```

- [ ] **Step 6: Clean up dead code in `src/ai.ts`**

`synthesizeConnections()` is dead code — it's defined but not imported or called anywhere in the codebase. Remove it entirely. Also refactor `consolidateNode()` in `src/nodes.ts` (line ~763) to use `callLLM()` instead of direct `env.AI.run("@cf/qwen/qwq-32b")` — add `db` parameter threading (it's already available in the function scope from the existing params passed through the call chain). This keeps all LLM calls routing through the provider abstraction.

- [ ] **Step 7: Run typecheck**

Run: `pnpm run typecheck`
Expected: PASS (may have errors in files that import `synthesizeConnections` — fix call sites)

- [ ] **Step 8: Commit**

```bash
git add src/ai.ts src/env.ts
git commit -m "feat: add callLLM() provider abstraction for Workers AI / Gemini swap"
```

---

## Task 2: Refactor dedup.ts to use `callLLMForDedup()`

**Files:**
- Modify: `src/dedup.ts`

- [ ] **Step 1: Update dedup LLM calls**

In `src/dedup.ts`, replace all 3 direct `env.AI.run("@cf/openai/gpt-oss-20b")` calls with `callLLMForDedup()`.

There are 3 call sites:
1. `resolveNodeType` (line ~52) — LLM dedup for node types
2. `resolveNode` (line ~165) — LLM dedup for nodes
3. `resolveTag` (line ~250) — LLM dedup for tags

All 3 functions already have `db: Database` as a parameter — no signature changes needed. Just replace the internal calls:

```ts
// Before:
const response = await env.AI.run("@cf/openai/gpt-oss-20b" as any, { messages, max_tokens: 64 });
// ... extractAiText(response) ...
const raw = extractAiText(response);
```
With:
```ts
// After:
const raw = await callLLMForDedup(messages, 64, env, db);
```

Import `callLLMForDedup` from `"./ai.js"`.

- [ ] **Step 2: Run typecheck**

Run: `pnpm run typecheck`
Expected: PASS

- [ ] **Step 3: Commit**

```bash
git add src/dedup.ts
git commit -m "refactor: route dedup LLM calls through callLLM() abstraction"
```

---

## Task 3: Schema Changes

**Files:**
- Modify: `src/schema.ts`

- [ ] **Step 1: Add `importance` and `pipeline_processed_at` to schema**

In `src/schema.ts`, add to the `nodes` table definition:

```ts
importance: real("importance"),
pipelineProcessedAt: timestamp("pipeline_processed_at", { withTimezone: true }),
```

Add after `consolidatedAt` (line 28).

- [ ] **Step 2: Run typecheck**

Run: `pnpm run typecheck`
Expected: PASS

- [ ] **Step 3: Run SQL migration on Supabase**

Execute directly via Supabase SQL editor or postgres.js connection (drizzle-kit push doesn't work with Supabase pooler):

```sql
ALTER TABLE mb_nodes ADD COLUMN importance real;
ALTER TABLE mb_nodes ADD COLUMN pipeline_processed_at timestamptz;
```

- [ ] **Step 4: Clean up dead `auto_consolidate_types` setting**

```sql
DELETE FROM mb_settings WHERE key = 'auto_consolidate_types';
```

- [ ] **Step 5: Commit**

```bash
git add src/schema.ts
git commit -m "feat: add importance and pipeline_processed_at columns to mb_nodes"
```

---

## Task 4: Consolidation Pipeline (`src/consolidation.ts`)

**Files:**
- Create: `src/consolidation.ts`

This is the core new file. Three exported functions (one per step) + an orchestrator.

- [ ] **Step 1: Create `src/consolidation.ts` with imports and types**

```ts
import { eq, sql, isNull, and, inArray } from "drizzle-orm";
import type { Env } from "./env.js";
import type { Database } from "./database.js";
import { nodes, nodeTypes, nodeTags, tags as tagsTable } from "./schema.js";
import { callLLM, embed, cleanJsonResponse } from "./ai.js";
import { getSetting, setSetting } from "./settings.js";
import { buildEmbedText, getPrimaryField } from "./validation.js";
```

- [ ] **Step 2: Implement `stepScore()` — importance scoring**

```ts
export async function stepScore(db: Database, env: Env): Promise<{ scored: number }> {
  const unscored = await db
    .select({
      id: nodes.id,
      type: nodes.type,
      metadata: nodes.metadata,
    })
    .from(nodes)
    .where(isNull(nodes.importance))
    .orderBy(sql`${nodes.createdAt} DESC`)
    .limit(100);

  if (unscored.length === 0) return { scored: 0 };

  // Fetch tags for all nodes
  const nodeIds = unscored.map(n => n.id);
  const tagRows = await db
    .select({ nodeId: nodeTags.nodeId, tagName: nodeTags.tagName })
    .from(nodeTags)
    .where(inArray(nodeTags.nodeId, nodeIds));
  const tagsByNode = new Map<string, string[]>();
  for (const r of tagRows) {
    const arr = tagsByNode.get(r.nodeId) ?? [];
    arr.push(r.tagName);
    tagsByNode.set(r.nodeId, arr);
  }

  // Batch by groups of 20
  let scored = 0;
  for (let i = 0; i < unscored.length; i += 20) {
    const batch = unscored.slice(i, i + 20);
    const nodeList = batch.map((n, idx) => {
      const meta = n.metadata as Record<string, unknown>;
      const nodeTags = tagsByNode.get(n.id) ?? [];
      return `[${idx + 1}] type=${n.type} tags=[${nodeTags.join(",")}] ${JSON.stringify(meta)}`;
    }).join("\n");

    const raw = await callLLM([
      {
        role: "system",
        content: `Score each node's lasting importance to the user on a 0.0-1.0 scale.

Guidelines:
- 0.9+: identity, values, life decisions, core relationships
- 0.7-0.9: active projects, close relationships, skills, recurring themes
- 0.4-0.7: ideas, bookmarks, one-off tasks, useful references
- 0.0-0.4: ephemeral notes, temporary details, outdated info

Return JSON only: {"scores": [{"index": 1, "score": 0.85}, ...]}
Include ALL nodes. One score per node.`,
      },
      { role: "user", content: nodeList },
    ], 2048, env, db);

    try {
      const cleaned = cleanJsonResponse(raw);
      const parsed = JSON.parse(cleaned) as { scores?: { index: number; score: number }[] };
      for (const s of parsed.scores ?? []) {
        const node = batch[s.index - 1];
        if (node && typeof s.score === "number" && s.score >= 0 && s.score <= 1) {
          await db.update(nodes).set({ importance: s.score }).where(eq(nodes.id, node.id));
          scored++;
        }
      }
    } catch (e) {
      console.error("stepScore parse error:", e);
    }
  }

  return { scored };
}
```

- [ ] **Step 3: Implement `stepInsights()` — cross-cutting pattern detection**

```ts
export async function stepInsights(db: Database, env: Env): Promise<{ insights_created: number }> {
  const unprocessed = await db
    .select({
      id: nodes.id,
      type: nodes.type,
      metadata: nodes.metadata,
    })
    .from(nodes)
    .where(isNull(nodes.pipelineProcessedAt))
    .orderBy(sql`${nodes.createdAt} DESC`)
    .limit(100);

  if (unprocessed.length < 3) return { insights_created: 0 };

  // Get type schemas for embed text building
  const types = [...new Set(unprocessed.map(n => n.type))];
  const typeRows = await db
    .select({ name: nodeTypes.name, schema: nodeTypes.schema })
    .from(nodeTypes)
    .where(inArray(nodeTypes.name, types));
  const typeSchemas = Object.fromEntries(typeRows.map(t => [t.name, t.schema as Record<string, unknown>]));

  const nodeList = unprocessed.map((n, idx) => {
    const schema = typeSchemas[n.type] ?? {};
    const text = buildEmbedText(n.type, n.metadata as Record<string, unknown>, schema);
    return `[${idx + 1}] (${n.type}) ${text}`;
  }).join("\n");

  const raw = await callLLM([
    {
      role: "system",
      content: `You analyze a personal knowledge graph for cross-cutting patterns.
Given recent nodes, identify 0-5 meaningful patterns, themes, or insights that emerge across multiple nodes.

Rules:
- Only report patterns supported by 2+ nodes
- Focus on WHY patterns matter to the user, not just WHAT they contain
- Skip trivial observations ("user saves bookmarks")
- Write in the same language as the nodes
- Return JSON only: {"insights": [{"content": "the insight", "source_indices": [1, 3, 7]}]}
- Return {"insights": []} if no meaningful patterns found`,
    },
    { role: "user", content: nodeList },
  ], 4096, env, db);

  let created = 0;
  try {
    const cleaned = cleanJsonResponse(raw);
    const parsed = JSON.parse(cleaned) as {
      insights?: { content: string; source_indices: number[] }[];
    };

    for (const insight of parsed.insights ?? []) {
      const sourceIds = insight.source_indices
        .map(i => unprocessed[i - 1]?.id)
        .filter((id): id is string => !!id);

      if (!insight.content || sourceIds.length < 2) continue;

      // Create thought node for the insight
      const id = crypto.randomUUID();
      const vector = await embed(`insight: ${insight.content}`, env);
      await db.insert(nodes).values({
        id,
        type: "thought",
        metadata: { content: insight.content, source_ids: sourceIds, derived: true },
        createdAt: new Date(),
        embedding: vector,
      });

      // Tag it
      for (const tagName of ["insight", "consolidation"]) {
        // Ensure tag exists
        const [existing] = await db.select({ name: tagsTable.name }).from(tagsTable).where(eq(tagsTable.name, tagName));
        if (!existing) {
          const tagVector = await embed(tagName, env);
          await db.insert(tagsTable).values({ name: tagName, createdAt: new Date(), embedding: tagVector }).onConflictDoNothing();
        }
        await db.insert(nodeTags).values({ nodeId: id, tagName }).onConflictDoNothing();
      }

      created++;
    }
  } catch (e) {
    console.error("stepInsights parse error:", e);
  }

  // Mark nodes as processed for insights (prevents duplicate insights on retry)
  if (unprocessed.length > 0) {
    await db.update(nodes).set({
      pipelineProcessedAt: new Date(),
    }).where(inArray(nodes.id, unprocessed.map(n => n.id)));
  }

  return { insights_created: created };
}
```

- [ ] **Step 4: Implement `stepProfiles()` — profile synthesis**

Note: `pipeline_processed_at` is now set in `stepInsights`, so `stepProfiles` queries differently — it looks for nodes updated since the last profile consolidation, not `pipeline_processed_at IS NULL`.

```ts
const PROFILE_FACETS = ["identité", "préférences", "projets", "relations"] as const;

export async function stepProfiles(db: Database, env: Env): Promise<{ profiles_updated: string[] }> {
  // Get nodes processed in THIS pipeline run (just marked by stepInsights)
  // plus any recent insights created by stepInsights
  const tenMinAgo = new Date(Date.now() - 10 * 60 * 1000);
  const recentlyProcessed = await db
    .select({
      id: nodes.id,
      type: nodes.type,
      metadata: nodes.metadata,
    })
    .from(nodes)
    .where(sql`${nodes.pipelineProcessedAt} >= ${tenMinAgo.toISOString()}::timestamptz`)
    .orderBy(sql`${nodes.createdAt} DESC`)
    .limit(100);

  if (recentlyProcessed.length === 0) return { profiles_updated: [] };
  const unprocessed = recentlyProcessed;

  // Load existing profiles
  const existingProfiles = await db
    .select({ id: nodes.id, metadata: nodes.metadata })
    .from(nodes)
    .where(eq(nodes.type, "profile"));

  const profilesByFacet = new Map<string, { id: string; content: string }>();
  for (const p of existingProfiles) {
    const meta = p.metadata as Record<string, unknown>;
    const facet = String(meta.facet ?? "");
    profilesByFacet.set(facet, { id: p.id, content: String(meta.content ?? "") });
  }

  // Get type schemas
  const types = [...new Set(unprocessed.map(n => n.type))];
  const typeRows = await db
    .select({ name: nodeTypes.name, schema: nodeTypes.schema })
    .from(nodeTypes)
    .where(inArray(nodeTypes.name, types));
  const typeSchemas = Object.fromEntries(typeRows.map(t => [t.name, t.schema as Record<string, unknown>]));

  const nodeList = unprocessed.map((n, idx) => {
    const schema = typeSchemas[n.type] ?? {};
    const text = buildEmbedText(n.type, n.metadata as Record<string, unknown>, schema);
    return `[${idx + 1}] (${n.type}) ${text}`;
  }).join("\n");

  const profilesContext = PROFILE_FACETS.map(f => {
    const existing = profilesByFacet.get(f);
    return `- ${f}: ${existing ? existing.content : "[vide]"}`;
  }).join("\n");

  const raw = await callLLM([
    {
      role: "system",
      content: `You maintain profile syntheses for a personal knowledge graph.
Given new nodes and existing profiles, update only the profiles that have genuinely new information.

Profiles to maintain:
${profilesContext}

Rules:
- Only update profiles where new nodes add real information
- Preserve existing content, integrate new facts naturally
- Write coherent prose, not bullet lists
- Write in the same language as the nodes (French if mixed)
- Return JSON only: {"profiles": {"identité": "updated content...", "projets": "updated content..."}, "unchanged": ["préférences", "relations"]}
- The "unchanged" array lists profiles with nothing new to add`,
    },
    { role: "user", content: `New nodes to integrate:\n${nodeList}` },
  ], 4096, env, db);

  const updated: string[] = [];
  try {
    const cleaned = cleanJsonResponse(raw);
    const parsed = JSON.parse(cleaned) as {
      profiles?: Record<string, string>;
      unchanged?: string[];
    };

    for (const [facet, content] of Object.entries(parsed.profiles ?? {})) {
      if (!PROFILE_FACETS.includes(facet as typeof PROFILE_FACETS[number])) continue;
      if (!content) continue;

      const existing = profilesByFacet.get(facet);
      const now = new Date().toISOString();
      const meta = {
        facet,
        content,
        source_count: unprocessed.length,
        last_consolidation: now,
      };

      if (existing) {
        // Update existing profile
        const vector = await embed(`profile ${facet}: ${content}`, env);
        await db.update(nodes).set({
          metadata: meta,
          embedding: vector,
        }).where(eq(nodes.id, existing.id));
      } else {
        // Create new profile node (bypass dedup)
        const id = crypto.randomUUID();
        const vector = await embed(`profile ${facet}: ${content}`, env);
        await db.insert(nodes).values({
          id,
          type: "profile",
          metadata: meta,
          createdAt: new Date(),
          embedding: vector,
        });
      }
      updated.push(facet);
    }
  } catch (e) {
    console.error("stepProfiles parse error:", e);
  }

  // No need to mark pipeline_processed_at here — already done by stepInsights

  return { profiles_updated: updated };
}
```

- [ ] **Step 5: Implement `runConsolidationPipeline()` — orchestrator with lock**

```ts
export async function runConsolidationPipeline(db: Database, env: Env): Promise<{
  skipped: boolean;
  step1?: { scored: number };
  step2a?: { insights_created: number };
  step2b?: { profiles_updated: string[] };
  ms: number;
}> {
  const t0 = Date.now();

  // Concurrency lock
  const lockTime = await getSetting<string>("consolidation_lock", db, env);
  if (lockTime) {
    const lockAge = Date.now() - new Date(lockTime).getTime();
    if (lockAge < 5 * 60 * 1000) { // 5 min
      console.log(JSON.stringify({ event: "pipeline", skipped: true, reason: "locked", lock_age_ms: lockAge }));
      return { skipped: true, ms: Date.now() - t0 };
    }
  }

  await setSetting("consolidation_lock", new Date().toISOString(), db, env);

  try {
    // Step 1: Score
    const step1 = await stepScore(db, env);
    console.log(JSON.stringify({ event: "pipeline", step: "score", ...step1 }));

    // Step 2a: Insights
    const step2a = await stepInsights(db, env);
    console.log(JSON.stringify({ event: "pipeline", step: "insights", ...step2a }));

    // Step 2b: Profiles
    const step2b = await stepProfiles(db, env);
    console.log(JSON.stringify({ event: "pipeline", step: "profiles", ...step2b }));

    return { skipped: false, step1, step2a, step2b, ms: Date.now() - t0 };
  } finally {
    // Release lock
    await setSetting("consolidation_lock", "", db, env);
  }
}
```

- [ ] **Step 6: Run typecheck**

Run: `pnpm run typecheck`
Expected: May fail if `profile` type doesn't exist yet in DB, but TypeScript types should be fine.

- [ ] **Step 7: Commit**

```bash
git add src/consolidation.ts
git commit -m "feat: add consolidation pipeline (score, insights, profiles)"
```

---

## Task 5: Update `search_nodes` and MCP tools

**Files:**
- Modify: `src/nodes.ts`
- Modify: `src/mcp.ts`

- [ ] **Step 1: Add `importance` to search results in `hydrateResults()`**

In `src/nodes.ts`, update the `SearchResult` type (line ~63) to include `importance`:

```ts
type SearchResult = {
  id: string;
  type: string;
  metadata: Record<string, unknown>;
  tags: string[];
  created_at: string;
  score: number;
  importance: number | null;  // ADD THIS
  access_count: number;
  last_accessed: string | null;
  links: { id: string; type: string; label: string | null; summary: string; score: number }[];
};
```

Update `selectFields` (line ~212) to include `importance: nodes.importance`.

Update `hydrateResults`:
- Add `importance: number | null` to the rows parameter type (line ~76)
- Add `importance: r.importance ?? null` to the returned object (line ~144)

**IMPORTANT:** Also add `nodes.importance` to ALL 3 `groupBy` clauses in `searchNodes()` (paths A, B, C — lines ~231, ~259, ~285). Without this, Postgres will error on queries using `innerJoin` + `groupBy`.

- [ ] **Step 2: Add `minImportance` param to `searchNodes()`**

Add `minImportance: number | null` param to `searchNodes()` function signature.

When `minImportance` is not null, add to conditions:
```ts
if (minImportance !== null) {
  conditions.push(sql`${nodes.importance} >= ${minImportance}`);
}
```

- [ ] **Step 3: Update blended score to include importance**

In the relevance path (Path C, line ~300), update the blended score:

```ts
const scored = rows.map(r => {
  // ... existing recency/strength calc ...
  const imp = r.importance ?? 0.5; // neutral default for unscored
  return { ...r, score: 0.8 * r.cosineScore + 0.1 * strength + 0.1 * imp };
});
```

- [ ] **Step 4: Update `search_nodes` tool in `mcp.ts`**

Add `min_importance` param to the input schema:
```ts
min_importance: z.coerce.number().min(0).max(1).optional().describe("Filter nodes below this importance score (0.0-1.0)"),
```

Update the tool handler call — `searchNodes` now has 10 positional params. Full call:
```ts
const result = await searchNodes(
  query ?? null, type ?? null, tags ?? null, limit,
  include_links, sort, since ?? null, min_importance ?? null,
  db, env
);
```
Note: `minImportance` goes BEFORE `db, env` (after `since`).

- [ ] **Step 5: Rename `consolidate_node` → `trigger_consolidation` in `mcp.ts`**

Replace the `consolidate_node` tool registration (lines 222-234) with:

```ts
server.registerTool(
  "trigger_consolidation",
  {
    description: "Manually trigger the consolidation pipeline — scores node importance, detects cross-cutting insights, and updates profile syntheses. Use when the user asks to 'consolidate', 'update my profile', 'run consolidation', or at end of a productive session. Normally runs hourly via cron.",
  },
  async () => {
    const { runConsolidationPipeline } = await import("./consolidation.js");
    const result = await runConsolidationPipeline(db, env);
    return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
  }
);
```

Remove `consolidateNode` from the import line (line 6). Keep the function in `nodes.ts` but don't export it from mcp.

- [ ] **Step 6: Expand `set_setting` to accept `ai_provider`**

Update the tool (line ~256):
```ts
key: z.enum(["timezone", "ai_provider"]).describe("Setting key to update"),
value: z.string().describe("Setting value"),
```

Update the handler:
```ts
if (key === "ai_provider") {
  if (!["workers-ai", "gemini"].includes(value)) {
    return { content: [{ type: "text", text: JSON.stringify({ error: `Invalid provider: "${value}". Use "workers-ai" or "gemini".` }) }] };
  }
  await setSetting("ai_provider", value, db, env);
  return { content: [{ type: "text", text: JSON.stringify({ ok: true, key: "ai_provider", value }) }] };
}
```

Update the tool description to mention `ai_provider`.

- [ ] **Step 7: Run typecheck**

Run: `pnpm run typecheck`
Expected: PASS

- [ ] **Step 8: Commit**

```bash
git add src/nodes.ts src/mcp.ts
git commit -m "feat: enrich search with importance, rename consolidate_node to trigger_consolidation"
```

---

## Task 6: Wire up cron + cleanup

**Files:**
- Modify: `src/index.ts`
- Delete: `src/cron.ts`

- [ ] **Step 1: Update `src/index.ts` to use new pipeline**

Replace:
```ts
import { runConsolidationCron } from "./cron.js";
```
With:
```ts
import { runConsolidationPipeline } from "./consolidation.js";
```

Update the scheduled handler:
```ts
async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
  const db = createDb(env.SUPABASE_DB_URL);
  ctx.waitUntil(runConsolidationPipeline(db, env));
},
```

- [ ] **Step 2: Delete `src/cron.ts`**

Remove the file entirely — its logic is replaced by `src/consolidation.ts`.

- [ ] **Step 3: Run typecheck**

Run: `pnpm run typecheck`
Expected: PASS

- [ ] **Step 4: Commit**

```bash
git add src/index.ts && git rm src/cron.ts
git commit -m "feat: replace old consolidation cron with new pipeline"
```

---

## Task 7: Deploy and configure

- [ ] **Step 1: Set Gemini API key as secret**

```bash
wrangler secret put GEMINI_API_KEY
```

(User may have already done this during the brainstorming session)

- [ ] **Step 2: Deploy**

```bash
pnpm run deploy
```

- [ ] **Step 3: Run SQL migration**

Via Supabase SQL editor:
```sql
ALTER TABLE mb_nodes ADD COLUMN importance real;
ALTER TABLE mb_nodes ADD COLUMN pipeline_processed_at timestamptz;
DELETE FROM mb_settings WHERE key = 'auto_consolidate_types';
```

- [ ] **Step 4: Create `profile` node type via MCP**

Use the `create_type` tool:
```json
{
  "name": "profile",
  "description": "Auto-maintained synthesis of user knowledge. Created and updated by consolidation.",
  "schema": {
    "facet": { "type": "string", "required": true, "primary": true },
    "content": { "type": "string", "required": true },
    "source_count": { "type": "number" },
    "last_consolidation": { "type": "string" }
  }
}
```

- [ ] **Step 5: Switch to Gemini for testing**

Use `set_setting`:
```json
{ "key": "ai_provider", "value": "gemini" }
```

- [ ] **Step 6: Trigger manual consolidation**

Use `trigger_consolidation` tool. Verify:
- Nodes get importance scores
- Insights are created (if enough nodes exist)
- Profile nodes are created with facets (identité, préférences, projets, relations)
- Check Cloudflare logs for pipeline output

- [ ] **Step 7: Verify search enrichment**

Use `search_nodes` with `min_importance: 0.7` — should filter low-importance nodes.
Use `search_nodes(query: "who am I")` — should now include profile nodes.

- [ ] **Step 8: Update CLAUDE.md**

Update the project CLAUDE.md to reflect:
- 20 tools (consolidate_node → trigger_consolidation)
- New `profile` type
- `importance` + `pipeline_processed_at` columns
- `ai_provider` setting
- `GEMINI_API_KEY` secret
- `src/consolidation.ts` in structure

- [ ] **Step 9: Commit CLAUDE.md**

```bash
git add CLAUDE.md
git commit -m "docs: update CLAUDE.md with consolidation pipeline changes"
```

---

## Task 8: Monitor and validate (manual, over 2-3 days)

- [ ] **Step 1: Check Gemini costs on Google Cloud console after 24h**
- [ ] **Step 2: Verify cron runs successfully in Cloudflare dashboard logs**
- [ ] **Step 3: Check profile nodes are being updated with new info**
- [ ] **Step 4: Verify init flow — `search_nodes(type: "profile")` returns useful syntheses**
- [ ] **Step 5: If costs are too high, switch back: `set_setting("ai_provider", "workers-ai")`**
