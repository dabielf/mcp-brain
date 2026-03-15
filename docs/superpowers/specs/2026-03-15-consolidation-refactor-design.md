# Consolidation Refactor — Design Spec

## Problem

The consolidation pipeline has redundancy between `stepConsolidate` (anchor enrichment on nodes) and `stepContexts` (living summaries in mb_contexts). Both look at recent nodes and ask an LLM to synthesize — one updates node metadata, the other proposes context updates. With the context system in place, anchors are obsolete.

Additionally, `stepContexts` doesn't explicitly leverage insights — they may or may not be found by semantic search. Insights are distilled knowledge and should systematically feed into contexts.

## Design

### Pipeline Simplification

**Before:** stepScore → stepInsights → stepConsolidate → stepContexts (+ proposals)
**After:** stepScore → stepInsights → stepContexts (+ proposals)

`stepConsolidate` is removed entirely. Its role (synthesizing information about people, projects, resources) is absorbed by `stepContexts` through the context system.

### stepContexts Refactored — Dual Source Strategy

For each thematic/personal context:

#### Source 1: Insights by Tags (deterministic, never missed)
- Query: all `thought` nodes tagged `insight` created since the context's `updatedAt`
- **Tag extraction from context name:** `const tag = name.includes(':') ? name.split(':')[1] : null`
  - `project:openbrain` → tag `openbrain`
  - `person:olivia` → tag `olivia`
  - `personal` → tag is `null` → **skip Source 1, rely only on Source 2**
  - Contexts without a colon (e.g., agent-created) → same, skip Source 1
- Match condition: the insight shares at least one tag matching the extracted tag name
- This is a direct DB query on `mb_node_tags` (indexed on `tag_name`), not semantic search
- **Note:** Insights created from untagged source nodes may only have `insight` + `consolidation` tags — these are caught by Source 2 (semantic search) as a safety net

#### Source 2: Raw Nodes by Semantic Search (discovery)
- Same as current: cosine distance < 0.5 from the context's embedding
- Excludes insights (already captured in Source 1) to avoid duplicates
- Catches thoughts, actions, resources, goals that are semantically related

#### Parallelization
- Both sources queried in `Promise.all` per context
- All contexts queried in `Promise.all` (existing pattern)

#### LLM Prompt Structure
```
## Key Insights (distilled knowledge — high weight)
- [insight] ...

## Recent Activity (raw notes — supporting context)
- [thought] ...
- [action] ...
```

Insights are presented first to signal higher importance to the LLM.

#### Output
Same as current: suggestions appended to `pending_updates` on the context. Agent reviews with user.

### Auto-Context Creation

#### Person Nodes
- **Trigger:** In the `create_node` MCP handler in `mcp.ts`, after `createNode()` succeeds, type is `person`, `result.created === true`, AND `metadata.is_user !== true`
- **Guard:** `is_user` person node is the user themselves — already represented by the `personal` context. Must NOT get a `person:` context.
- **Action:** Create a context `person:{name}` with `contextType: "thematic"`
- **Initial content:** Minimal Markdown scaffold:
  ```markdown
  # {Name}

  {role or context from metadata, or "Nouvelle personne ajoutée."}
  ```
- **Enrichment:** The consolidation fills it in over time via `stepContexts`

#### Project Nodes
- **Trigger:** Same location, when type is `project` and `result.created === true`
- **Action:** Create a context `project:{name}` with `contextType: "thematic"`
- **Initial content:** Similar Markdown scaffold from the project's description metadata

#### Context Name Normalization
- Derived from `metadata.name`: lowercase, trimmed, spaces replaced with hyphens
- Examples: "Marie-Jo" → `person:marie-jo`, "OpenBrain" → `project:openbrain`

#### Edge Cases
- If a context with that name already exists, skip creation (idempotent)
- The context creation is fire-and-forget (`.catch(() => {})`) — node creation shouldn't fail because of context creation failure
- Deduped nodes (`result.created === false`) don't trigger context creation

### Facet Cleanup Migration

#### What
A one-time migration that clears synthesized facets on person nodes that have an associated context.

#### Fields to Clear
On person nodes: `identité`, `préférences`, `projets`, `relations` → set to `null`

#### Fields to Keep
Raw data: `name`, `email`, `phone`, `is_user`, `role`, `context`, `date_of_birth`, and any other non-synthesized fields.

#### Scope
In practice, only the `is_user` person node has synthesized facets (the consolidation only enriched anchor nodes, and `is_user` was the primary person anchor). Non-user persons don't have these fields populated. So this migration effectively touches a single node.

#### Guard
Setting `facets_cleaned` in mb_settings, checked before running. One-time only.

#### Schema Cleanup
Remove `identité`, `préférences`, `projets`, `relations` from the person schema in `src/core-types.ts`. These fields are no longer populated by the pipeline — contexts replace them. Keeping them in the schema would invite future confusion.

### What's NOT Changing

- **stepScore** — unchanged, still scores importance on unscored nodes
- **stepInsights** — unchanged, still detects cross-cutting patterns and creates insight nodes
- **Context proposals** — unchanged, still detects uncovered tag clusters
- **Pipeline trigger** — still hourly cron + manual `trigger_consolidation`
- **Concurrency lock** — same 5-minute TTL via `consolidation_lock` setting

## Additional Cleanup

- **`trigger_consolidation` tool description** in `mcp.ts` — update to reflect removed stepConsolidate
- **`consolidateNode` standalone function** in `nodes.ts` — remove (dead code after stepConsolidate removal)
- **`CONSOLIDATION_THRESHOLD` and `MAX_ANCHORS_PER_RUN` constants** in `consolidation.ts` — remove (only used by stepConsolidate)
- **Pipeline return type** — `runConsolidationPipeline` no longer returns `step2b`. Update return shape and KV history format.

## Files Affected

- `src/consolidation.ts` — remove `stepConsolidate` + constants, refactor `stepContexts` with dual source
- `src/mcp.ts` — add auto-context creation in `create_node` handler, update `trigger_consolidation` description
- `src/contexts.ts` — add facet cleanup migration function
- `src/nodes.ts` — remove `consolidateNode` standalone function
- `src/core-types.ts` — remove facet fields from person schema
- `CLAUDE.md` — update pipeline description, remove anchor references
