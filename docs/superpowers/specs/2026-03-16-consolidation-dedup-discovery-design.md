# Consolidation: Dedup + Discovery Overhaul — Design Spec

## Problems

### 1. Duplicate pending_updates (critical bug)

`stepContexts` appends new LLM suggestions to `pending_updates` every run without dedup. Two root causes:

- **Same nodes found every run**: The semantic search filters by `nodes.createdAt > ctx.updatedAt`, but `updatedAt` is NOT auto-bumped when only `pendingUpdates` changes (Drizzle has no `$onUpdate` on the column). So the same nodes match every hour.
- **No dedup on append**: Even if the same suggestion is generated twice, it's blindly appended (`[...existing, ...suggestions]`).

Result: 18 identical pending_updates on `project:open-brain-marketing` after a few days.

### 2. Poor context discovery

The context proposal logic (lines 432-520) misses obvious candidates:

- **7-day window too narrow**: `ai-consulting` has 18 nodes and high importance scores, but if fewer than 3 were created in the last 7 days at consolidation time, it's invisible.
- **String containment matching**: Checks if context name contains tag name or vice versa. Brittle — misses semantic relationships (e.g., `ai-consulting` is clearly related to `project:open-brain-marketing` but doesn't match by name).
- **No prioritization**: A tag with 18 high-importance nodes is treated the same as a tag with 3 low-importance nodes.
- **No retry**: If the LLM says "no" once, the tag re-enters the pool next run but with no memory of the previous rejection.
- **Tag kind ignored**: `kind="project"` tags should be strong signals for context creation but aren't weighted differently.

## Design

### Part 1: Fix Dedup

#### 1a. Add `consolidated_at` column on `mb_contexts`

**Note**: `consolidated_at` already exists on `mb_nodes` (used by stepInsights). This is a new column on `mb_contexts` — same name, different table, different purpose. The nodes column tracks per-node processing; the contexts column tracks when the pipeline last evaluated each context.

```sql
ALTER TABLE mb_contexts ADD COLUMN consolidated_at timestamptz;
```

Schema update in `src/schema.ts`:
```typescript
consolidatedAt: timestamp("consolidated_at", { withTimezone: true }),
```

**Usage in stepContexts**: Replace `ctx.updatedAt` with `ctx.consolidatedAt` in the "since" filter for both Source 1 (insights by tags) and Source 2 (semantic search). After processing **every** context evaluated (regardless of whether suggestions were generated), bump `consolidatedAt` to now. This is critical — the current code only writes to contexts that receive suggestions (line 418-421). The new code must do an unconditional batch update.

This cleanly separates "agent updated the content" (`updatedAt`) from "pipeline last looked at this" (`consolidatedAt`).

#### 1c. Cap pending_updates array size

Maximum 10 pending_updates per context. When adding new suggestions, if `existing.length + new.length > 10`, keep the 10 most recent (newest first). This prevents unbounded growth if the agent never reviews a context.

#### 1b. Include existing pending_updates in LLM prompt

Add existing pending_updates to the context block sent to the LLM:

```
### Context: "project:substack" (thematic)
Current: [content truncated to 500 chars]

**Already suggested (DO NOT repeat or rephrase):**
- [existing pending_update 1 content]
- [existing pending_update 2 content]

**Key Insights:** ...
**Recent Activity:** ...
```

The system prompt gains: "If a suggestion is already covered by existing suggestions, skip it. Only propose genuinely new information."

Double protection: `consolidatedAt` prevents same nodes from appearing, AND the LLM knows what's already been suggested.

### Part 2: Scoring-Based Discovery

Replace the current "tags with 3+ nodes in 7 days" approach with a scoring system.

#### 2a. Tag Scoring Formula

For each tag that doesn't already have a matching context:

```
base = (node_count_weight * 0.45) + (importance_weight * 0.30) + (recency_weight * 0.25)
score = base + kind_bonus
```

Where:
- `node_count_weight` = `min(tag_node_count / 20, 1.0)` — normalizes to 0-1, caps at 20 nodes
- `importance_weight` = average importance of the tag's nodes (already 0-1). Use `COALESCE(importance, 0.5)` for unscored nodes so old tags with a mix of scored/unscored nodes aren't penalized.
- `recency_weight` = fraction of nodes created in last 30 days (0-1)
- `kind_bonus` = `0.15` if tag kind is "project", `0.0` otherwise — additive, not weighted. The user explicitly marks tags as projects; that intentional signal deserves strong weight.

**Example — `ai-consulting`:**
- node_count: 18 → `min(18/20, 1) = 0.9`
- avg importance: ~0.78 → `0.78`
- recency (last 30 days): ~15/18 → `0.83`
- kind: "tag" → `0.0`
- **Score: 0.9*0.45 + 0.78*0.30 + 0.83*0.25 + 0 = 0.405 + 0.234 + 0.208 + 0 = 0.85**

An `openbrain` tag with kind="project" would get an additional +0.15.

#### 2b. Context Matching via Embeddings

Replace string containment with embedding similarity:

1. For each candidate tag, get its embedding from `mb_tags.embedding`
2. For each existing context, get its embedding from `mb_contexts.embedding`
3. If `1 - cosineDistance(tag.embedding, context.embedding) > 0.85` → tag is "covered" by that context
4. Only tags with no matching context above the threshold proceed to proposal

Threshold 0.85 is intentionally high — we'd rather propose a duplicate (which the LLM or agent can reject) than miss a legitimate context. `ai-consulting` and `open-brain-marketing` share AI/business semantics but are distinct topics and should get separate contexts.

**Fallback**: If a tag has no embedding (shouldn't happen, but safety), fall back to string containment.

#### 2c. Selection: Top N + Serendipity Slot

From scored & unmatched tags:

1. **Top 3** by score → deterministic proposals (the obvious ones)
2. **1 serendipity slot** → weighted random pick from remaining tags with score > 0.2

The serendipity pick uses scores as weights: `probability(tag) = tag.score / sum(all_remaining_scores)`. Higher scores are more likely but any tag above the floor has a chance.

**Rejection memory**: When the LLM rejects a serendipity candidate (returns empty for that tag), store the tag name in KV (`PROPOSAL_REJECTED:{tag_name}`, TTL 7 days). Rejected tags are excluded from the serendipity pool for that period. This prevents the same low-quality tag from being proposed and rejected repeatedly.

Total: up to 4 proposals per run (3 deterministic + 1 random).

#### 2d. Query Strategy

Single efficient query to get all tag data:

```sql
SELECT
  t.name AS tag_name,
  t.kind,
  t.embedding,
  COUNT(n.id) AS node_count,
  AVG(COALESCE(n.importance, 0.5)) AS avg_importance,
  COUNT(CASE WHEN n.created_at > NOW() - INTERVAL '30 days' THEN 1 END)::float
    / GREATEST(COUNT(n.id), 1) AS recency_ratio
FROM mb_tags t
JOIN mb_node_tags nt ON nt.tag_name = t.name
JOIN mb_nodes n ON n.id = nt.node_id
GROUP BY t.name, t.kind, t.embedding
HAVING COUNT(n.id) >= 3
```

Uses `COALESCE(importance, 0.5)` so unscored nodes (older than stepScore's 100-node limit) don't penalize otherwise strong tags.

Minimum 3 nodes total (not 3 recent nodes) — this is a sanity floor, not a recency filter.

#### 2e. LLM Proposal with Scoring Context

The LLM prompt for proposals now includes the score breakdown:

```
=== TAG: "ai-consulting" (score: 0.76, 18 nodes, avg importance: 0.78) ===
[sample nodes...]
```

This helps the LLM understand why a tag is being proposed and write a more relevant initial context.

The LLM should return source tag names directly in its response (e.g., `"source_tags": ["ai-consulting", "acquisition"]`) rather than relying on brittle string matching to link proposals back to tags.

### Part 3: Minor Fixes

#### 3a. Update `updatedAt` semantics

Clarify that `updatedAt` only changes when content or metadata changes (agent actions), not pipeline operations. Already the case de facto — just document it.

#### 3b. Rebuild init cache after all changes

Currently, `rebuildInitCache` is called at the end of stepContexts only when `contextsUpdated > 0`. **Bug**: `saveContextProposals` writes to KV (`CONTEXT_PROPOSALS` key) but does NOT call `rebuildInitCache`. The init cache (`INIT:cache`) includes `context_proposals`, so new proposals are invisible to `initContext` until the next context mutation triggers a rebuild.

**Fix**: Call `rebuildInitCache` unconditionally at the end of stepContexts — covers both context updates and new proposals. Minor perf cost (one KV write) but guarantees cache freshness.

## Schema Changes

```sql
ALTER TABLE mb_contexts ADD COLUMN consolidated_at timestamptz;
```

Plus Drizzle schema update. One column, no migration script needed — just raw SQL + schema sync.

## Files Affected

- `src/schema.ts` — add `consolidatedAt` to contexts table
- `src/consolidation.ts` — main changes:
  - stepContexts: use `consolidatedAt` for "since" filter, bump after processing
  - stepContexts: include existing pending_updates in LLM prompt
  - Context proposals: replace tag-count-in-7-days with scoring system
  - Context proposals: replace string matching with embedding similarity
  - Context proposals: top 3 + serendipity slot selection
- `src/contexts.ts` — pass `consolidatedAt` through manage_context if needed for updates

## What's NOT Changing

- **stepScore** — unchanged
- **stepInsights** — unchanged
- **stepContexts update logic** (Source 1 insights by tags, Source 2 semantic search) — unchanged, only the "since" filter changes
- **Pipeline trigger** — still hourly cron + manual
- **Concurrency lock** — same
- **Auto-context creation** — unchanged (triggers on person/project node creation)
