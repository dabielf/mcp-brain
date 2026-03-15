# Core Types & Consolidation v2 Implementation Plan

> **For agentic workers:** REQUIRED: Use superpowers:subagent-driven-development (if subagents available) or superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Declare core types in code, protect them, migrate legacy data, and replace profile synthesis with type-agnostic anchor consolidation.

**Architecture:** New `src/core-types.ts` file owns type definitions + seeding + one-time migration. Protection guards added to type CRUD. `stepProfiles` replaced by `stepConsolidate` that enriches any anchor node (person, project, resource, insight) with new material from shared tags. Module-level flag gates seeding to once per Worker isolate.

**Tech Stack:** TypeScript, Drizzle ORM, postgres.js, Cloudflare Workers AI (embeddings), LLM via `callLLM()`

**Spec:** `docs/superpowers/specs/2026-03-11-core-types-consolidation-v2-design.md`

---

## File Structure

| File | Action | Responsibility |
|------|--------|---------------|
| `src/core-types.ts` | **Create** | CORE_TYPES constant, `isCoreType()`, `ensureCoreTypes()`, seeding, one-time migration |
| `src/types.ts` | Modify | Protection guards on `updateType`, `deleteType` |
| `src/nodes.ts` | Modify | Project auto-tag in `createNode`, semi-dynamic `getStats` |
| `src/consolidation.ts` | Modify | Tag propagation in `stepInsights`, new `stepConsolidate` replacing `stepProfiles`, updated orchestrator |
| `src/mcp.ts` | Modify | Wire `ensureCoreTypes` call, update tool descriptions |
| `src/index.ts` | Modify | Wire `ensureCoreTypes` in `scheduled` handler |

---

## Chunk 1: Core Types Registry & Protection

### Task 1: CORE_TYPES constant and isCoreType helper

**Files:**
- Create: `src/core-types.ts`

- [ ] **Step 1: Create `src/core-types.ts` with the type registry**

```typescript
import type { TypeSchema } from "./validation.js";

export const CORE_TYPES: Record<string, { description: string; schema: TypeSchema }> = {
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

export function isCoreType(name: string): boolean {
  return name in CORE_TYPES;
}
```

- [ ] **Step 2: Typecheck**

Run: `pnpm run typecheck`
Expected: PASS (no errors)

- [ ] **Step 3: Commit**

```bash
git add src/core-types.ts
git commit -m "feat: add CORE_TYPES registry and isCoreType helper"
```

### Task 2: seedCoreTypes function

**Files:**
- Modify: `src/core-types.ts`

- [ ] **Step 1: Add ensureCoreTypes and seedCoreTypes**

Add these imports and functions to `src/core-types.ts`:

```typescript
import { eq, or, sql, inArray, and } from "drizzle-orm";
import { nodeTypes, nodes, nodeLinks, nodeTags, tags as tagsTable } from "./schema.js";
import { embed } from "./ai.js";
import { getSetting, setSetting } from "./settings.js";
import type { Database } from "./database.js";
import type { Env } from "./env.js";

let seeded = false;

export async function ensureCoreTypes(db: Database, env: Env): Promise<void> {
  if (seeded) return;
  await seedCoreTypes(db, env);
  seeded = true;
}

async function seedCoreTypes(db: Database, env: Env): Promise<void> {
  for (const [name, def] of Object.entries(CORE_TYPES)) {
    const [existing] = await db
      .select({ name: nodeTypes.name, description: nodeTypes.description, schema: nodeTypes.schema })
      .from(nodeTypes)
      .where(eq(nodeTypes.name, name));

    if (!existing) {
      const vector = await embed(`${name}: ${def.description}`, env);
      await db.insert(nodeTypes).values({
        name,
        description: def.description,
        schema: def.schema,
        createdAt: new Date(),
        embedding: vector,
      });
      continue;
    }

    const schemaChanged = JSON.stringify(existing.schema) !== JSON.stringify(def.schema);
    const descChanged = existing.description !== def.description;

    if (schemaChanged || descChanged) {
      const updates: Partial<{ description: string; schema: Record<string, unknown>; embedding: number[] }> = {};
      if (schemaChanged) updates.schema = def.schema;
      if (descChanged) {
        updates.description = def.description;
        updates.embedding = await embed(`${name}: ${def.description}`, env);
      }
      await db.update(nodeTypes).set(updates).where(eq(nodeTypes.name, name));
    }
  }

  // One-time migration (see Task 5-7)
  await migrateToV2(db, env);
}

// Placeholder — implemented in Tasks 5-7
async function migrateToV2(_db: Database, _env: Env): Promise<void> {
  // Will be filled in Chunk 2
}
```

- [ ] **Step 2: Typecheck**

Run: `pnpm run typecheck`
Expected: PASS

- [ ] **Step 3: Commit**

```bash
git add src/core-types.ts
git commit -m "feat: add seedCoreTypes with schema drift detection"
```

### Task 3: Wire seeding into request path and scheduled handler

**Files:**
- Modify: `src/index.ts:1-10` (imports)
- Modify: `src/index.ts:14-19` (apiHandler.fetch)
- Modify: `src/index.ts:26-33` (defaultHandler.fetch /mcp branch)
- Modify: `src/index.ts:79-82` (scheduled handler)

- [ ] **Step 1: Wire `ensureCoreTypes` into all entry points in `src/index.ts`**

Call `ensureCoreTypes` in each fetch handler before creating the MCP server. The module-level `seeded` flag ensures it only runs once per isolate — subsequent requests skip immediately.

Add imports at top of `src/index.ts`:

```typescript
import { ensureCoreTypes } from "./core-types.js";
import { createDb } from "./database.js";
```

In the `apiHandler.fetch`:
```typescript
async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const db = createDb(env.SUPABASE_DB_URL);
  await ensureCoreTypes(db, env);
  const server = createMcpBrainServer(env);
  const handler = createMcpHandler(server as any, { route: "/mcp/oauth" });
  return handler(request, env, ctx);
},
```

In the `defaultHandler.fetch`, inside the `/mcp` branch:
```typescript
if (url.pathname === "/mcp" || url.pathname.startsWith("/mcp/message")) {
  const authErr = authenticate(request, env);
  if (authErr) return authErr;
  const db = createDb(env.SUPABASE_DB_URL);
  await ensureCoreTypes(db, env);
  const server = createMcpBrainServer(env);
  const handler = createMcpHandler(server as any);
  return handler(request, env, ctx);
}
```

In the `scheduled` handler:
```typescript
async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
  const db = createDb(env.SUPABASE_DB_URL);
  await ensureCoreTypes(db, env);
  ctx.waitUntil(runConsolidationPipeline(db, env));
},
```

- [ ] **Step 2: Typecheck**

Run: `pnpm run typecheck`
Expected: PASS

- [ ] **Step 3: Commit**

```bash
git add src/index.ts
git commit -m "feat: wire ensureCoreTypes into request handlers and cron"
```

### Task 4: Protection guards on type CRUD

**Files:**
- Modify: `src/types.ts:54-78` (updateType)
- Modify: `src/types.ts:80-100` (deleteType)

- [ ] **Step 1: Add protection to updateType and deleteType**

In `src/types.ts`, add import:
```typescript
import { isCoreType } from "./core-types.js";
```

Add guard at the start of `updateType` (after the function signature, before the existing query):
```typescript
if (isCoreType(name)) {
  throw new Error(`Cannot modify core type "${name}". Core type schemas are managed in code.`);
}
```

Add guard at the start of `deleteType` (after the function signature, before the existing query):
```typescript
if (isCoreType(name)) {
  throw new Error(`Cannot delete core type "${name}". Core types are protected.`);
}
```

- [ ] **Step 2: Typecheck**

Run: `pnpm run typecheck`
Expected: PASS

- [ ] **Step 3: Commit**

```bash
git add src/types.ts
git commit -m "feat: protect core types from modification and deletion"
```

---

## Chunk 2: Data Migration

All migration logic lives inside `migrateToV2()` in `src/core-types.ts`. It runs once, gated by the `core_types_migrated` setting. Everything runs in a single DB transaction.

### Task 5: Resource migration (bookmark/book/video → resource)

**Files:**
- Modify: `src/core-types.ts` (fill in `migrateToV2`)

- [ ] **Step 1: Implement migrateToV2 with resource migration**

Replace the placeholder `migrateToV2` function in `src/core-types.ts`:

```typescript
async function migrateToV2(db: Database, env: Env): Promise<void> {
  const migrated = await getSetting<boolean>("core_types_migrated", db, env);
  if (migrated) return;

  console.log(JSON.stringify({ event: "migration", status: "starting" }));

  await db.transaction(async (tx) => {
    // ── 1. Resource absorbs bookmark/book/video ──
    await tx.execute(sql`
      UPDATE mb_nodes SET type = 'resource', metadata = metadata || '{"resource_type": "link"}'::jsonb
      WHERE type = 'bookmark'
    `);
    await tx.execute(sql`
      UPDATE mb_nodes SET type = 'resource', metadata = metadata || '{"resource_type": "book"}'::jsonb
      WHERE type = 'book'
    `);
    await tx.execute(sql`
      UPDATE mb_nodes SET type = 'resource', metadata = metadata || '{"resource_type": "video"}'::jsonb
      WHERE type = 'video'
    `);
    await tx.execute(sql`
      DELETE FROM mb_node_types WHERE name IN ('bookmark', 'book', 'video')
    `);

    // ── 2. Profile → person (see Task 6) ──
    await migrateProfiles(tx, env);

    // ── 3. Project nodes from tags (see Task 7) ──
    await migrateProjectTags(tx, env);
  });

  await setSetting("core_types_migrated", true, db, env);
  console.log(JSON.stringify({ event: "migration", status: "completed" }));
}

// Placeholder stubs for Tasks 6 and 7
async function migrateProfiles(_tx: Parameters<Parameters<Database["transaction"]>[0]>[0], _env: Env): Promise<void> {}
async function migrateProjectTags(_tx: Parameters<Parameters<Database["transaction"]>[0]>[0], _env: Env): Promise<void> {}
```

Note: The transaction type is verbose. Extract a type alias at the top of the file:

```typescript
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
```

Then use `Transaction` in the stubs.

- [ ] **Step 2: Typecheck**

Run: `pnpm run typecheck`
Expected: PASS

- [ ] **Step 3: Commit**

```bash
git add src/core-types.ts
git commit -m "feat: add migrateToV2 with resource type absorption"
```

### Task 6: Profile → person migration

**Files:**
- Modify: `src/core-types.ts` (fill in `migrateProfiles`)

- [ ] **Step 1: Implement migrateProfiles**

Replace the `migrateProfiles` stub:

```typescript
async function migrateProfiles(tx: Transaction, env: Env): Promise<void> {
  // Read all profile nodes
  const profileNodes = await tx
    .select({ id: nodes.id, metadata: nodes.metadata })
    .from(nodes)
    .where(eq(nodes.type, "profile"));

  if (profileNodes.length === 0) return;

  // Build facet → content map
  const facets = new Map<string, string>();
  for (const p of profileNodes) {
    const meta = p.metadata as Record<string, unknown>;
    const facet = meta.facet as string | undefined;
    const content = meta.content as string | undefined;
    if (facet && content) facets.set(facet, content);
  }

  // Extract user name from identité facet
  const identité = facets.get("identité") ?? "";
  const firstLine = identité.split(/[.\n]/)[0]?.trim() ?? "";
  // Try to extract a name from the first sentence (heuristic: first capitalized words)
  const nameMatch = firstLine.match(/^([A-ZÀ-Ý][a-zà-ÿ]+(?:\s+[A-ZÀ-Ý][a-zà-ÿ]+)*)/);
  const userName = nameMatch?.[1] ?? "User";

  // Find existing person with is_user: true
  const [existingUser] = await tx
    .select({ id: nodes.id, metadata: nodes.metadata })
    .from(nodes)
    .where(and(eq(nodes.type, "person"), sql`(${nodes.metadata}->>'is_user')::boolean = true`));

  const personMeta: Record<string, unknown> = {
    name: existingUser ? (existingUser.metadata as Record<string, unknown>).name : userName,
    is_user: true,
    ...(facets.has("identité") ? { identité: facets.get("identité") } : {}),
    ...(facets.has("préférences") ? { préférences: facets.get("préférences") } : {}),
    ...(facets.has("projets") ? { projets: facets.get("projets") } : {}),
    ...(facets.has("relations") ? { relations: facets.get("relations") } : {}),
  };

  if (existingUser) {
    // Merge facets into existing person
    const merged = { ...(existingUser.metadata as Record<string, unknown>), ...personMeta };
    const vector = await embed(`person: ${merged.name}`, env);
    await tx.update(nodes).set({ metadata: merged, embedding: vector }).where(eq(nodes.id, existingUser.id));
  } else {
    // Create new person node
    const nodeId = crypto.randomUUID();
    const vector = await embed(`person: ${personMeta.name}`, env);
    await tx.insert(nodes).values({
      id: nodeId,
      type: "person",
      metadata: personMeta,
      createdAt: new Date(),
      embedding: vector,
    });
  }

  // Delete profile nodes (tags + links first due to FK constraints)
  const profileIds = profileNodes.map((p) => p.id);
  await tx.delete(nodeTags).where(inArray(nodeTags.nodeId, profileIds));
  await tx.delete(nodeLinks).where(
    or(inArray(nodeLinks.nodeAId, profileIds), inArray(nodeLinks.nodeBId, profileIds))
  );
  await tx.delete(nodes).where(inArray(nodes.id, profileIds));

  // Delete profile type
  await tx.execute(sql`DELETE FROM mb_node_types WHERE name = 'profile'`);
}
```

- [ ] **Step 2: Typecheck**

Run: `pnpm run typecheck`
Expected: PASS

- [ ] **Step 3: Commit**

```bash
git add src/core-types.ts
git commit -m "feat: add profile → person(is_user) migration"
```

### Task 7: Project nodes from tags migration

**Files:**
- Modify: `src/core-types.ts` (fill in `migrateProjectTags`)

- [ ] **Step 1: Implement migrateProjectTags**

Replace the `migrateProjectTags` stub:

```typescript
async function migrateProjectTags(tx: Transaction, env: Env): Promise<void> {
  // Find all tags with kind = 'project'
  const projectTags = await tx
    .select({ name: tagsTable.name })
    .from(tagsTable)
    .where(eq(tagsTable.kind, "project"));

  for (const tag of projectTags) {
    // Check if a project node with this name already exists
    const [existing] = await tx
      .select({ id: nodes.id })
      .from(nodes)
      .where(and(eq(nodes.type, "project"), sql`(${nodes.metadata}->>'name') = ${tag.name}`));

    if (existing) continue;

    const nodeId = crypto.randomUUID();
    const meta = { name: tag.name, status: "active" };
    const vector = await embed(`project: ${tag.name}`, env);

    await tx.insert(nodes).values({
      id: nodeId,
      type: "project",
      metadata: meta,
      createdAt: new Date(),
      embedding: vector,
    });

    // Tag the project node with its own tag
    await tx.insert(nodeTags).values({ nodeId, tagName: tag.name }).onConflictDoNothing();
  }
}
```

- [ ] **Step 2: Typecheck**

Run: `pnpm run typecheck`
Expected: PASS

- [ ] **Step 3: Commit**

```bash
git add src/core-types.ts
git commit -m "feat: add project nodes from tags migration"
```

---

## Chunk 3: Project Auto-Tag & createNode

### Task 8: Project auto-tag on createNode

**Files:**
- Modify: `src/nodes.ts:11-61` (createNode function)

- [ ] **Step 1: Add project auto-tag logic**

In `src/nodes.ts`, after the existing tag resolution loop (line ~50, after `resolvedTags.push(resolved.name)`), add project auto-tag logic. The logic runs after the node is created and tags are resolved.

At the end of `createNode`, before the `return` statement, add:

```typescript
// Auto-tag: project nodes get their name as a tag with kind="project"
if (type === "project" && result.created) {
  const projectName = metadata.name as string | undefined;
  if (projectName) {
    const resolved = await resolveTag(projectName, db, env);
    // Ensure the tag has kind="project"
    await db.update(tags).set({ kind: "project" }).where(eq(tags.name, resolved.name));
    // Tag the node
    await db.insert(nodeTags)
      .values({ nodeId: result.id, tagName: resolved.name })
      .onConflictDoNothing();
    if (!resolvedTags.includes(resolved.name)) {
      resolvedTags.push(resolved.name);
    }
  }
}
```

Also add the import for `tags` table at the top of `nodes.ts` (it's already imported as part of the existing imports — check that `tags` is in the import from `./schema.js`). It is: `import { nodes, nodeTypes, nodeLinks, tags, nodeTags } from "./schema.js";`

- [ ] **Step 2: Typecheck**

Run: `pnpm run typecheck`
Expected: PASS

- [ ] **Step 3: Commit**

```bash
git add src/nodes.ts
git commit -m "feat: auto-tag project nodes with their name as a project tag"
```

---

## Chunk 4: Consolidation v2

### Task 9: stepInsights tag propagation

**Files:**
- Modify: `src/consolidation.ts:116-252` (stepInsights function)

- [ ] **Step 1: Propagate source node tags to insight nodes**

In `stepInsights`, after insight nodes are created and tagged with "insight" + "consolidation", we need to also add tags from their source nodes.

First, batch-fetch tags for all unprocessed nodes (add this after the `unprocessed` query, around line 131):

```typescript
// Batch-fetch tags for processed nodes (needed for tag propagation to insights)
const allUnprocessedIds = unprocessed.map((n) => n.id);
const sourceTagRows = await db
  .select({ nodeId: nodeTags.nodeId, tagName: nodeTags.tagName })
  .from(nodeTags)
  .where(inArray(nodeTags.nodeId, allUnprocessedIds));

const tagsByNodeId = new Map<string, string[]>();
for (const row of sourceTagRows) {
  const arr = tagsByNodeId.get(row.nodeId) ?? [];
  arr.push(row.tagName);
  tagsByNodeId.set(row.nodeId, arr);
}
```

Then, inside the insight creation loop (after the "insight" + "consolidation" tag insertion), add tag propagation. After the existing tag loop at line ~228:

```typescript
// Propagate source node tags to insight (tags already exist in mb_tags since source nodes have them)
const sourceTags = new Set<string>();
for (const srcId of sourceIds) {
  const srcTags = tagsByNodeId.get(srcId) ?? [];
  for (const t of srcTags) sourceTags.add(t);
}
for (const tagName of sourceTags) {
  if (tagName === "insight" || tagName === "consolidation") continue; // already added
  await db
    .insert(nodeTags)
    .values({ nodeId, tagName })
    .onConflictDoNothing();
}
```

Also update the return type to include created insight IDs. Change the function signature return to:

```typescript
Promise<{ insights_created: number; processed_ids: string[]; insight_ids: string[] }>
```

Track insight IDs in an array:
```typescript
const insightIds: string[] = [];
```

Add `insightIds.push(nodeId);` after each insight is created (after `insightsCreated++`).

Update the return statement:
```typescript
return { insights_created: insightsCreated, processed_ids: unprocessedIds, insight_ids: insightIds };
```

- [ ] **Step 2: Typecheck**

Run: `pnpm run typecheck`
Expected: PASS

- [ ] **Step 3: Commit**

```bash
git add src/consolidation.ts
git commit -m "feat: propagate source tags to insight nodes, return insight IDs"
```

### Task 10: stepConsolidate implementation

**Files:**
- Modify: `src/consolidation.ts` (add new function, remove stepProfiles)

- [ ] **Step 1: Add stepConsolidate function**

Add this function in `src/consolidation.ts`, replacing `stepProfiles`. Delete the entire `stepProfiles` function and the `PROFILE_FACETS` constant at the top.

Add import for `CORE_TYPES` at the top:
```typescript
import { CORE_TYPES } from "./core-types.js";
```

Add the new function:

```typescript
const CONSOLIDATION_THRESHOLD = 3;
const MAX_ANCHORS_PER_RUN = 5;

export async function stepConsolidate(
  db: Database,
  env: Env,
  processedIds: string[],
  excludeInsightIds: string[]
): Promise<{ anchors_consolidated: string[] }> {
  if (processedIds.length === 0) return { anchors_consolidated: [] };

  // 1. Collect all tags from processed nodes
  const processedTagRows = await db
    .select({ nodeId: nodeTags.nodeId, tagName: nodeTags.tagName })
    .from(nodeTags)
    .where(inArray(nodeTags.nodeId, processedIds));

  const processedTags = new Set<string>();
  for (const row of processedTagRows) {
    processedTags.add(row.tagName);
  }

  if (processedTags.size === 0) return { anchors_consolidated: [] };

  // 2. Find candidate anchors: person, project, resource + insight thoughts
  //    that share at least one tag with the processed set
  const anchorTypes = ["person", "project", "resource"];
  const tagArray = [...processedTags];

  // Entity anchors (person, project, resource)
  const entityAnchors = await db
    .select({
      id: nodes.id,
      type: nodes.type,
      metadata: nodes.metadata,
      consolidatedAt: nodes.consolidatedAt,
    })
    .from(nodes)
    .innerJoin(nodeTags, eq(nodes.id, nodeTags.nodeId))
    .where(and(inArray(nodes.type, anchorTypes), inArray(nodeTags.tagName, tagArray)))
    .groupBy(nodes.id, nodes.type, nodes.metadata, nodes.consolidatedAt);

  // Insight anchors (thought nodes tagged "insight")
  const insightAnchors = await db
    .select({
      id: nodes.id,
      type: nodes.type,
      metadata: nodes.metadata,
      consolidatedAt: nodes.consolidatedAt,
    })
    .from(nodes)
    .innerJoin(nodeTags, eq(nodes.id, nodeTags.nodeId))
    .where(
      and(
        eq(nodes.type, "thought"),
        sql`${nodes.id} IN (
          SELECT node_id FROM mb_node_tags WHERE tag_name = 'insight'
        )`,
        inArray(nodeTags.tagName, tagArray)
      )
    )
    .groupBy(nodes.id, nodes.type, nodes.metadata, nodes.consolidatedAt);

  const allAnchors = [...entityAnchors, ...insightAnchors];

  // Exclude insights created in this pipeline run
  const excludeSet = new Set(excludeInsightIds);
  const filteredAnchors = allAnchors.filter((a) => !excludeSet.has(a.id));

  if (filteredAnchors.length === 0) return { anchors_consolidated: [] };

  // 3. Fetch tags for each anchor to compute shared tags
  const anchorIds = filteredAnchors.map((a) => a.id);
  const anchorTagRows = await db
    .select({ nodeId: nodeTags.nodeId, tagName: nodeTags.tagName })
    .from(nodeTags)
    .where(inArray(nodeTags.nodeId, anchorIds));

  const tagsByAnchor = new Map<string, Set<string>>();
  for (const row of anchorTagRows) {
    const set = tagsByAnchor.get(row.nodeId) ?? new Set();
    set.add(row.tagName);
    tagsByAnchor.set(row.nodeId, set);
  }

  // 4. Count new material for each anchor
  type ScoredAnchor = (typeof filteredAnchors)[number] & {
    newMaterialCount: number;
    sharedTags: string[];
  };

  const scoredAnchors: ScoredAnchor[] = [];

  for (const anchor of filteredAnchors) {
    const anchorTags = tagsByAnchor.get(anchor.id) ?? new Set();
    const shared = tagArray.filter((t) => anchorTags.has(t));
    if (shared.length === 0) continue;

    // Count processed nodes sharing a tag, filtered by consolidated_at if set
    const dateConditions = anchor.consolidatedAt
      ? [sql`${nodes.createdAt} > ${anchor.consolidatedAt.toISOString()}::timestamptz`]
      : [];

    const newMaterialRows = await db
      .select({ id: nodes.id })
      .from(nodes)
      .innerJoin(nodeTags, eq(nodes.id, nodeTags.nodeId))
      .where(
        and(
          inArray(nodes.id, processedIds),
          inArray(nodeTags.tagName, shared),
          ...dateConditions
        )
      )
      .groupBy(nodes.id);

    if (newMaterialRows.length >= CONSOLIDATION_THRESHOLD) {
      scoredAnchors.push({ ...anchor, newMaterialCount: newMaterialRows.length, sharedTags: shared });
    }
  }

  // 5. Sort: highest material count first, then oldest consolidated_at
  scoredAnchors.sort((a, b) => {
    if (b.newMaterialCount !== a.newMaterialCount) return b.newMaterialCount - a.newMaterialCount;
    const aTime = a.consolidatedAt?.getTime() ?? 0;
    const bTime = b.consolidatedAt?.getTime() ?? 0;
    return aTime - bTime;
  });

  const toConsolidate = scoredAnchors.slice(0, MAX_ANCHORS_PER_RUN);
  const consolidatedIds: string[] = [];

  // 6. Enrich each anchor
  for (const anchor of toConsolidate) {
    try {
      await enrichAnchor(anchor, anchor.sharedTags, processedIds, db, env);
      consolidatedIds.push(anchor.id);
    } catch (err) {
      console.log(JSON.stringify({
        event: "consolidation",
        step: "consolidate",
        error: "enrich_failed",
        anchor_id: anchor.id,
        message: err instanceof Error ? err.message : "unknown",
      }));
    }
  }

  return { anchors_consolidated: consolidatedIds };
}

async function enrichAnchor(
  anchor: { id: string; type: string; metadata: unknown },
  sharedTags: string[],
  processedIds: string[],
  db: Database,
  env: Env
): Promise<void> {
  const anchorMeta = anchor.metadata as Record<string, unknown>;

  // Fetch related processed nodes sharing tags with this anchor
  const relatedRows = await db
    .select({ id: nodes.id, type: nodes.type, metadata: nodes.metadata })
    .from(nodes)
    .innerJoin(nodeTags, eq(nodes.id, nodeTags.nodeId))
    .where(and(inArray(nodes.id, processedIds), inArray(nodeTags.tagName, sharedTags)))
    .groupBy(nodes.id, nodes.type, nodes.metadata)
    .limit(20);

  if (relatedRows.length === 0) return;

  // Get type schema
  const typeSchema = CORE_TYPES[anchor.type]?.schema ?? {};
  const isInsight = anchor.type === "thought";

  // Fetch schemas for related node types
  const relatedTypes = [...new Set(relatedRows.map((n) => n.type))];
  const typeRows = await db
    .select({ name: nodeTypes.name, schema: nodeTypes.schema })
    .from(nodeTypes)
    .where(inArray(nodeTypes.name, relatedTypes));
  const typeSchemas = Object.fromEntries(typeRows.map((t) => [t.name, t.schema as Record<string, unknown>]));

  const relatedText = relatedRows
    .map((n, i) => {
      const schema = typeSchemas[n.type] ?? {};
      return `[${i + 1}] ${buildEmbedText(n.type, n.metadata as Record<string, unknown>, schema)}`;
    })
    .join("\n");

  // Build LLM prompt based on anchor type
  const schemaDesc = Object.entries(typeSchema)
    .map(([k, v]) => `${k} (${(v as { type: string }).type}${(v as { primary?: boolean }).primary ? ", primary — DO NOT modify" : ""})`)
    .join(", ");

  const systemPrompt = isInsight
    ? `You refine an insight in a personal knowledge graph based on new evidence.
Given the current insight and new related nodes, produce an updated version that is stronger, more nuanced, or better supported.

Current insight: ${JSON.stringify(anchorMeta)}

Rules:
- Preserve the core observation, refine with new evidence
- Write coherent prose, same language as the source
- Return JSON only: {"content": "refined insight text"}
- If nothing meaningful to add, return {"content": null}`
    : `You enrich a node in a personal knowledge graph based on related nodes.
Given the target node and new material, update its metadata fields with synthesized information.

Target (${anchor.type}): ${JSON.stringify(anchorMeta)}
Schema fields: ${schemaDesc}

Rules:
- Only update fields from the schema (except the primary field — never modify it)
- Synthesize information from multiple sources, don't just copy
- Write coherent prose for text fields, same language as the source
- Return JSON only: {"updates": {"field": "new value", ...}}
- If nothing meaningful to add, return {"updates": {}}`;

  const raw = await callLLM(
    [
      { role: "system", content: systemPrompt },
      { role: "user", content: relatedText },
    ],
    4096,
    env,
    db
  );

  const cleaned = cleanJsonResponse(raw);
  let newMeta = { ...anchorMeta };

  try {
    const parsed = JSON.parse(cleaned);

    if (isInsight) {
      // Insight: update content field
      if (parsed.content && parsed.content !== null) {
        newMeta.content = parsed.content;
      } else {
        // Nothing to update, just touch consolidated_at
        await db.update(nodes).set({ consolidatedAt: new Date() }).where(eq(nodes.id, anchor.id));
        return;
      }
    } else {
      // Entity: merge updates, protect primary field
      const updates = parsed.updates ?? {};
      const primaryField = Object.entries(typeSchema).find(([, v]) => (v as { primary?: boolean }).primary)?.[0];
      if (primaryField) delete updates[primaryField];

      if (Object.keys(updates).length === 0) {
        await db.update(nodes).set({ consolidatedAt: new Date() }).where(eq(nodes.id, anchor.id));
        return;
      }

      newMeta = { ...anchorMeta, ...updates };
    }
  } catch {
    console.log(JSON.stringify({ event: "consolidation", step: "consolidate", error: "parse_failed", anchor_id: anchor.id }));
    return;
  }

  // Re-embed and update — NEVER touch pipelineProcessedAt
  const embedText = buildEmbedText(anchor.type, newMeta, typeSchema as Record<string, unknown>);
  const vector = await embed(embedText, env);
  await db
    .update(nodes)
    .set({ metadata: newMeta, embedding: vector, consolidatedAt: new Date() })
    .where(eq(nodes.id, anchor.id));
}
```

- [ ] **Step 2: Typecheck**

Run: `pnpm run typecheck`
Expected: PASS

- [ ] **Step 3: Commit**

```bash
git add src/consolidation.ts
git commit -m "feat: add stepConsolidate for type-agnostic anchor enrichment"
```

### Task 11: Update orchestrator

**Files:**
- Modify: `src/consolidation.ts:422-488` (runConsolidationPipeline)

- [ ] **Step 1: Replace stepProfiles with stepConsolidate in orchestrator**

Delete the `PROFILE_FACETS` constant (if not already removed in Task 10).

Update `runConsolidationPipeline` return type and body:

```typescript
export async function runConsolidationPipeline(
  db: Database,
  env: Env
): Promise<{
  skipped: boolean;
  step1?: { scored: number };
  step2a?: { insights_created: number };
  step2b?: { anchors_consolidated: string[] };
  ms: number;
}> {
  const t0 = Date.now();

  // Check concurrency lock
  const lock = await getSetting<string>("consolidation_lock", db, env);
  if (lock) {
    const lockTime = new Date(lock).getTime();
    if (!isNaN(lockTime) && Date.now() - lockTime < 5 * 60 * 1000) {
      console.log(
        JSON.stringify({
          event: "consolidation",
          status: "skipped",
          reason: "lock_active",
          lock_age_ms: Date.now() - lockTime,
        })
      );
      return { skipped: true, ms: Date.now() - t0 };
    }
  }

  // Acquire lock
  await setSetting("consolidation_lock", new Date().toISOString(), db, env);

  try {
    // Step 1: Score importance
    const step1 = await stepScore(db, env);
    console.log(JSON.stringify({ event: "consolidation", step: "score", result: step1 }));

    // Step 2a: Detect insights
    const step2a = await stepInsights(db, env);
    console.log(JSON.stringify({ event: "consolidation", step: "insights", result: { insights_created: step2a.insights_created, processed: step2a.processed_ids.length } }));

    // Step 2b: Consolidate anchors (fed by IDs from step 2a, exclude fresh insights)
    const step2b = await stepConsolidate(db, env, step2a.processed_ids, step2a.insight_ids);
    console.log(JSON.stringify({ event: "consolidation", step: "consolidate", result: step2b }));

    return {
      skipped: false,
      step1,
      step2a: { insights_created: step2a.insights_created },
      step2b,
      ms: Date.now() - t0,
    };
  } finally {
    // Release lock
    await setSetting("consolidation_lock", "", db, env);
  }
}
```

- [ ] **Step 2: Typecheck**

Run: `pnpm run typecheck`
Expected: PASS

- [ ] **Step 3: Commit**

```bash
git add src/consolidation.ts
git commit -m "feat: replace stepProfiles with stepConsolidate in pipeline orchestrator"
```

---

## Chunk 5: Stats & MCP Descriptions

### Task 12: Semi-dynamic getStats

**Files:**
- Modify: `src/nodes.ts:467-548` (getStats function)

- [ ] **Step 1: Replace hardcoded breakdowns with semi-dynamic approach**

Import `CORE_TYPES` at the top of `nodes.ts`:
```typescript
import { CORE_TYPES } from "./core-types.js";
```

Replace the `getStats` function body (after the type count loop) with semi-dynamic breakdowns:

```typescript
export async function getStats(
  db: Database
): Promise<{
  total_nodes: number;
  nodes_by_type: Record<string, number>;
  status_breakdown: Record<string, Record<string, number>>;
  total_links: number;
  total_tags: number;
}> {
  const typeCountRows = await db
    .select({ type: nodes.type, count: count() })
    .from(nodes)
    .groupBy(nodes.type);

  const nodesByType: Record<string, number> = {};
  let totalNodes = 0;
  for (const row of typeCountRows) {
    nodesByType[row.type] = row.count;
    totalNodes += row.count;
  }

  const statusBreakdown: Record<string, Record<string, number>> = {};

  // Semi-dynamic: for each core type with nodes, find boolean/enum fields
  for (const [typeName, def] of Object.entries(CORE_TYPES)) {
    if (!nodesByType[typeName]) continue;

    for (const [field, fieldDef] of Object.entries(def.schema)) {
      if (fieldDef.primary) continue;

      if (fieldDef.type === "boolean") {
        const rows = await db
          .select({
            val: sql<string>`COALESCE(${nodes.metadata}->>'${sql.raw(field)}', '${sql.raw(String(fieldDef.default ?? "false"))}')`,
            count: count(),
          })
          .from(nodes)
          .where(eq(nodes.type, typeName))
          .groupBy(sql`COALESCE(${nodes.metadata}->>'${sql.raw(field)}', '${sql.raw(String(fieldDef.default ?? "false"))}')`);

        const breakdown: Record<string, number> = {};
        for (const r of rows) {
          const label = r.val === "true" ? field : `not_${field}`;
          breakdown[label] = (breakdown[label] ?? 0) + r.count;
        }
        if (!statusBreakdown[typeName]) statusBreakdown[typeName] = {};
        Object.assign(statusBreakdown[typeName], breakdown);
      }

      if (fieldDef.type === "enum" && fieldDef.values) {
        const rows = await db
          .select({
            val: sql<string>`COALESCE(${nodes.metadata}->>'${sql.raw(field)}', '${sql.raw(String(fieldDef.default ?? "unknown"))}')`,
            count: count(),
          })
          .from(nodes)
          .where(eq(nodes.type, typeName))
          .groupBy(sql`COALESCE(${nodes.metadata}->>'${sql.raw(field)}', '${sql.raw(String(fieldDef.default ?? "unknown"))}')`);

        const breakdown: Record<string, number> = {};
        for (const r of rows) breakdown[r.val] = r.count;
        if (!statusBreakdown[typeName]) statusBreakdown[typeName] = {};
        Object.assign(statusBreakdown[typeName], breakdown);
      }
    }
  }

  // Special case: thought insight/regular (tag-based, not metadata)
  if (nodesByType["thought"]) {
    const [insightRow] = await db
      .select({ count: count() })
      .from(nodes)
      .innerJoin(nodeTags, eq(nodes.id, nodeTags.nodeId))
      .where(and(eq(nodes.type, "thought"), eq(nodeTags.tagName, "insight")));
    const insightCount = insightRow?.count ?? 0;
    if (!statusBreakdown["thought"]) statusBreakdown["thought"] = {};
    statusBreakdown["thought"].insight = insightCount;
    statusBreakdown["thought"].regular = (nodesByType["thought"] ?? 0) - insightCount;
  }

  const [linkCount] = await db.select({ count: count() }).from(nodeLinks);
  const [tagCount] = await db.select({ count: count() }).from(tags);

  return {
    total_nodes: totalNodes,
    nodes_by_type: nodesByType,
    status_breakdown: statusBreakdown,
    total_links: linkCount?.count ?? 0,
    total_tags: tagCount?.count ?? 0,
  };
}
```

- [ ] **Step 2: Typecheck**

Run: `pnpm run typecheck`
Expected: PASS

- [ ] **Step 3: Commit**

```bash
git add src/nodes.ts
git commit -m "feat: semi-dynamic getStats breakdowns from core type schemas"
```

### Task 13: MCP tool descriptions and CLAUDE.md updates

**Files:**
- Modify: `src/mcp.ts` (tool descriptions)
- Modify: `CLAUDE.md` (update tool count and type info)

- [ ] **Step 1: Update create_node description**

In `src/mcp.ts`, update the `create_node` tool description to mention core types:

```typescript
description: "Save something to the user's brain. Available core types: action, goal, thought, person, resource, project. Use list_types to see all types including custom ones. Auto-deduplicates, resolves tags, and auto-links to related nodes. Always share what was created (new vs deduped) so the user knows.",
```

- [ ] **Step 2: Update search_nodes description**

Update `search_nodes` description to mention core types:

```typescript
description: "Search the user's personal knowledge graph. Core types: action, goal, thought, person, resource, project. Semantic search — works with natural language in French and English. Set include_links to true when you need to see how results connect. Also supports chronological browsing — use sort='newest' to find recent items. Trigger phrases: 'what did I save recently', 'what was I working on', 'show me recent'.",
```

- [ ] **Step 3: Update trigger_consolidation description**

```typescript
description: "Manually trigger the consolidation pipeline — scores node importance, detects cross-cutting insights, and enriches anchor nodes (person, project, resource, insights) with new material. Normally runs hourly via cron.",
```

- [ ] **Step 4: Update CLAUDE.md**

Update the MCP Tools section to reflect:
- `profile` type no longer exists
- `resource` replaces bookmark/book/video
- `project` is a core type
- Consolidation pipeline now does stepScore → stepInsights → stepConsolidate
- Core types are protected from modification/deletion

- [ ] **Step 5: Typecheck**

Run: `pnpm run typecheck`
Expected: PASS

- [ ] **Step 6: Commit**

```bash
git add src/mcp.ts CLAUDE.md
git commit -m "docs: update MCP tool descriptions and CLAUDE.md for core types v2"
```

### Task 14: Deploy and verify

- [ ] **Step 1: Deploy**

Run: `pnpm run deploy`
Expected: Successful deployment. The first request will trigger `ensureCoreTypes` which seeds 6 core types and runs the one-time migration.

- [ ] **Step 2: Verify seeding**

Call `list_types` via MCP. Expected: all 6 core types present (action, goal, thought, person, resource, project). No `bookmark`, `book`, `video`, or `profile` types.

- [ ] **Step 3: Verify migration**

- Check that bookmark/book/video nodes are now `resource` type with appropriate `resource_type` field
- Check that profile nodes are gone and their content lives on the `person` node with `is_user: true`
- Check that project tags have corresponding project nodes

- [ ] **Step 4: Verify protection**

- Try `update_type("action", ...)` → should error
- Try `delete_type("thought")` → should error
- `create_type("task", ...)` → should resolve to `action` via dedup (no error)

- [ ] **Step 5: Commit any fixes**

If any issues found, fix and commit.
