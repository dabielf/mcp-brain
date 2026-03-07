# Temporal Search Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add time-based sorting and filtering to `search_nodes`, plus a `set_setting` MCP tool for timezone config.

**Architecture:** Enhance `searchNodes()` with `sort` and `since` params. `since` dates interpreted using `user_timezone` from `mb_settings`. New `set_setting` tool scoped to timezone only. Error returned if `since` used without timezone configured.

**Tech Stack:** TypeScript, Drizzle ORM, Zod, Cloudflare Workers

---

### Task 1: Update `searchNodes` signature and chronological query path

**Files:**
- Modify: `src/nodes.ts:113-271`

**Step 1: Update function signature**

Add `sort` and `since` params to `searchNodes`:

```typescript
export async function searchNodes(
  query: string | null,  // NOW NULLABLE — no query needed for chronological browse
  type: string | null,
  tagFilter: string[] | null,
  limit: number,
  includeLinks: boolean,
  sort: "relevance" | "newest" | "oldest",
  since: string | null,  // ISO date string e.g. "2026-03-06"
  db: Database,
  env: Env
)
```

**Step 2: Add timezone resolution and `since` filter logic**

At the top of the function body, before any DB query:

```typescript
// Resolve `since` to a UTC Date using user_timezone
let sinceDate: Date | null = null;
if (since) {
  const timezone = await getSetting<string>("user_timezone", db, env);
  if (!timezone) {
    throw new Error(
      "No timezone configured. Ask the user for their location and use set_setting to save their timezone (IANA format, e.g. 'Indian/Reunion') before retrying."
    );
  }
  // Convert bare date in user timezone to UTC
  // "2026-03-06" in "Indian/Reunion" → start of that day in that timezone → UTC
  const localMidnight = new Date(
    new Date(since + "T00:00:00").toLocaleString("en-US", { timeZone: timezone })
  );
  // Reverse: find the UTC instant that corresponds to midnight in the user's timezone
  const formatter = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
  // Simpler approach: use the timezone offset
  sinceDate = new Date(since + "T00:00:00");
  // Get the offset by comparing formatted date
  const utcStr = sinceDate.toLocaleString("sv-SE", { timeZone: "UTC" });
  const localStr = sinceDate.toLocaleString("sv-SE", { timeZone: timezone });
  const utcMs = new Date(utcStr).getTime();
  const localMs = new Date(localStr).getTime();
  const offsetMs = utcMs - localMs;
  sinceDate = new Date(sinceDate.getTime() + offsetMs);
}

if (since) {
  conditions.push(sql`${nodes.createdAt} >= ${sinceDate!.toISOString()}::timestamptz`);
}
```

Actually, the simplest correct approach for Cloudflare Workers (which supports `Intl`):

```typescript
let sinceDate: Date | null = null;
if (since) {
  const timezone = await getSetting<string>("user_timezone", db, env);
  if (!timezone) {
    throw new Error(
      "No timezone configured. Ask the user for their location and use set_setting to save their timezone (IANA format, e.g. 'Indian/Reunion') before retrying."
    );
  }
  // Parse "2026-03-06" as midnight in user's timezone, convert to UTC
  // Create a date at midnight UTC, then adjust for timezone offset
  const naive = new Date(since + "T00:00:00Z");
  // Format that UTC instant in the target timezone to find the offset
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
    hour12: false,
  }).formatToParts(naive);
  const get = (t: string) => parts.find(p => p.type === t)?.value ?? "0";
  const inTz = new Date(`${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}:${get("second")}Z`);
  const offsetMs = inTz.getTime() - naive.getTime();
  sinceDate = new Date(naive.getTime() - offsetMs);
}
```

**Step 3: Add chronological query path (no embedding needed)**

When `sort` is `"newest"` or `"oldest"` and `query` is null, skip embedding entirely:

```typescript
if (sort !== "relevance" && !query) {
  // Pure chronological browse — no embedding needed
  if (sinceDate) {
    conditions.push(sql`${nodes.createdAt} >= ${sinceDate.toISOString()}::timestamptz`);
  }

  const orderDir = sort === "newest" ? sql`${nodes.createdAt} DESC` : sql`${nodes.createdAt} ASC`;

  const rows = await db
    .select({
      id: nodes.id,
      type: nodes.type,
      metadata: nodes.metadata,
      createdAt: nodes.createdAt,
      accessCount: nodes.accessCount,
      lastAccessed: nodes.lastAccessed,
    })
    .from(nodes)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(orderDir)
    .limit(limit);

  // ... tag filtering + link fetching + access count bump (same as existing code)
  // Set score to 0 for chronological results (no semantic relevance)
}
```

**Step 4: Add semantic + time-sorted path**

When `sort` is `"newest"` or `"oldest"` AND `query` is provided, embed the query, filter by cosine > 0.3, then sort by time:

```typescript
if (sort !== "relevance" && query) {
  const vector = await embed(query, env);
  const similarity = sql<number>`1 - (${cosineDistance(nodes.embedding, vector)})`;

  if (sinceDate) {
    conditions.push(sql`${nodes.createdAt} >= ${sinceDate.toISOString()}::timestamptz`);
  }
  // Cosine threshold filter
  conditions.push(sql`1 - (${cosineDistance(nodes.embedding, vector)}) > 0.3`);

  const orderDir = sort === "newest" ? sql`${nodes.createdAt} DESC` : sql`${nodes.createdAt} ASC`;

  const rows = await db
    .select({
      id: nodes.id,
      type: nodes.type,
      metadata: nodes.metadata,
      createdAt: nodes.createdAt,
      cosineScore: similarity,
      accessCount: nodes.accessCount,
      lastAccessed: nodes.lastAccessed,
    })
    .from(nodes)
    .where(and(...conditions))
    .orderBy(orderDir)
    .limit(limit);

  // Use cosineScore as the score (no strength reranking needed)
}
```

**Step 5: Keep existing relevance path**

The existing code path stays for `sort === "relevance"`. Just add the `sinceDate` condition if provided:

```typescript
if (sinceDate) {
  conditions.push(sql`${nodes.createdAt} >= ${sinceDate.toISOString()}::timestamptz`);
}
```

**Step 6: Refactor shared result-building logic**

Extract the tag-fetching, link-fetching, and access-bump logic into a helper to avoid duplicating it across the three paths. Something like:

```typescript
async function buildResults(
  rows: { id: string; type: string; metadata: unknown; createdAt: Date; accessCount: number; lastAccessed: Date | null; score: number }[],
  tagFilter: string[] | null,
  includeLinks: boolean,
  db: Database
) { /* existing logic from lines 177-270 */ }
```

**Step 7: Run typecheck**

Run: `npm run typecheck`
Expected: no errors

**Step 8: Commit**

```bash
git add src/nodes.ts
git commit -m "feat: add sort and since params to searchNodes"
```

---

### Task 2: Update `search_nodes` MCP tool definition

**Files:**
- Modify: `src/mcp.ts:80-94`

**Step 1: Update tool params and description**

```typescript
server.tool(
  "search_nodes",
  "Search the user's personal knowledge graph. Use whenever the user asks about their own ideas, projects, people they know, tasks, saved links, books, or anything they may have previously recorded. Semantic search — works with natural language in French and English. Also supports chronological browsing — use sort='newest' to find recent items, optionally with a query to filter. Trigger phrases: 'what did I save recently', 'latest thoughts about', 'what was I working on yesterday', 'show me recent', 'newest'.",
  {
    query: z.string().optional().describe("Search query (works in French and English). Optional when sort is 'newest' or 'oldest'."),
    type: z.string().optional().describe("Filter by node type"),
    tags: z.array(z.string()).optional().describe("Filter by tags (returns nodes that have at least one of these tags)"),
    limit: z.coerce.number().min(1).max(50).default(10).describe("Max results"),
    include_links: z.boolean().default(false).describe("Include linked nodes in results (default: false for faster, lighter responses)"),
    sort: z.enum(["relevance", "newest", "oldest"]).default("relevance").describe("Sort order: 'relevance' (semantic, default), 'newest', or 'oldest' (chronological)"),
    since: z.string().optional().describe("Only return nodes created on or after this ISO date (e.g. '2026-03-06'). Requires timezone to be configured via set_setting."),
  },
  async ({ query, type, tags, limit, include_links, sort, since }) => {
    // Validate: relevance sort requires a query
    if (sort === "relevance" && !query) {
      return { content: [{ type: "text", text: JSON.stringify({ error: "A query is required when sort is 'relevance'. Provide a search query or use sort='newest' to browse chronologically." }) }] };
    }
    const result = await searchNodes(query ?? null, type ?? null, tags ?? null, limit, include_links, sort, since ?? null, db, env);
    return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
  }
);
```

**Step 2: Run typecheck**

Run: `npm run typecheck`
Expected: no errors

**Step 3: Commit**

```bash
git add src/mcp.ts
git commit -m "feat: add sort/since params to search_nodes MCP tool"
```

---

### Task 3: Add `set_setting` MCP tool

**Files:**
- Modify: `src/mcp.ts` (add new tool, add import for `setSetting`)

**Step 1: Add the tool**

Add import at top of `src/mcp.ts`:
```typescript
import { getSetting, setSetting } from "./settings.js";
```

Add tool after the existing `consolidate_node` tool:

```typescript
server.tool(
  "set_setting",
  "Set a brain configuration value. Currently supports: timezone (IANA format, e.g. 'Indian/Reunion', 'America/New_York', 'Europe/Paris'). Set timezone so the brain can correctly interpret date-based queries like 'what did I save yesterday'. The user only needs to set this once.",
  {
    key: z.enum(["timezone"]).describe("Setting key to update"),
    value: z.string().describe("Setting value (for timezone: IANA timezone string, e.g. 'Indian/Reunion')"),
  },
  async ({ key, value }) => {
    if (key === "timezone") {
      // Validate IANA timezone
      try {
        Intl.DateTimeFormat(undefined, { timeZone: value });
      } catch {
        return { content: [{ type: "text", text: JSON.stringify({ error: `Invalid timezone: "${value}". Use IANA format like 'America/New_York', 'Europe/Paris', 'Indian/Reunion'.` }) }] };
      }
      await setSetting("user_timezone", value, db, env);
      return { content: [{ type: "text", text: JSON.stringify({ ok: true, key: "timezone", value }) }] };
    }
    return { content: [{ type: "text", text: JSON.stringify({ error: `Unknown setting: "${key}". Supported: timezone.` }) }] };
  }
);
```

**Step 2: Run typecheck**

Run: `npm run typecheck`
Expected: no errors

**Step 3: Commit**

```bash
git add src/mcp.ts
git commit -m "feat: add set_setting MCP tool (timezone)"
```

---

### Task 4: Update CLAUDE.md

**Files:**
- Modify: `CLAUDE.md`

**Step 1: Update tool count and tool list**

- Change "MCP server with 11 tools" → "MCP server with 12 tools"
- Change "MCP Tools (11)" → "MCP Tools (12)"
- Add `set_setting` to Utilities line: `Utilities: get_stats, weekly_review, set_setting`

**Step 2: Commit**

```bash
git add CLAUDE.md
git commit -m "docs: update CLAUDE.md for new set_setting tool"
```

---

### Task 5: Manual verification via `npm run dev`

**Step 1: Start dev server**

Run: `npm run dev`

**Step 2: Test chronological browse (no query)**

Call via MCP: `search_nodes(sort: "newest", limit: 5)`
Expected: 5 most recent nodes, sorted by created_at DESC, score = 0

**Step 3: Test chronological + query**

Call via MCP: `search_nodes(query: "openbrain", sort: "newest", since: "2026-03-06")`
Expected: openbrain-related nodes from March 6+, sorted newest first

**Step 4: Test timezone error**

Temporarily delete `user_timezone` from `mb_settings`, then:
Call via MCP: `search_nodes(sort: "newest", since: "2026-03-06")`
Expected: error message about missing timezone

**Step 5: Test set_setting**

Call via MCP: `set_setting(key: "timezone", value: "Indian/Reunion")`
Expected: `{ ok: true, key: "timezone", value: "Indian/Reunion" }`

**Step 6: Test invalid timezone**

Call via MCP: `set_setting(key: "timezone", value: "Not/Real")`
Expected: error about invalid timezone

**Step 7: Retry temporal search after setting timezone**

Call via MCP: `search_nodes(query: "openbrain", sort: "newest", since: "2026-03-06")`
Expected: works now, returns results

**Step 8: Test relevance sort still works (regression)**

Call via MCP: `search_nodes(query: "openbrain")`
Expected: same behavior as before (semantic ranking)

**Step 9: Deploy**

Run: `npm run deploy`

**Step 10: Final commit**

```bash
git add -A
git commit -m "feat: temporal search with sort/since on search_nodes + set_setting tool"
```
