# Consolidation Pipeline + Gemini Integration

## Context

Personal info in mcp-brain is stored as scattered nodes ("j'ai 43 ans", "je suis AuDHD", "Olivia et moi depuis 1.5 ans"). At init, searching "who am I" returns 5 disconnected fragments instead of a coherent picture. No importance scoring, no cross-cutting pattern detection, no automatic synthesis.

Inspired by [Google's Always-On Memory Agent](https://github.com/GoogleCloudPlatform/generative-ai/blob/main/gemini/agents/always-on-memory-agent/agent.py) but adapted to mcp-brain's existing architecture (typed nodes, vector search, 3-tier dedup).

## Design Goals

1. **Auto-maintained profile nodes** — coherent syntheses of user knowledge (identity, preferences, projects, relationships), updated by a periodic consolidation pipeline
2. **Cross-cutting insight detection** — patterns emerging from scattered nodes, saved as thought nodes tagged `insight`
3. **Importance scoring** — 0.0-1.0 score on every node, used in search ranking and consolidation prioritization
4. **Gemini integration** — swappable AI provider (Gemini 3.1 Flash Lite vs Workers AI) via a single setting
5. **SaaS-ready** — pipeline steps are isolated functions, ready to migrate to Cloudflare Queues later

## Non-Goals

- Entity extraction (tags + vector search cover 80% of the need for now)
- Per-task AI provider config (one global switch, not per-operation)
- User-facing provider choice in SaaS (infra decision, not user decision)
- Separate `mb_consolidations` table (nodes system is flexible enough)

## Architecture

### AI Provider (simple swap)

Single setting in `mb_settings`:
```
key: "ai_provider"
value: "gemini"   // or "workers-ai"
```

New function in `src/ai.ts`:
```ts
callLLM(messages: Message[], maxTokens: number, env: Env): Promise<string>
```

- Reads `ai_provider` setting, routes to Workers AI or Gemini
- Gemini via REST to `generativelanguage.googleapis.com` (no SDK). Exact model ID TBD — verify current Gemini Flash Lite model name at implementation time
- `GEMINI_API_KEY` as Cloudflare secret (set via `wrangler secret put GEMINI_API_KEY`, no wrangler.jsonc entry needed)
- Embeddings stay on BGE-M3 (Workers AI) regardless of provider
- No fallback — failures are surfaced, not hidden
- All existing LLM calls (`dedup.ts` GPT-OSS-20B, `ai.ts` QWQ-32B, `nodes.ts` QWQ-32B) route through `callLLM()` — single point of control

`set_setting` tool: expand `z.enum(["timezone"])` to `z.enum(["timezone", "ai_provider"])` with validation (must be `"workers-ai"` or `"gemini"`).

To switch: `set_setting("ai_provider", "gemini")`.

### Schema Changes

**`mb_nodes` — new columns:**
```sql
ALTER TABLE mb_nodes ADD COLUMN importance real;
ALTER TABLE mb_nodes ADD COLUMN pipeline_processed_at timestamptz;
```
- `importance` — nullable, 0.0-1.0. Existing nodes get scored by the pipeline.
- `pipeline_processed_at` — tracks when a node was last processed by the consolidation pipeline. Separate from the existing `consolidatedAt` which is used by the per-entity enrichment cron. These are two different concerns: `consolidatedAt` = "this entity was enriched from nearby nodes", `pipeline_processed_at` = "this node was consumed by the insight/profile pipeline".

**New node type `profile`:**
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

Facets: "identité", "préférences", "projets", "relations".

**Profile upsert:** Profile nodes bypass the normal `resolveNode` dedup pipeline (cosine similarity could merge different facets). Instead, direct SQL upsert matching on `type = 'profile' AND metadata->>'facet' = X`. If found → update content, if not → insert.

**Insights** are stored as regular `thought` nodes with tags `insight` + `consolidation` and `source_ids` in metadata.

### Consolidation Pipeline

New file: `src/consolidation.ts`

**Replaces** the existing `src/cron.ts` (per-entity enrichment cron). The old cron called `consolidateNode` per-entity — the new pipeline replaces that with a more capable system. The internal `consolidateNode` function in `nodes.ts` is kept but no longer called by the cron.

Cron trigger: reuse existing `"0 * * * *"` in `wrangler.jsonc`. The `scheduled` handler in `index.ts` calls the new pipeline instead of `runConsolidationCron`.

Each step checks for work before making LLM calls — zero cost when nothing changed.

#### Step 1 — Score

- Query nodes where `importance IS NULL`
- If count = 0 → skip
- Batch by groups of ~20 nodes
- LLM prompt scores each node 0.0-1.0:
  - 0.9+: identity, values, life decisions
  - 0.7-0.9: active projects, relationships, skills
  - 0.4-0.7: ideas, bookmarks, one-off tasks
  - 0.0-0.4: ephemeral notes, temporary details
- Update `importance` column on each node

#### Step 2a — Cross-cutting insights

- Query nodes where `pipeline_processed_at IS NULL`
- If count = 0 → skip
- Send batch to LLM — detect emerging patterns across nodes
- Each pattern → create `thought` node tagged `insight` + `consolidation`, with `source_ids` in metadata
- Max 100 nodes per run

#### Step 2b — Profile synthesis

- Load existing profile nodes (type `profile`)
- Feed profiles + insights from step 2a + unprocessed nodes to LLM
- LLM returns updated profiles (only the ones that changed)
- Upsert profile nodes (direct SQL, bypassing dedup — see Schema section)
- Mark source nodes with `pipeline_processed_at = NOW()`

**Failure handling:**
- Step 1 fails → stop, retry next cron
- Step 2a fails → scores from step 1 are preserved, retry just step 2
- Step 2b fails → insights from step 2a are preserved, retry just step 2b

**Concurrency guard:** store `consolidation_lock` in `mb_settings` with a timestamp. `trigger_consolidation` (manual) and the cron both check the lock — if a run started less than 5 minutes ago, skip. Prevents double-processing.

**Workers time budget:** Cron Triggers allow up to 15 minutes. With max 100 nodes and 3 sequential LLM calls, this is well within budget.

### MCP Tool Changes

**`search_nodes` — enriched:**
- New param: `min_importance: number` (optional, filters below threshold)
- `importance` field returned in results (null if not yet scored)
- Blended score (relevance path): `0.8 * cosine + 0.1 * strength + 0.1 * (importance ?? 0.5)` — null importance defaults to 0.5 (neutral) to avoid penalizing unscored nodes

**`consolidate_node` → `trigger_consolidation`:**
- Renamed. No longer enriches a single node.
- Triggers a manual run of the consolidation pipeline (same logic as cron), respecting the concurrency lock
- Avoids two parallel consolidation paths
- The internal `consolidateNode` function stays in `nodes.ts` but is no longer exposed as an MCP tool

**`create_node` — unchanged.** Importance and consolidation are deferred to the pipeline.

**Tool count stays at 20.** No new tools, just one renamed.

**Cleanup:** the `auto_consolidate_types` setting (used by the old `cron.ts`) is now dead. Remove it from `mb_settings` during migration.

### Cost Estimate (Gemini 3.1 Flash Lite)

Per consolidation run (20 nodes): ~$0.006
Per month (5-10 active runs/day): $0.90 - $1.80
SaaS at 100 users: $90-180/month (viable at $10+/month subscription)

Most cron runs skip (count = 0) → zero LLM cost.

## Files Impacted

**New:**
- `src/consolidation.ts` — pipeline logic (score, insights, profiles)

**Modified:**
- `src/ai.ts` — `callLLM()` with provider routing, refactor existing `synthesizeConnections` to use `callLLM()`
- `src/schema.ts` — `importance` + `pipeline_processed_at` columns on `mb_nodes`
- `src/mcp.ts` — tool rename, `min_importance` param, `importance` in results, `set_setting` accepts `ai_provider`
- `src/nodes.ts` — blended score with importance, `min_importance` filter
- `src/dedup.ts` — refactor LLM calls to use `callLLM()` instead of direct `env.AI.run()`
- `src/index.ts` — scheduled handler calls new pipeline instead of `runConsolidationCron`
- `src/env.ts` — `GEMINI_API_KEY` in Env interface

**Deleted:**
- `src/cron.ts` — replaced by `src/consolidation.ts`

**Untouched:** `validation.ts`, `types.ts`, `auth.ts`, `database.ts`, `wrangler.jsonc` (cron trigger already exists)

## Build Order

1. `ai.ts` — `callLLM()` with provider routing
2. `dedup.ts` — refactor LLM calls to use `callLLM()`
3. `schema.ts` + SQL migration (`importance`, `pipeline_processed_at`)
4. `consolidation.ts` — pipeline logic (score, insights, profiles)
5. `nodes.ts` + `mcp.ts` — search enrichment, tool rename, `set_setting` expansion
6. `index.ts` — scheduled handler swap (remove `cron.ts` import, add `consolidation.ts`)
7. `env.ts` — add `GEMINI_API_KEY`
8. Create `profile` node type via MCP
9. Set `ai_provider` to `"gemini"` via MCP, test end-to-end
10. Monitor costs for a few days, switch back to `"workers-ai"` if needed

## Future Evolution

- **Queues migration (SaaS):** each pipeline step becomes a Queue consumer, cron becomes dispatcher
- **Entity extraction:** add structured entity extraction at consolidation time if tags prove insufficient at scale
- **Re-scoring:** periodic re-evaluation of importance as context evolves
- **Consolidation frequency:** per-user configurable in SaaS
