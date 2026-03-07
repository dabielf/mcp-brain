# Batch Update Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add a `batch_update` MCP tool to add/remove tags on multiple nodes in one call.

**Architecture:** Single new function `batchUpdate` in `nodes.ts`, registered as `batch_update` in `mcp.ts`. Reuses `resolveTag` for dedup. No re-embedding — tags are in a separate join table.

**Tech Stack:** Drizzle ORM, Zod schemas, existing `resolveTag` from `dedup.ts`

---

### Task 1: Add `batchUpdate` function to `nodes.ts`

**Files:**
- Modify: `src/nodes.ts` (add function at end of file, before closing)

**Step 1: Add the function**

Add this export at the end of `src/nodes.ts`:

```typescript
export async function batchUpdate(
  nodeIds: string[],
  addTagNames: string[],
  removeTagNames: string[],
  db: Database,
  env: Env
): Promise<{
  ok: true;
  updated: number;
  skipped: string[];
  tags_added: string[];
  tags_removed: string[];
}> {
  // Validate nodes exist
  const existingNodes = await db
    .select({ id: nodes.id })
    .from(nodes)
    .where(inArray(nodes.id, nodeIds));
  const existingIds = new Set(existingNodes.map(n => n.id));
  const skipped = nodeIds.filter(id => !existingIds.has(id));
  const validIds = nodeIds.filter(id => existingIds.has(id));

  if (validIds.length === 0) {
    return { ok: true, updated: 0, skipped, tags_added: [], tags_removed: [] };
  }

  // Resolve add tags (dedup)
  const resolvedAddTags: string[] = [];
  for (const tag of addTagNames) {
    const resolved = await resolveTag(tag, db, env);
    resolvedAddTags.push(resolved.name);
  }

  // Add tags
  for (const nodeId of validIds) {
    for (const tagName of resolvedAddTags) {
      await db.insert(nodeTags)
        .values({ nodeId, tagName })
        .onConflictDoNothing();
    }
  }

  // Remove tags
  for (const nodeId of validIds) {
    for (const tagName of removeTagNames) {
      await db.delete(nodeTags).where(
        and(eq(nodeTags.nodeId, nodeId), eq(nodeTags.tagName, tagName))
      );
    }
  }

  return {
    ok: true,
    updated: validIds.length,
    skipped,
    tags_added: resolvedAddTags,
    tags_removed: removeTagNames,
  };
}
```

**Step 2: Run typecheck**

Run: `npm run typecheck`
Expected: PASS (no errors)

**Step 3: Commit**

```bash
git add src/nodes.ts
git commit -m "feat: add batchUpdate function for bulk tag operations"
```

---

### Task 2: Register `batch_update` MCP tool

**Files:**
- Modify: `src/mcp.ts` (add import + tool registration)

**Step 1: Update import**

In `src/mcp.ts` line 6, add `batchUpdate` to the import from `./nodes.js`:

```typescript
import { createNode, searchNodes, updateNode, deleteNode, getStats, listTags, updateTag, linkManager, weeklyReview, forgottenNodes, exploreConnections, consolidateNode, batchUpdate } from "./nodes.js";
```

**Step 2: Register the tool**

Add this block after the `consolidate_node` registration (after line 241) and before `set_setting`:

```typescript
  server.registerTool(
    "batch_update",
    {
      description: "Add or remove tags on multiple nodes at once. Use when the user wants to tag or untag several items — e.g. 'tag all these with openbrain', 'remove the misc tag from my actions'. Requires node IDs from a prior search. Trigger phrases: 'batch tag', 'tag all', 'tag these', 'untag', 'remove tag from all'.",
      inputSchema: {
        node_ids: z.array(z.string()).min(1).max(50).describe("Node IDs to update (max 50, from a prior search)"),
        add_tags: z.array(z.string()).default([]).describe("Tags to add to all specified nodes"),
        remove_tags: z.array(z.string()).default([]).describe("Tags to remove from all specified nodes"),
      },
    },
    async ({ node_ids, add_tags, remove_tags }) => {
      if (add_tags.length === 0 && remove_tags.length === 0) {
        return { content: [{ type: "text", text: JSON.stringify({ error: "At least one of add_tags or remove_tags must be non-empty." }) }] };
      }
      const result = await batchUpdate(node_ids, add_tags, remove_tags, db, env);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );
```

**Step 3: Run typecheck**

Run: `npm run typecheck`
Expected: PASS

**Step 4: Commit**

```bash
git add src/mcp.ts
git commit -m "feat: register batch_update MCP tool for bulk tagging"
```

---

### Task 3: Update CLAUDE.md tool count

**Files:**
- Modify: `CLAUDE.md` (update tool count from 17 to 18, add batch_update to tool list)

**Step 1: Update tool count and list**

- Change `## MCP Tools (17)` to `## MCP Tools (18)`
- Add `batch_update` to the Utilities line: `Utilities: get_stats, weekly_review, set_setting, batch_update`

**Step 2: Commit**

```bash
git add CLAUDE.md
git commit -m "docs: update CLAUDE.md with batch_update tool"
```

---

### Task 4: Deploy and verify

**Step 1: Deploy**

Run: `npm run deploy`
Expected: successful deployment

**Step 2: Manual verification**

Test via MCP client:
1. `search_nodes(query: "openbrain", limit: 3)` — get some node IDs
2. `batch_update(node_ids: [id1, id2, id3], add_tags: ["test-batch"])` — verify tags added
3. `batch_update(node_ids: [id1, id2, id3], remove_tags: ["test-batch"])` — verify tags removed
4. `batch_update(node_ids: ["nonexistent"], add_tags: ["x"])` — verify skipped list works
