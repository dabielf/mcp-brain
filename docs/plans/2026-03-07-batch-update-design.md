# Batch Update Design

## Problem

Updating tags on multiple nodes requires N individual `update_node` calls, each of which re-embeds the node unnecessarily. Common scenario: tagging 17 nodes with a project tag after a search.

## Decision

Tags-only batch operation. No metadata updates in batch — the agent can use individual `update_node` calls for those rare cases.

## Tool: `batch_update`

### Params

- `node_ids: string[]` (required) — node IDs to modify (max 50)
- `add_tags: string[]` (default `[]`) — tags to add on each node
- `remove_tags: string[]` (default `[]`) — tags to remove from each node
- At least one of `add_tags` or `remove_tags` must be non-empty

### Behavior

1. Validate node IDs exist — invalid IDs are skipped with a warning
2. `add_tags`: resolve each tag via `resolveTag` (dedup), INSERT into `mb_node_tags` with `onConflictDoNothing`
3. `remove_tags`: DELETE from `mb_node_tags` where `tag_name` matches
4. No re-embedding — tags are stored in a separate table, not part of the node embedding

### Response

```json
{
  "ok": true,
  "updated": 17,
  "skipped": ["id-not-found"],
  "tags_added": ["openbrain"],
  "tags_removed": []
}
```

### MCP Description

"Add or remove tags on multiple nodes at once. Use when the user wants to tag or untag several items — e.g. 'tag all these with openbrain', 'remove the misc tag from my actions'. Requires node IDs from a prior search. Trigger phrases: 'batch tag', 'tag all', 'tag these', 'untag', 'remove tag from all'."

## Decisions Made

- **Tags only, no metadata**: covers 95% of batch use cases, avoids re-embedding cost
- **Explicit IDs, no filters**: agent does search first, knows exactly what it's updating
- **Add + Remove, not Replace**: replace in batch is dangerous (each node has different existing tags)
- **No tag embedding in nodes**: tag filter in `search_nodes` is more reliable than cosine matching; embedding tags would force re-embed on every tag change
- **Max 50 IDs**: aligned with `search_nodes` limit
