# Temporal Search for search_nodes

## Problem

`search_nodes` ranks purely by semantic similarity + strength boost. There's no way to ask "what did I save yesterday?" or "latest thoughts about X" without using `weekly_review`, which dumps everything from the last 7 days with no filtering.

## Design

### 1. Enhanced `search_nodes` — two new params

**`sort`**: `"relevance"` (default) | `"newest"` | `"oldest"`

- `"relevance"` — current behavior (cosine similarity + strength boost)
- `"newest"` — sort by `created_at DESC`
- `"oldest"` — sort by `created_at ASC`

**`since`**: ISO date string (e.g. `"2026-03-06"`)

- Filters nodes to only those created on or after this date
- Bare dates (no time) are interpreted in the user's configured timezone (stored in `mb_settings` as `user_timezone`)
- Full ISO datetimes with offset are used as-is

**Behavior matrix:**

| sort | query | behavior |
|------|-------|----------|
| `relevance` | yes | Current behavior (cosine + strength). `since` filters pre-query. |
| `relevance` | no | Error — semantic search needs a query. |
| `newest` | yes | Cosine > 0.3 threshold filter, then sort by `created_at DESC`. |
| `newest` | no | Pure chronological browse. No embedding call. |
| `oldest` | yes | Cosine > 0.3 threshold filter, then sort by `created_at ASC`. |
| `oldest` | no | Pure chronological browse. No embedding call. |

**Timezone handling:**

- `since` dates are interpreted using `user_timezone` from `mb_settings`
- If `since` is provided but no `user_timezone` is configured, return an error: `"No timezone configured. Ask the user for their location and use set_setting to save their timezone (IANA format, e.g. 'Indian/Reunion') before retrying."`
- DB stores all timestamps in UTC; conversion happens server-side

### 2. New `set_setting` tool

Scoped tool for brain configuration. Currently only supports `timezone`.

**Params:**
- `key`: enum — `"timezone"` (extensible later)
- `value`: string — IANA timezone (e.g. `"Indian/Reunion"`, `"America/Chicago"`)

**Validation:** Reject invalid IANA timezone strings.

**Description:** `"Set a brain configuration value. Currently supports: timezone (IANA format, e.g. 'Indian/Reunion', 'America/New_York'). Set timezone so the brain can correctly interpret date-based queries like 'what did I save yesterday'."`

### 3. Tool description update for `search_nodes`

Add trigger phrases: "what did I save recently", "latest thoughts about", "what was I working on yesterday", "show me recent", "newest".

## Agent flow (first-time)

1. User: "what was I excited about yesterday?"
2. Agent calls `search_nodes(query: "excited", sort: "newest", since: "2026-03-06")`
3. Server returns error: "No timezone configured..."
4. Agent asks user: "Where are you located so I can set your timezone?"
5. User: "La Reunion"
6. Agent calls `set_setting(key: "timezone", value: "Indian/Reunion")`
7. Agent retries `search_nodes` — works
8. Timezone is persisted — never asked again

## Files to modify

- `src/nodes.ts` — update `searchNodes` to handle `sort`, `since`, timezone conversion
- `src/mcp.ts` — add `sort`/`since` params to `search_nodes` tool, add `set_setting` tool, update description
- `src/settings.ts` — already has `getSetting`/`setSetting`, no changes needed
- `CLAUDE.md` — update tool count (11 -> 12)
