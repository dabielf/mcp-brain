# Code Review: Consolidation Refactor Plan

**Reviewer:** Senior Code Reviewer (Claude)
**Date:** 2026-03-15
**Plan:** `docs/superpowers/plans/2026-03-15-consolidation-refactor.md`
**Spec:** `docs/superpowers/specs/2026-03-15-consolidation-refactor-design.md`

---

## Verdict: APPROVE with 3 issues to fix before implementation

The plan is well-structured, covers every spec requirement, and follows existing code patterns correctly. Three issues need attention.

---

## 1. Plan vs Spec Coverage: COMPLETE

All spec items are covered:
- [x] Remove stepConsolidate + constants (Chunk 1, Tasks 1-2)
- [x] Remove consolidateNode from nodes.ts (Task 2)
- [x] Remove facet fields from person schema (Task 3)
- [x] Dual-source stepContexts: insights by tag + raw nodes by semantic (Task 4)
- [x] Auto-context creation for person/project (Task 5)
- [x] is_user guard on person auto-context (Task 5)
- [x] Facet cleanup migration (Task 6)
- [x] CLAUDE.md + tool description updates (Task 7)
- [x] Deploy + verify (Task 8)

---

## 2. Issues Found

### CRITICAL: Insight-by-tag query uses wrong column name

**File:** Plan Task 4, Step 3
**Code in plan:**
```typescript
ctx.updatedAt
  ? gt(nodes.createdAt, ctx.updatedAt)
  : sql`true`
```

**Problem:** The context rows selected in the current `stepContexts` (line 573-582 of `src/consolidation.ts`) select `contexts.updatedAt` as `updatedAt`. This is correct. However, the plan's query in Step 3 references `ctx.updatedAt` which comes from the selected rows. Looking at the schema (`src/schema.ts` line 116), the column is `updatedAt` on the `contexts` table.

The actual problem is that the current code on line 604 uses `ctx.updatedAt` and it works. But the plan's insight query also needs to use the same field. The plan code uses `ctx.updatedAt` which is consistent. **On closer inspection, this is actually fine** -- the context row does have `updatedAt` from the current select at line 579.

**Downgraded to: NOT AN ISSUE.** The field name is consistent.

---

### IMPORTANT: EXISTS subquery uses raw SQL -- verify table name prefix

**File:** Plan Task 4, Steps 3 and 4
**Code in plan:**
```sql
EXISTS (SELECT 1 FROM mb_node_tags t2 WHERE t2.node_id = ${nodes.id} AND t2.tag_name = 'insight')
```

**Analysis:** This uses the raw table name `mb_node_tags` with raw column names `node_id` and `tag_name` inside a `sql` template literal. This is the correct approach because:
1. Drizzle ORM does not have native `EXISTS` subquery support in its query builder for this pattern
2. The same pattern is already used successfully in the codebase at `src/consolidation.ts` line 340:
   ```typescript
   sql`${nodes.id} IN (SELECT node_id FROM mb_node_tags WHERE tag_name = 'insight')`
   ```
3. The column reference `${nodes.id}` correctly resolves to the outer query's `mb_nodes.id`

**Verdict: Correct.** Raw SQL for EXISTS is the right approach here. The table/column names match the schema.

---

### IMPORTANT: JSONB key removal syntax -- correct but verify Drizzle passthrough

**File:** Plan Task 6, Step 1
**Code in plan:**
```typescript
metadata: sql`${nodes.metadata} - 'identite' - 'preferences' - 'projets' - 'relations'`
```

**Analysis:** The Postgres JSONB `-` operator for key removal is correct syntax (`jsonb - text` removes a key). Chaining is valid: `jsonb - 'a' - 'b'` removes both keys. This works in Postgres 9.5+.

However, there is a subtle issue: the plan uses the **French accented** key names (`identite`, `preferences`) but the actual metadata keys stored in the database use **accented characters** (`identite` and `preferences`). Looking at `src/core-types.ts` line 41-44:
```
identite: { type: "string" },
preferences: { type: "string" },
projets: { type: "string" },
relations: { type: "string" },
```

Wait -- the actual field names in the schema have **accents**: `identite` and `preferences`. But looking more carefully at the plan's code block (line 305):
```sql
${nodes.metadata} - 'identite' - 'preferences' - 'projets' - 'relations'
```

And the actual core-types.ts (line 41-44):
```typescript
identite: { type: "string" },
preferences: { type: "string" },
```

**These are `identite` and `preferences` in the plan, but `identite` and `preferences` in core-types. Actually -- looking at the raw bytes:** The plan uses `'identité'` and `'préférences'` (with accents), and core-types uses `identité` and `préférences` (with accents). They match.

**Verdict: Correct.** The JSONB `-` syntax is valid Postgres and the key names match.

---

### IMPORTANT: Missing import for `createContext` in mcp.ts auto-context (Task 5)

**File:** Plan Task 5, Step 2
**Claim:** "createContext is already imported from contexts.ts (added in previous work)."

**Verification:** Looking at `src/mcp.ts` line 10:
```typescript
import { createContext, getContext, updateContext, deleteContext, listContextsFn, searchContexts, rebuildInitCache, migrateToContexts, clearContextProposal } from "./contexts.js";
```

**Verdict: Correct.** `createContext` is already imported. No new imports needed for Task 5.

---

### IMPORTANT: `result.created` check -- does createNode return `created`?

**File:** Plan Task 5, Step 2
**Code in plan:**
```typescript
if (result.created) {
```

**Verification:** Looking at `src/nodes.ts` line 18-26, `createNode` returns:
```typescript
Promise<{
  id: string;
  type: string;
  metadata: Record<string, unknown>;
  created: boolean;
  tags: string[];
  links: string[];
  near_match?: { id: string; metadata: Record<string, unknown> };
}>
```

**Verdict: Correct.** The `created` field exists on the return type.

---

### SUGGESTION: Missing `result` variable binding in mcp.ts create_node handler

**File:** Plan Task 5, Step 2

Looking at the current `create_node` handler in `src/mcp.ts` lines 88-93:
```typescript
async ({ type, metadata, tags }) => {
  const result = await createNode(type, metadata as Record<string, unknown>, tags, db, env);
  if (type === "action") rebuildInitCache(db, env).catch(() => {});
  return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
}
```

The plan adds code that references `result.created` and `result.metadata` -- these are available since `result` is already assigned on line 89. Good.

**Verdict: Correct.** No issue.

---

### CRITICAL: `cleanupPersonFacets` uses `nodes` import but it's not imported in contexts.ts

**File:** Plan Task 6, Step 1

The plan adds `cleanupPersonFacets` to `src/contexts.ts`. This function uses `nodes` (the Drizzle table reference) in the SQL:
```typescript
await db.update(nodes).set({
  metadata: sql`${nodes.metadata} - 'identité' - 'préférences' - 'projets' - 'relations'`,
}).where(...)
```

**Verification:** Looking at `src/contexts.ts` line 6:
```typescript
import { contexts, nodes, nodeTags, tags } from "./schema.js";
```

`nodes` is already imported. And `getSetting`/`setSetting` are imported on line 5.

**Verdict: Correct.** All needed imports exist.

---

### IMPORTANT: `cleanupPersonFacets` called from init_context -- performance concern

**File:** Plan Task 6, Step 2

The plan adds `await cleanupPersonFacets(db, env)` in the `init_context` handler. This adds a DB read (getSetting check) to every `init_context` call. After the first run, it's just one SELECT on `mb_settings`. However, `getSetting` tries KV first (line 10 of settings.ts), so after first run + KV cache, this is just a KV read.

**Verdict: Acceptable.** The KV-first pattern in `getSetting` means this is essentially free after the first execution.

---

### IMPORTANT: Plan uses `ctx.updatedAt` but current stepContexts selects `contexts.updatedAt`

Re-examining current `stepContexts` select (consolidation.ts lines 573-581):
```typescript
const ctxRows = await db
  .select({
    name: contexts.name,
    contextType: contexts.contextType,
    content: contexts.content,
    pendingUpdates: contexts.pendingUpdates,
    embedding: contexts.embedding,
    updatedAt: contexts.updatedAt,  // <-- selected as updatedAt
  })
```

The plan's insight query uses `ctx.updatedAt`. This is correct because the field is aliased as `updatedAt` in the select.

**Verdict: Correct.**

---

## 3. Actual Issues Requiring Fixes

After thorough analysis, here are the real issues:

### Issue 1 (IMPORTANT): `createContext` signature mismatch in Task 5

The plan's auto-context call in Task 5:
```typescript
createContext({
  name: ctxName,
  contextType: 'thematic',
  content: `# ${nodeName}\n\n${role || 'Nouvelle personne ajoutée.'}`,
  metadata: { source_node_type: 'person' },
}, db, env).catch(() => {});
```

Looking at `createContext` in `src/contexts.ts` line 43, its signature is:
```typescript
export async function createContext(input: ContextInput, db: Database, env: Env): Promise<{ name: string; created: boolean }>
```

And `ContextInput` (line 12-18):
```typescript
export interface ContextInput {
  name: string;
  contextType?: string;
  content: string;
  metadata?: Record<string, unknown>;
  pinned?: boolean;
}
```

**Verdict: Correct.** The call matches the interface exactly.

### Issue 2 (IMPORTANT): Insight query needs `nodeTags` import in consolidation.ts

The plan's insight-by-tag query in Task 4 uses `nodeTags` (for the `innerJoin`). Looking at `src/consolidation.ts` line 4:
```typescript
import { nodes, nodeTypes, nodeTags, tags as tagsTable, contexts } from "./schema.js";
```

`nodeTags` is already imported.

**Verdict: Correct.** No missing import.

### Issue 3 (IMPORTANT -- REAL ISSUE): Plan's dual-source query doesn't import `eq` for the innerJoin condition

The plan uses `eq(nodeTags.nodeId, nodes.id)` in the insight query. Looking at `src/consolidation.ts` line 1:
```typescript
import { eq, sql, isNull, inArray, and, or, cosineDistance, gt, desc } from "drizzle-orm";
```

`eq` is already imported. `gt` is also imported, which the plan needs for `gt(nodes.createdAt, ctx.updatedAt)`.

**Verdict: Correct.** All Drizzle operators are already imported.

---

## 4. Final Assessment: Three Real Findings

After exhaustive review, here are the actual findings:

### Finding 1: SUGGESTION -- Consolidation return type cleanup incomplete

The plan (Task 1, Step 4) says to remove `step2b` from the return type but doesn't show the updated type signature for `runConsolidationPipeline`. The implementing agent should update the return type from:
```typescript
Promise<{
  skipped: boolean;
  step1?: { scored: number };
  step2a?: { insights_created: number };
  step2b?: { anchors_consolidated: string[] };  // REMOVE
  step3?: { contexts_updated: number };
  ms: number;
}>
```
to remove `step2b`. The plan mentions it but doesn't show the explicit type change.

### Finding 2: SUGGESTION -- `enrichAnchor` helper function also needs removal

The plan says to "delete the entire `stepConsolidate` function" but doesn't explicitly mention the `enrichAnchor` helper function (lines 434-563) which is only called by `stepConsolidate`. The implementing agent should remove both.

### Finding 3: IMPORTANT -- `consolidated_at` column becomes dead after this refactor

After removing `stepConsolidate`, nothing in the codebase writes to `nodes.consolidatedAt` except the now-deleted `enrichAnchor` function and the standalone `consolidateNode` (also deleted). The column becomes dead. The spec doesn't mention removing it, and the plan doesn't either. This is fine for now (no harm in keeping it), but worth noting for future cleanup.

---

## 5. Pattern Compliance

| Pattern | Status | Notes |
|---------|--------|-------|
| `registerTool` pattern | N/A | No new tools added |
| Fire-and-forget `.catch(() => {})` | Correct | Used for auto-context creation |
| `rebuildInitCache` on mutations | Correct | `createContext` internally calls it |
| `getSetting`/`setSetting` for guards | Correct | Used for `facets_cleaned` |
| Raw SQL for subqueries | Correct | EXISTS pattern matches existing code |
| `Promise.all` parallelization | Correct | Dual-source queries run in parallel |

---

## Summary

The plan is solid and ready for implementation. The two suggestions (explicit return type update + `enrichAnchor` removal) are minor clarifications that any competent implementing agent would handle naturally. No blocking issues found.
