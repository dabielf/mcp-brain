# init_context — Single-Call Initialization

## Problem

Cold start init makes 5+ sequential MCP calls (4 search_nodes + load_playbook), each with its own Workers→Supabase round-trip. Takes ~1 minute. Quick-context check adds another call on top.

## Solution

A single `init_context` MCP tool that handles everything server-side with parallel DB queries.

## Tool Signature

```typescript
init_context(playbook?: string) // default: "daily-focus", null to skip
```

## Flow

1. KV list quick-contexts (CTX: prefix)
2. If **one context** → load it, return `mode: "quick_context"` with full content
3. If **multiple** → return `mode: "pick_context"` with summary list (agent asks user which to resume, then calls `manage_quick_context(action: "load")`)
4. If **none** → `Promise.all()` of 5 parallel queries + playbook load, return `mode: "cold_start"`

## Response Structures

```json
{
  "mode": "quick_context",
  "context": { "label": "...", "project": "...", "status": "...", "summary": "...", "next_steps": [...], "open_questions": [...], "relevant_files": [...], "saved_at": "..." }
}
```

```json
{
  "mode": "pick_context",
  "quick_contexts": [
    { "label": "...", "project": "...", "status": "...", "saved_at": "..." }
  ]
}
```

```json
{
  "mode": "cold_start",
  "profiles": [...],
  "recent": [...],
  "actions": [...],
  "insights": [...],
  "playbook": { "name": "daily-focus", "content": "..." } | null
}
```

## Server-Side Implementation

- Quick-context check: KV list + optional KV get (fast, no DB)
- Cold start queries run via `Promise.all()`:
  - `searchNodes(null, "profile", null, 4, false, "newest", null, null, db, env)`
  - `searchNodes(null, null, null, 10, false, "newest", null, null, db, env)`
  - `searchNodes(null, "action", null, 5, false, "newest", null, null, db, env)`
  - `searchNodes(null, null, ["insight"], 3, false, "newest", null, null, db, env)`
  - `loadPlaybook(playbook, db)` (if playbook param is not null)
- Hardcoded limits: 4 profiles, 10 recent, 5 actions, 3 insights

## Prompt Changes

Init in all system prompts simplifies to:
```
init_context()
// → if mode=quick_context: resume directly
// → if mode=pick_context: ask user which to resume, then manage_quick_context(load)
// → if mode=cold_start: use profiles/recent/actions/insights/playbook naturally
```

## What This Replaces

The 5-call sequential init:
1. manage_quick_context(list)
2. search_nodes(type: "profile", ...)
3. search_nodes(sort: "newest", ...)
4. search_nodes(type: "action", ...)
5. search_nodes(tags: ["insight"], ...)
6. load_playbook("daily-focus")

## Out of Scope

- No changes to manage_quick_context (save/load/list/clear still works independently)
- No changes to search_nodes or loadPlaybook internals
- No changes to the consolidation pipeline
