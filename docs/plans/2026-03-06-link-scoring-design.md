# Link Scoring & Memory Consolidation — Design Doc

## Goal

Add scored links to the brain so connections have strength, consolidation weakens absorbed links, and weak links are pruned automatically — simulating how real memory works. Foundation for future composite scoring (access patterns, traversal, recency).

## Schema Changes

### `mb_node_links` — new column

```sql
ALTER TABLE mb_node_links ADD COLUMN score real NOT NULL DEFAULT 0.5;
CREATE INDEX mb_node_links_score_idx ON mb_node_links (score);
```

Score semantics:
- 0.0–0.2: Very weak, candidate for pruning
- 0.2–0.5: Weak but present
- 0.5–0.92: Normal auto-linked range
- 0.92+: Near-duplicate (rare for links)

### `mb_settings` — new table

```sql
CREATE TABLE mb_settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL
);
```

Seed values:
- `auto_consolidate_types`: `["person", "book", "bookmark", "video", "substack-post"]`
- `decay_factor`: `0.7`
- `prune_threshold`: `0.2`

Settings cached in KV (`SETTINGS:{key}`). Read: KV first, DB fallback. Write: update DB + invalidate KV. No TTL — invalidate on write only.

## Score at Link Creation

**Auto-linking** (`createNode`): cosine similarity already computed for threshold check. Store it as `score` on the link row.

**Manual links** (`linkManager`): compute cosine similarity between the two nodes' embeddings and store it. Default 0.5 if either node lacks an embedding.

**Backfill**: one-time script iterates all existing links, fetches both nodes' embeddings, computes `1 - cosineDistance`, updates score. Run once after migration, then delete.

## Search Changes

### `search_nodes`

- New param: `include_links` (boolean, default `false`)
- When `false`: skip link queries entirely, return `links: []`
- When `true`: return links sorted by score descending, cap at 10. Threshold of 0.4 only kicks in if there are more than 10 links (sparse nodes return all their links).

### `explore_connections` (new MCP tool)

Deep link exploration for a single node.

Params:
- `node_id` (required)
- `sort`: `"strongest"` | `"weakest"` (default `"strongest"`)
- `min_score` (optional)
- `max_score` (optional)
- `limit` (default 20, max 50)

Returns: `{ id, type, label, summary, score }[]`

Description: "Explore a node's connections in detail. Use when the user wants to see how something relates to other ideas, find weak or creative associations, or understand the full context around a node."

## Consolidation Decay

After `consolidateNode` extracts facts:
1. Decay ALL links that were read during consolidation: `score = score * decay_factor`
2. `decay_factor` read from settings (default 0.7)
3. No attempt to identify which specific nodes contributed which facts — too complex, not worth the token cost

Effect: a link starting at 0.5 reaches pruning threshold (0.2) after ~3 consolidations. A strong link at 0.8 survives ~5 passes. Frequently used nodes get fresh incoming links that counteract decay.

## Auto-Consolidation

On `createNode`, after auto-linking:
1. Read `auto_consolidate_types` from settings (KV cached)
2. For each newly linked node whose type is in the list, trigger `consolidateNode`
3. Thoughts and actions are NOT auto-consolidated — they are raw memories, not entity profiles

Example flow:
1. User captures a thought mentioning Olivia
2. Auto-link connects thought to Olivia's person node
3. Auto-consolidate fires on Olivia, absorbing new facts
4. Decay weakens the link to that thought (score * 0.7)

## Cron Pruning

Daily Cloudflare Workers cron trigger:

```
crons = ["0 3 * * *"]
```

Handler:
1. Read `prune_threshold` from settings (KV -> DB fallback)
2. `DELETE FROM mb_node_links WHERE score < :threshold`
3. Log count of pruned links

One query, runs daily at 3am.

## Not In Scope (Future)

- **Composite scoring** (goal B): access patterns, traversal count, recency — changes how score is computed/updated, not the schema
- **Settings MCP tool**: manage settings conversationally instead of raw SQL
- **Creative exploration workflows**: using `explore_connections` with `"weakest"` sort for neurodivergent/creative thinking patterns
