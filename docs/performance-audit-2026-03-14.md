# Performance Audit — mcp-brain (2026-03-14)

All source files analyzed: ai.ts, nodes.ts, dedup.ts, schema.ts, database.ts, types.ts, consolidation.ts, context.ts, mcp.ts, index.ts, core-types.ts, validation.ts, playbooks.ts, settings.ts, env.ts.

---

## CRITICAL (>500ms savings potential)

### 1. `createNode` sequential tag resolution — N+1 embed calls
**File:** `src/nodes.ts:46-51`
**Issue:** Tags are resolved sequentially in a `for` loop. Each `resolveTag()` call does: exact match query + `embed()` (~1s) + cosine query + possible LLM call. For 3 tags on a new node, that's 3 sequential embed calls (~3s).
**Fix:** Parallelize tag resolution with `Promise.all()`:
```ts
const resolvedTags = await Promise.all(
  tagNames.map(tag => resolveTag(tag, db, env))
);
await Promise.all(resolvedTags.map(r =>
  db.insert(nodeTags).values({ nodeId: result.id, tagName: r.name }).onConflictDoNothing()
));
```
**Savings:** ~1-2s for typical 2-3 tag creates.

### 2. `updateNode` sequential tag resolution — same N+1
**File:** `src/nodes.ts:400-406`
**Issue:** Identical pattern — sequential `for` loop calling `resolveTag()` one at a time.
**Fix:** Same `Promise.all()` pattern as above.
**Savings:** ~1-2s for updates with tags.

### 3. `batchUpdate` double-nested sequential loop
**File:** `src/nodes.ts:1088-1097`
**Issue:** For each tag, resolves it sequentially, then for each valid node ID, inserts the tag sequentially. With 5 nodes and 2 tags: 2 sequential resolveTag calls + 10 sequential inserts.
**Fix:**
```ts
const resolvedAddTags = await Promise.all(addTagNames.map(tag => resolveTag(tag, db, env)));
await Promise.all(resolvedAddTags.flatMap(r =>
  validIds.map(nodeId =>
    db.insert(nodeTags).values({ nodeId, tagName: r.name }).onConflictDoNothing()
  )
));
```
**Savings:** ~1-2s on batch operations.

### 4. `dispatchLLM` calls `getSetting` on every LLM call
**File:** `src/ai.ts:52`
**Issue:** Every `callLLM()` and `callLLMForDedup()` invocation calls `getSetting("ai_provider", db, env)`. While getSetting has KV caching, that's still a KV read (~5-10ms) per LLM call. In `stepScore` with 5 batches of 20 nodes, that's 5 KV reads just for provider lookup. More importantly, `consolidation.ts` makes 10+ LLM/embed calls per run — each one pays this tax.
**Fix:** Cache provider in a module-level variable per request, or pass provider as a parameter:
```ts
let cachedProvider: string | null = null;
async function getProvider(db: Database, env: Env): Promise<string> {
  if (cachedProvider !== null) return cachedProvider;
  cachedProvider = (await getSetting<string>("ai_provider", db, env)) ?? "workers-ai";
  return cachedProvider;
}
```
**Savings:** ~50-150ms total across a request with multiple LLM calls; more significant in consolidation pipeline.

### 5. `resolveTag` embeds even for exact-match existing tags
**File:** `src/dedup.ts:297-317`
**Issue:** If the exact match check (line 304-309) fails, it always calls `embed()` (~1s). But many tags are reused ("insight", "consolidation", common project tags). There's no shortcut for tags that exist but with slightly different casing.
**Fix:** Before embedding, try a case-insensitive `ILIKE` or `LOWER()` match:
```ts
const fuzzy = await db.select({ name: tagsTable.name }).from(tagsTable)
  .where(sql`LOWER(${tagsTable.name}) = ${normalized}`).limit(1);
if (fuzzy[0]) return { name: fuzzy[0].name, created: false };
```
Since tags are already lowercased/trimmed this may be redundant with exact match, but the real win is...

**Better fix:** Cache recently-resolved tags in a request-scoped Map. Most conversations resolve the same tags multiple times:
```ts
const tagCache = new Map<string, string>();
// In resolveTag: check tagCache first, populate on resolve
```
**Savings:** ~1s per avoided embed call. In `createNode` with 3 tags where 2 already exist but need embedding, saves ~2s.

---

## HIGH (100-500ms savings)

### 6. `exploreConnections` sequential link queries
**File:** `src/nodes.ts:715-723`
**Issue:** Two sequential queries for `linkedA` and `linkedB` (manual links from both sides of the join).
**Fix:** Parallelize:
```ts
const [linkedA, linkedB] = await Promise.all([
  db.select(...).from(nodeLinks).where(eq(nodeLinks.nodeAId, nodeId)),
  db.select(...).from(nodeLinks).where(eq(nodeLinks.nodeBId, nodeId)),
]);
```
**Savings:** ~100-200ms (one DB roundtrip saved via Hyperdrive).

### 7. `exploreConnections` sequential hydration queries
**File:** `src/nodes.ts:769-779`
**Issue:** Two sequential queries: fetch connected nodes, then fetch their types.
**Fix:** Already done right in `hydrateResults` — replicate the `Promise.all` pattern:
```ts
const [connectedNodes, typeRows] = await Promise.all([...]);
```
**Savings:** ~100ms.

### 8. `deleteNode` sequential cleanup
**File:** `src/nodes.ts:428-433`
**Issue:** Three sequential deletes: links, tags, node.
**Fix:** Links and tags can be deleted in parallel (node delete must be last due to FK):
```ts
await Promise.all([
  db.delete(nodeLinks).where(or(eq(nodeLinks.nodeAId, nodeId), eq(nodeLinks.nodeBId, nodeId))),
  db.delete(nodeTags).where(eq(nodeTags.nodeId, nodeId)),
]);
await db.delete(nodes).where(eq(nodes.id, nodeId));
```
**Savings:** ~100ms.

### 9. `linkManager` sequential node lookups
**File:** `src/nodes.ts:598-601`
**Issue:** Two sequential queries to verify nodeA and nodeB exist.
**Fix:**
```ts
const [nodeA, nodeB] = await Promise.all([
  db.select(...).from(nodes).where(eq(nodes.id, nodeAId)),
  db.select(...).from(nodes).where(eq(nodes.id, nodeBId)),
]);
```
**Savings:** ~100ms.

### 10. `getNodeById` sequential queries
**File:** `src/nodes.ts:971-984`
**Issue:** Three sequential queries: fetch node, fetch tags, fetch links, then update access count. Tags + links could be parallel; access count could be fire-and-forget.
**Fix:**
```ts
const [tagRows, linkRows] = await Promise.all([
  db.select(...).from(nodeTags).where(...),
  db.select(...).from(nodeLinks).where(...),
]);
// Fire-and-forget access count update
db.update(nodes).set({ accessCount: sql`...`, lastAccessed: new Date() }).where(eq(nodes.id, id));
```
**Savings:** ~100-150ms.

### 11. `hydrateResults` access count update is awaited
**File:** `src/nodes.ts:195-199`
**Issue:** The access count bump is `await`ed. This adds ~50-100ms to every search response for a non-critical write.
**Fix:** Fire-and-forget (don't await):
```ts
if (results.length > 0) {
  // Fire-and-forget — don't block response
  db.update(nodes)
    .set({ accessCount: sql`${nodes.accessCount} + 1`, lastAccessed: sql`NOW()` })
    .where(inArray(nodes.id, results.map(r => r.id)));
}
```
**Savings:** ~50-100ms per search.

### 12. `stepInsights` sequential insight+tag creation
**File:** `src/consolidation.ts:206-259`
**Issue:** For each insight: embeds "insight" and "consolidation" tags (2 embed calls on first run), then sequentially creates node + tags + propagates source tags. The tag embedding at lines 206-212 happens on every run even though these tags always exist.
**Fix:** Check tag existence before embedding. Also batch the tag inserts:
```ts
// Tags "insight" and "consolidation" are always pre-existing after first run
// Use onConflictDoNothing without embedding
for (const tagName of ["insight", "consolidation"]) {
  await db.insert(tagsTable).values({ name: tagName, createdAt: new Date(), embedding: null })
    .onConflictDoNothing();
}
```
Or better: skip entirely since these tags exist after first consolidation run.
**Savings:** ~2s on first run (2 embed calls avoided), ~100ms on subsequent runs.

### 13. `stepConsolidate` sequential `newMaterialCount` queries per anchor
**File:** `src/consolidation.ts:385-397`
**Issue:** For each filtered anchor, runs a separate query to count new material. With 10 anchors, that's 10 sequential DB queries.
**Fix:** Build a single query that counts per anchor, or parallelize:
```ts
const materialCounts = await Promise.all(
  filteredAnchors.map(anchor => countNewMaterial(anchor, ...))
);
```
**Savings:** ~200-500ms with multiple anchors.

---

## MEDIUM (50-100ms savings)

### 14. Missing index on `mb_node_tags.tag_name`
**File:** `src/schema.ts:70-79`
**Issue:** `nodeTags` only has a composite PK `(nodeId, tagName)`. Queries that filter by `tagName` alone (e.g., `searchNodes` with tag filter, `stepConsolidate` tag lookups) require a full scan of the junction table since the PK index has `nodeId` first.
**Fix:** Add an index:
```ts
index("mb_node_tags_tag_name_idx").on(table.tagName),
```
Then apply via raw SQL: `CREATE INDEX IF NOT EXISTS mb_node_tags_tag_name_idx ON mb_node_tags(tag_name);`
**Savings:** ~50-100ms on tag-filtered searches, scales with data.

### 15. Missing index on `mb_nodes.importance`
**File:** `src/schema.ts:18-37`
**Issue:** `searchNodes` with `minImportance` filter uses `WHERE importance >= X` but there's no index on `importance`.
**Fix:** Add composite index `(importance, created_at)` for the common filter+sort pattern:
```sql
CREATE INDEX IF NOT EXISTS mb_nodes_importance_idx ON mb_nodes(importance);
```
**Savings:** ~50ms, grows with data volume.

### 16. Missing index on `mb_nodes.pipeline_processed_at`
**File:** `src/consolidation.ts:130`
**Issue:** `stepInsights` queries `WHERE pipeline_processed_at IS NULL` with no index. Sequential scan on all nodes.
**Fix:**
```sql
CREATE INDEX IF NOT EXISTS mb_nodes_pipeline_processed_idx ON mb_nodes(pipeline_processed_at) WHERE pipeline_processed_at IS NULL;
```
**Savings:** ~50ms, grows with node count.

### 17. Missing partial index on `mb_nodes.importance IS NULL`
**File:** `src/consolidation.ts:27`
**Issue:** `stepScore` queries `WHERE importance IS NULL`. Same issue.
**Fix:**
```sql
CREATE INDEX IF NOT EXISTS mb_nodes_importance_null_idx ON mb_nodes(created_at DESC) WHERE importance IS NULL;
```
**Savings:** ~50ms.

### 18. `createDb` creates a new postgres.js client per request
**File:** `src/database.ts:8-14`, `src/index.ts` (called 3+ times)
**Issue:** `createDb` is called in `apiHandler.fetch`, `defaultHandler.fetch`, and `scheduled`. Each call creates a new `postgres()` client. While Hyperdrive pools the actual TCP connections, creating the client object + TLS handshake overhead per request is unnecessary.
**Fix:** Not easily fixable in Workers (no persistent module state across requests), but you could cache within a single request by passing `db` around rather than creating multiple times. Currently `index.ts` already does this — each handler creates one `db`. No fix needed unless the same request creates multiple.
**Savings:** Minimal per-request, but worth noting.

### 19. `listContexts` sequential KV reads
**File:** `src/context.ts:43-49`
**Issue:** Sequential `for` loop doing `KV.get()` per key. Should parallelize.
**Fix:**
```ts
const contexts = await Promise.all(
  listed.keys.map(async (key) => {
    const raw = await env.BRAIN_KV.get(key.name);
    return raw ? JSON.parse(raw) : null;
  })
);
```
**Savings:** ~50-100ms with multiple contexts.

### 20. Hyperdrive query caching disabled for read-heavy paths
**File:** `wrangler.jsonc:23-28`
**Issue:** Hyperdrive has query caching but it's off by default. `list_types`, `list_tags`, and `get_stats` are read-heavy, rarely change, and always return the same data within a short window.
**Fix:** Can't enable per-query with Drizzle easily. Consider KV caching for `listTypes`:
```ts
const cached = await env.BRAIN_KV.get("CACHE:list_types");
if (cached) return JSON.parse(cached);
// ... query ...
await env.BRAIN_KV.put("CACHE:list_types", JSON.stringify(result), { expirationTtl: 300 });
```
Invalidate on `create_type`/`update_type`/`delete_type`.
**Savings:** ~50-100ms per call, ~200ms for init_context (avoids type lookups).

---

## LOW (<50ms savings)

### 21. `stepScore` sequential importance updates per node
**File:** `src/consolidation.ts:90-98`
**Issue:** After LLM scoring, each node's importance is updated individually in a loop.
**Fix:** Batch update using a CASE expression:
```ts
await db.execute(sql`
  UPDATE mb_nodes SET importance = CASE id
    ${scores.map(s => sql`WHEN ${s.id}::uuid THEN ${s.score}`).join(' ')}
  END WHERE id IN (${scores.map(s => s.id).join(',')})
`);
```
**Savings:** ~20-40ms per batch of 20.

### 22. `consolidateNode` (manual trigger) fetches typeSchemas with linked types
**File:** `src/nodes.ts:850-855`
**Issue:** Fetches type schemas including the target type in one query — well done. No issue here.
**Savings:** N/A — already optimized.

### 23. `seedCoreTypes` sequential per-type seeding
**File:** `src/core-types.ts:92+`
**Issue:** Seeds each core type sequentially with embed + insert. But this only runs once (KV cached), so impact is minimal.
**Savings:** ~0 for normal operations (KV cached).

### 24. `updateTag` with rename does 4 sequential DB operations
**File:** `src/nodes.ts:481-489`
**Issue:** embed + insert new + update refs + delete old — all sequential.
**Fix:** Insert + update can be parallel (embed must come first):
```ts
const vector = await embed(newName, env);
await Promise.all([
  db.insert(tags).values({ name: newName, kind: kind ?? existing.kind, createdAt: new Date(), embedding: vector }),
  // Can't parallelize: update refs needs new tag to exist first
]);
```
Actually the FK constraint means insert must precede update. Limited savings.
**Savings:** ~20ms.

---

## HNSW Index Tuning

### 25. Default HNSW parameters
**File:** `src/schema.ts:14,35,66,97`
**Issue:** All HNSW indexes use default params (`ef_construction=64, m=16`). For a personal brain with <10K nodes, defaults are fine. But if scaling:
- Increase `ef_construction` to 128 for better recall
- Set `ef_search` at query time: `SET LOCAL hnsw.ef_search = 40;` (default 40, increase for better recall at cost of latency)
**Savings:** Not latency savings — accuracy improvement. Current defaults are reasonable for the scale.

---

## Summary — Top 5 Quick Wins

| # | Finding | Est. Savings | Effort |
|---|---------|-------------|--------|
| 1 | Parallelize `resolveTag` in `createNode`/`updateNode` | ~1-2s | 10 min |
| 2 | Request-scoped tag cache in `resolveTag` | ~1-2s | 15 min |
| 3 | Parallelize `exploreConnections` link queries | ~200ms | 5 min |
| 4 | Fire-and-forget access count in `hydrateResults` | ~100ms | 2 min |
| 5 | Add `mb_node_tags(tag_name)` index | ~50-100ms | 2 min |

**Total estimated savings for hot paths:**
- `create_node` with 3 tags: ~2-4s faster (from ~5s to ~1-2s)
- `search_nodes`: ~100-200ms faster
- `explore_connections`: ~200-300ms faster
- Consolidation pipeline: ~500ms-1s faster per run
