# Consolidation Refactor Implementation Plan

> **For agentic workers:** REQUIRED: Use superpowers:subagent-driven-development (if subagents available) or superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Simplify the consolidation pipeline by removing stepConsolidate (anchors), making stepContexts the sole synthesis mechanism with explicit insight feeding, and auto-creating contexts for person/project nodes.

**Architecture:** Remove stepConsolidate entirely. Refactor stepContexts with a dual-source strategy: insights matched by tags (deterministic) + raw nodes by semantic search (discovery). Auto-create contexts on person/project node creation. Clean up dead code and obsolete schema fields.

**Tech Stack:** TypeScript, Drizzle ORM, Cloudflare Workers, pgvector

**Spec:** `docs/superpowers/specs/2026-03-15-consolidation-refactor-design.md`

---

## File Structure

### Modified Files
- `src/consolidation.ts` — remove stepConsolidate + constants, refactor stepContexts with dual source
- `src/mcp.ts` — auto-context creation in create_node handler, update trigger_consolidation description
- `src/nodes.ts` — remove consolidateNode standalone function
- `src/core-types.ts` — remove facet fields from person schema
- `src/contexts.ts` — add facet cleanup migration
- `CLAUDE.md` — update pipeline docs

---

## Chunk 1: Remove stepConsolidate + Dead Code

### Task 1: Remove stepConsolidate from consolidation.ts

**Files:**
- Modify: `src/consolidation.ts`

- [ ] **Step 1: Read the file to understand the current structure**

Read `src/consolidation.ts` fully. Identify:
- `stepConsolidate` function (around line 289)
- `CONSOLIDATION_THRESHOLD` and `MAX_ANCHORS_PER_RUN` constants (around lines 11-12)
- Where `stepConsolidate` is called in `runConsolidationPipeline`
- The return type that includes `step2b`

- [ ] **Step 2: Remove the constants**

Delete `CONSOLIDATION_THRESHOLD` and `MAX_ANCHORS_PER_RUN` constants (only used by stepConsolidate).

- [ ] **Step 3: Remove the stepConsolidate function**

Delete the entire `stepConsolidate` function.

- [ ] **Step 4: Remove stepConsolidate from the pipeline orchestrator**

In `runConsolidationPipeline`:
- Remove the `stepConsolidate(db, env)` call
- Remove `step2b` from the return object
- Update the KV history to not include anchor results
- `stepContexts` should now be called right after `stepInsights`

- [ ] **Step 5: Typecheck**

Run: `pnpm run typecheck`
Expected: May show errors if other files reference the removed function — that's expected, we fix them in the next tasks.

- [ ] **Step 6: Commit**

```bash
git add src/consolidation.ts
git commit -m "refactor: remove stepConsolidate from pipeline — contexts replace anchors"
```

---

### Task 2: Remove consolidateNode from nodes.ts

**Files:**
- Modify: `src/nodes.ts`

- [ ] **Step 1: Read nodes.ts and find consolidateNode**

Search for `consolidateNode` function — it's a standalone anchor enrichment function (around line 800). Verify nothing else in the codebase calls it.

- [ ] **Step 2: Search for references**

```bash
grep -r "consolidateNode" src/
```

If only defined in nodes.ts and not imported/called elsewhere, safe to remove.

- [ ] **Step 3: Remove the function**

Delete the entire `consolidateNode` function and any imports it uses that are no longer needed.

- [ ] **Step 4: Remove from exports if exported**

If `consolidateNode` is in the export list in `nodes.ts` or imported in `mcp.ts`, remove those references.

- [ ] **Step 5: Typecheck + commit**

```bash
pnpm run typecheck
git add src/nodes.ts src/mcp.ts
git commit -m "refactor: remove consolidateNode — dead code after anchor removal"
```

---

### Task 3: Remove facet fields from person schema

**Files:**
- Modify: `src/core-types.ts`

- [ ] **Step 1: Read core-types.ts**

Find the person type definition. The facet fields to remove: `identité`, `préférences`, `projets`, `relations` (around lines 41-44).

- [ ] **Step 2: Remove the four facet fields from the person schema**

Delete these fields from the person type's schema definition:
- `identité`
- `préférences`
- `projets`
- `relations`

Keep all raw data fields: `name`, `email`, `phone`, `is_user`, `role`, `context`, `date_of_birth`, etc.

- [ ] **Step 3: Typecheck + commit**

```bash
pnpm run typecheck
git add src/core-types.ts
git commit -m "refactor: remove synthesized facet fields from person schema — contexts replace them"
```

---

## Chunk 2: Refactor stepContexts with Dual Source

### Task 4: Refactor stepContexts — add insight-by-tag source

**Files:**
- Modify: `src/consolidation.ts`

This is the core change. stepContexts currently only uses semantic search. We add a deterministic tag-based insight source.

- [ ] **Step 1: Read the current stepContexts implementation**

Understand the current flow: fetch contexts → parallel vector searches → batch LLM call → append pending_updates.

- [ ] **Step 2: Add the tag extraction helper**

At the top of the stepContexts function or as a module-level helper:

```typescript
function extractTagFromContextName(name: string): string | null {
  return name.includes(':') ? name.split(':')[1]!.toLowerCase() : null;
}
```

- [ ] **Step 3: Add the insight-by-tag query**

For each context, in addition to the existing semantic search, add a tag-based insight query. Both run in `Promise.all` per context.

For each context with an extractable tag:
```typescript
// Source 1: Insights by tag (deterministic)
const tag = extractTagFromContextName(ctx.name);
const insightQuery = tag
  ? db.select({ id: nodes.id, type: nodes.type, metadata: nodes.metadata })
      .from(nodes)
      .innerJoin(nodeTags, eq(nodeTags.nodeId, nodes.id))
      .where(and(
        eq(nodeTags.tagName, tag),
        eq(nodes.type, 'thought'),
        // Also must be tagged 'insight'
        sql`EXISTS (SELECT 1 FROM mb_node_tags t2 WHERE t2.node_id = ${nodes.id} AND t2.tag_name = 'insight')`,
        ctx.updatedAt
          ? gt(nodes.createdAt, ctx.updatedAt)
          : sql`true`
      ))
      .limit(10)
  : Promise.resolve([]);
```

- [ ] **Step 4: Modify the semantic search to exclude insights**

In the existing vector search (Source 2), add a filter to exclude nodes that are tagged `insight`:

```typescript
sql`NOT EXISTS (SELECT 1 FROM mb_node_tags t2 WHERE t2.node_id = ${nodes.id} AND t2.tag_name = 'insight')`
```

This avoids double-counting insights that were already caught by Source 1.

- [ ] **Step 5: Run both sources in parallel**

Replace the current single-source search with a parallel dual-source:

```typescript
const [insights, rawNodes] = await Promise.all([insightQuery, semanticQuery]);
```

Skip the context if both are empty.

- [ ] **Step 6: Update the LLM prompt structure**

Modify the batch prompt to present insights first with higher importance:

```typescript
const insightsText = insights.length > 0
  ? `**Key Insights (distilled knowledge — high weight):**\n${insights.map(n => `- ${JSON.stringify(n.metadata).slice(0, 300)}`).join('\n')}`
  : '';

const rawText = rawNodes.length > 0
  ? `**Recent Activity (raw notes — supporting context):**\n${rawNodes.map(n => `- [${n.type}] ${JSON.stringify(n.metadata).slice(0, 200)}`).join('\n')}`
  : '';

return `### Context: "${ctx.name}"\nCurrent: ${ctx.content.slice(0, 500)}\n\n${insightsText}\n\n${rawText}`;
```

- [ ] **Step 7: Typecheck**

Run: `pnpm run typecheck`
Expected: PASS

- [ ] **Step 8: Commit**

```bash
git add src/consolidation.ts
git commit -m "feat: stepContexts dual source — insights by tags + raw nodes by semantic search"
```

---

## Chunk 3: Auto-Context Creation + Migration + Cleanup

### Task 5: Auto-create contexts for person/project nodes

**Files:**
- Modify: `src/mcp.ts`

- [ ] **Step 1: Read the create_node handler in mcp.ts**

Find the `create_node` tool handler. It calls `createNode()` and returns the result. There's already a pattern for fire-and-forget cache rebuild for actions.

- [ ] **Step 2: Add auto-context creation after createNode succeeds**

After the existing `createNode()` call and the action cache rebuild, add:

```typescript
// Auto-create context for person/project nodes
if (result.created) {
  const meta = result.metadata as Record<string, unknown>;
  const nodeName = (meta.name as string) ?? '';

  if (type === 'person' && nodeName && !meta.is_user) {
    const ctxName = `person:${nodeName.toLowerCase().trim().replace(/\s+/g, '-')}`;
    const role = (meta.role as string) || (meta.context as string) || '';
    createContext({
      name: ctxName,
      contextType: 'thematic',
      content: `# ${nodeName}\n\n${role || 'Nouvelle personne ajoutée.'}`,
      metadata: { source_node_type: 'person' },
    }, db, env).catch(() => {});
  }

  if (type === 'project' && nodeName) {
    const ctxName = `project:${nodeName.toLowerCase().trim().replace(/\s+/g, '-')}`;
    const desc = (meta.description as string) || '';
    createContext({
      name: ctxName,
      contextType: 'thematic',
      content: `# ${nodeName}\n\n${desc || 'Nouveau projet.'}`,
      metadata: { source_node_type: 'project' },
    }, db, env).catch(() => {});
  }
}
```

**Important:** `createContext` is already imported from contexts.ts (added in previous work).

- [ ] **Step 3: Typecheck + commit**

```bash
pnpm run typecheck
git add src/mcp.ts
git commit -m "feat: auto-create context on person/project node creation"
```

---

### Task 6: Facet cleanup migration

**Files:**
- Modify: `src/contexts.ts`

- [ ] **Step 1: Add the migration function**

```typescript
export async function cleanupPersonFacets(db: Database, env: Env) {
  const done = await getSetting<boolean>('facets_cleaned', db, env);
  if (done) return;

  // Only the is_user person node has synthesized facets
  await db.update(nodes).set({
    metadata: sql`${nodes.metadata} - 'identité' - 'préférences' - 'projets' - 'relations'`,
  }).where(
    sql`${nodes.type} = 'person' AND (${nodes.metadata}->>'is_user')::boolean = true`
  );

  await setSetting('facets_cleaned', true, db, env);
}
```

The `- 'key'` JSONB operator removes a key from a JSONB object in Postgres.

- [ ] **Step 2: Trigger from init_context handler**

In `src/mcp.ts`, in the `init_context` handler, add alongside the existing `migrateToContexts` call:

```typescript
import { cleanupPersonFacets } from "./contexts.js";

// In init_context handler:
await cleanupPersonFacets(db, env);
```

- [ ] **Step 3: Typecheck + commit**

```bash
pnpm run typecheck
git add src/contexts.ts src/mcp.ts
git commit -m "feat: one-time migration to clean synthesized facets from person nodes"
```

---

### Task 7: Update CLAUDE.md + tool descriptions

**Files:**
- Modify: `CLAUDE.md`
- Modify: `src/mcp.ts`

- [ ] **Step 1: Update trigger_consolidation description in mcp.ts**

Find the `trigger_consolidation` tool registration. Update its description to reflect the new pipeline:

Replace any mention of "enriches anchor nodes" with:
```
"Run the consolidation pipeline manually: scores node importance, detects cross-cutting insights, and proposes context updates based on new nodes and insights."
```

- [ ] **Step 2: Update CLAUDE.md pipeline description**

Change the consolidation line from:
```
stepScore → stepInsights → stepConsolidate → stepContexts
```
to:
```
stepScore → stepInsights → stepContexts
```

Remove any mentions of "anchor enrichment" or "stepConsolidate" from Key Patterns.

- [ ] **Step 3: Commit**

```bash
git add CLAUDE.md src/mcp.ts
git commit -m "docs: update pipeline description — remove anchor references"
```

---

### Task 8: Deploy and verify

- [ ] **Step 1: Full typecheck**

```bash
pnpm run typecheck
```

- [ ] **Step 2: Build GUI** (in case any changes affect it)

```bash
cd gui && pnpm run build && cd ..
```

- [ ] **Step 3: Deploy**

```bash
pnpm run deploy
```

- [ ] **Step 4: Verify init_context**

Call `init_context` via MCP — verify the response still has personal, quick_contexts, hot_contexts, actions, context_proposals, playbook.

- [ ] **Step 5: Verify trigger_consolidation**

Call `trigger_consolidation` via MCP — verify the pipeline runs without errors and no longer returns `step2b` / anchor results.

- [ ] **Step 6: Create a test person node**

Create a person node via MCP and verify a `person:name` context is auto-created.

- [ ] **Step 7: Final commit if needed**

```bash
git add -A
git commit -m "fix: post-deploy adjustments for consolidation refactor"
```
