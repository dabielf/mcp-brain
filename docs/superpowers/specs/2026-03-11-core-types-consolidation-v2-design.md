# Core Types & Consolidation v2

## Problem

Core node types (action, goal, person, thought) are hardcoded throughout the codebase — in the consolidation pipeline, system prompts, playbooks, stats — but stored as user-editable entries in `mb_node_types`. They can be accidentally modified or deleted, breaking the system. Meanwhile, `profile` nodes duplicate information that should live on the source node, the consolidation pipeline only enriches user profiles, and three types (bookmark, book, video) do the same job.

## Solution

1. Declare core types in code with fixed schemas, seed them at startup, protect them from deletion/modification.
2. Consolidate bookmark/book/video into a single `resource` type.
3. Replace `profile` nodes with facet fields on `person` nodes (4 facets: identité, préférences, projets, relations).
4. Add `project` as a core type that auto-creates its tag.
5. Replace `stepProfiles` with a type-agnostic `stepConsolidate` that enriches any node with enough new material around it.

## Core Types Registry

### File: `src/core-types.ts`

Single source of truth for core type definitions. Each entry has a description and schema matching the existing `TypeSchema` format.

```typescript
export const CORE_TYPES = {
  action: {
    description: "Tasks, TODOs, commitments to act on",
    schema: {
      content: { type: "string", required: true, primary: true },
      priority: { type: "enum", values: ["low", "medium", "high"], default: "medium" },
      resolved: { type: "boolean", default: false },
      due_date: { type: "date" },
    },
  },
  goal: {
    description: "Objectives and intentions to work toward",
    schema: {
      content: { type: "string", required: true, primary: true },
      status: { type: "enum", values: ["active", "paused", "completed", "abandoned"], default: "active" },
      pinned_date: { type: "date" },
      target_date: { type: "date" },
    },
  },
  thought: {
    description: "Ideas, decisions, observations, insights",
    schema: {
      content: { type: "string", required: true, primary: true },
    },
  },
  person: {
    description: "People — contacts, collaborators, relationships",
    schema: {
      name: { type: "string", required: true, primary: true },
      role: { type: "string" },
      context: { type: "string" },
      is_user: { type: "boolean", default: false },
      identité: { type: "string" },
      préférences: { type: "string" },
      projets: { type: "string" },
      relations: { type: "string" },
    },
  },
  resource: {
    description: "Links, books, videos, articles — any external reference",
    schema: {
      title: { type: "string", required: true, primary: true },
      url: { type: "string" },
      resource_type: { type: "enum", values: ["link", "book", "video", "article", "podcast", "tool", "other"], default: "link" },
      author: { type: "string" },
    },
  },
  project: {
    description: "Active projects and workstreams",
    schema: {
      name: { type: "string", required: true, primary: true },
      status: { type: "enum", values: ["active", "paused", "completed", "archived"], default: "active" },
      description: { type: "string" },
    },
  },
};
```

### Seeding: `seedCoreTypes(db, env)`

Called at worker startup. For each core type:
- If absent in `mb_node_types`: insert with embedding.
- If present but schema/description differs from code: update schema/description, re-embed if description changed.
- Idempotent — safe to run every cold start. On first run, embeds 6 types (~6 Workers AI calls). On subsequent runs, only re-embeds if a description changed (typically 0 calls). Adds negligible latency to cold starts after the first deployment.

### Protection

- `delete_type`: refuses if `name in CORE_TYPES`.
- `update_type`: refuses if `name in CORE_TYPES` (schema is code-managed, not agent-managed).
- `create_type`: exact name match with a core type → no-op (already exists). Semantic dedup may still resolve a user-created type like "task" to "action" via the existing 3-tier dedup — this is correct behavior, not a conflict.

### Flexibility

`validateMetadata` already allows extra fields beyond the schema. Core types define the minimum guaranteed structure — agents can add any additional fields to metadata freely.

## Data Migration

One-shot migration at first deployment. Runs inside `seedCoreTypes()` gated by a settings flag (`core_types_migrated`). All migration steps run inside a single SQL transaction — if any step fails, everything rolls back to preserve data integrity.

### resource absorbs bookmark/book/video

```sql
UPDATE mb_nodes SET type = 'resource', metadata = metadata || '{"resource_type": "link"}'::jsonb WHERE type = 'bookmark';
UPDATE mb_nodes SET type = 'resource', metadata = metadata || '{"resource_type": "book"}'::jsonb WHERE type = 'book';
UPDATE mb_nodes SET type = 'resource', metadata = metadata || '{"resource_type": "video"}'::jsonb WHERE type = 'video';
DELETE FROM mb_node_types WHERE name IN ('bookmark', 'book', 'video');
```

Primary field migration: `bookmark` uses `title`, `book` uses `title`, `video` uses `title` — all match `resource.title`, no rename needed.

### profile → person(is_user=true)

1. Read all `profile` nodes, extract `facet` and `content` from each.
2. Extract the user's name from the "identité" facet content (first sentence or line). If no profile nodes exist or name extraction fails, use "User" as placeholder — the agent or user will correct it naturally.
3. Find an existing `person` node with `is_user: true`. If none exists, create one with the extracted name and `is_user: true`.
4. Write each facet's content into the corresponding field on the person node (identité, préférences, projets, relations).
5. Re-embed the person node.
6. Delete all `profile` nodes.
7. Delete `profile` from `mb_node_types`.

### project nodes from tags

For each tag with `kind: "project"`:
1. Create a `project` node with `name` = tag name, `status: "active"`.
2. Tag is preserved (it's the association mechanism).

Idempotent: skip if a `project` node with that name already exists (checked via `metadata->>'name'` query — small number of project tags makes this fine without an index).

## Project Auto-Tag

When `createNode` successfully creates a node with `type: "project"`:
1. Read `name` from metadata.
2. Resolve the tag (dedup as usual).
3. Set `kind: "project"` on the tag.

Reverse direction: tagging a node with a `kind: "project"` tag does NOT auto-create a project node. The tag alone is sufficient for lightweight classification. The project node is created explicitly when a full project record is wanted.

When a `project` node is deleted: the associated tag is NOT deleted (other nodes may still use it for classification). The tag's `kind` stays as `"project"` — it can be changed manually via `update_tag` if needed.

## Consolidation v2

### Pipeline structure

`stepScore` → `stepInsights` → `stepConsolidate`

`stepScore` is unchanged. `stepInsights` has one addition: insights now inherit the tags of their source nodes (in addition to `insight` + `consolidation`), so they can contribute as material for anchor consolidation. `stepProfiles` is replaced by `stepConsolidate`.

### stepConsolidate

Receives the IDs of nodes freshly processed by `stepInsights`. Identifies anchor nodes that deserve enrichment and consolidates new material into them.

**Anchor identification algorithm:**

1. Collect all tags from the processed nodes.
2. Find candidate anchors: nodes of type `person`, `project`, or `resource`, plus `thought` nodes tagged `insight`, that share at least one tag with the processed set. Exclude any insight IDs created by `stepInsights` in the current pipeline run (passed as exclusion list from the orchestrator) to avoid self-consolidation from source material. These are "entity nodes" — the kind of nodes that accumulate knowledge over time. Insights are included because they represent evolving patterns and opinions that grow richer as new evidence arrives. Regular `thought`, `action`, `goal` nodes are ephemeral by nature and don't anchor consolidation (they contribute material, they don't absorb it).
3. For each candidate anchor, count how many of the processed nodes share a tag with it AND were created after the anchor's `consolidated_at` (or all if `consolidated_at` is null). This is the "new material count."
4. Filter: only consolidate anchors where new material count >= threshold (default: 3).
5. Cap: process at most 5 anchors per pipeline run to limit LLM calls. Priority: highest new material count first, then oldest `consolidated_at` first (to catch neglected anchors).

**Enrichment:**

For each qualifying anchor:
1. Fetch the anchor's current metadata and type schema (from `CORE_TYPES` or `mb_node_types`).
2. Fetch the related processed nodes (those sharing tags with this anchor).
3. Call LLM with anchor metadata + schema + related nodes as context.
4. LLM enriches fields per type:
   - **person**: update the 4 facets (identité, préférences, projets, relations)
   - **project**: update description with current state, recent decisions
   - **resource**: add synthesized notes from related thoughts
   - **insight thoughts**: refine, strengthen, or nuance the pattern as new evidence accumulates. Note: insights have a single prose `content` field — the LLM prompt needs a synthesis style ("refine this observation"), not the key-value extraction style used for entity nodes.
   - **custom types**: enrich freely based on available schema
5. Merge LLM output into anchor metadata (same logic as `consolidateNode` — never touch primary field).
6. Re-embed the anchor.
7. Update `consolidated_at` timestamp. **Invariant: stepConsolidate MUST NOT clear `pipelineProcessedAt` on any node it enriches.** This is the loop-prevention mechanism — an enriched node must not re-enter `stepInsights` as input.

Note: `consolidated_at` is used by both manual `consolidateNode` and the pipeline. This is fine — both operations serve the same purpose (enriching a node from its context). A manually consolidated node with a recent `consolidated_at` won't be re-consolidated by the pipeline until enough new material accumulates after that timestamp.

### Insight → Consolidation flow

Insights created by `stepInsights` are `thought` nodes tagged `insight` + `consolidation`. They are created with `pipelineProcessedAt` already set (so they don't get re-processed as input). However, they DO contribute as material for anchor consolidation: if an insight shares tags with a `project` or `person` anchor, it counts toward that anchor's "new material count." The insight about "pattern agent-first" tagged `mcp-brain` → counts as new material for the `project` node mcp-brain → triggers consolidation when threshold is met.

### Consolidation threshold

Default: 3 new related nodes since last consolidation. This prevents over-consolidating after every single new piece of info. Configurable via settings if needed later.

## Impact on Existing Code

### getStats

Currently hardcodes queries for action (resolved), goal (status), thought (insights). Replace with a semi-dynamic approach: for each core type, read schema, find `boolean` and `enum` fields, generate breakdowns automatically. The thought insight/regular breakdown is tag-based (not metadata-based), so it stays as a special case — this is the only tag-based breakdown. Custom types are excluded from automatic breakdowns to avoid excessive queries.

### MCP tool descriptions

`create_node` and `search_nodes` descriptions can mention core types so the agent knows what's available without calling `list_types`. Example: "Available core types: action, goal, thought, person, resource, project. Use list_types to see all types including custom ones."

### System prompts

Core types are self-documenting via tool descriptions. System prompts no longer need to describe individual types — they can focus on behavior (when to save, when to search, how to tag).

### consolidateNode (manual trigger)

The existing `consolidateNode` tool (trigger_consolidation) continues to work for on-demand consolidation of any specific node. It uses live vector search, not the pipeline's tag-based approach. Both mechanisms coexist.

## What Doesn't Change

- `mb_nodes` table structure (metadata remains jsonb)
- `mb_node_types` table structure
- Tags, embeddings, dedup, links — all unchanged
- `mb_node_links`, `mb_tags`, `mb_node_tags` — unchanged
- `searchNodes`, `updateNode`, `deleteNode` — unchanged
- Custom types created by the user — continue to work identically
- `stepScore` — unchanged
- `stepInsights` — one change: propagate source-node tags to created insight nodes
