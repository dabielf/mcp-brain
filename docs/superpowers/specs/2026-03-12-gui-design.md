# GUI for mcp-brain — Design Spec

## Overview

A visual management interface for mcp-brain, integrated into the existing Cloudflare Worker. Primary audience: François (power user / daily driver). Secondary: future SaaS users.

Three core purposes:
1. **Visual exploration** — browse nodes, see connections as a graph, understand the brain's structure at a glance
2. **Type management** — manage actions (kanban), projects (cards + counters), people (cards + facets), resources (links + future files)
3. **Monitoring & debug** — stats, consolidation pipeline health, forgotten nodes, type breakdown

## Stack

- **Frontend**: React + Vite + TailwindCSS + shadcn/ui + React Router
- **Graph**: React Flow + `d3-force` for layout (React Flow handles rendering/interactions, d3-force computes force-directed positions)
- **Deployment**: Integrated into existing Worker — Vite builds to static assets served by the Worker
- **No new infrastructure** — same Worker, same DB, same bindings

## Architecture

### Project structure

```
mcp-brain/
├── src/                  # Backend (existing)
│   ├── api.ts            # NEW — REST API routes
│   ├── auth.ts           # existing + session cookie/JWT
│   ├── index.ts          # existing + routing /api/*, static assets
│   └── ...
├── gui/                  # NEW — React frontend
│   ├── src/
│   │   ├── components/   # shadcn/ui + custom components
│   │   ├── pages/        # route-level components
│   │   ├── lib/          # api client, utils, hooks
│   │   └── main.tsx
│   ├── package.json
│   ├── vite.config.ts
│   └── tsconfig.json
├── wrangler.jsonc        # add: assets config for gui/dist
└── package.json          # workspace: ["gui"]
```

### Routing (Worker)

The existing `index.ts` uses `OAuthProvider` which wraps all routing. The `defaultHandler` currently handles `/authorize`. We add routing inside `defaultHandler`:

- `/mcp/*` → MCP handler (existing, unchanged — handled by `OAuthProvider.apiRoute`)
- `/api/*` → REST API (new, inside `defaultHandler`)
- `/*` → static assets (GUI SPA, handled by Workers Static Assets)

**Static assets config** in `wrangler.jsonc`:
```jsonc
{
  "assets": {
    "directory": "./gui/dist",
    "binding": "ASSETS",
    "run_worker_first": true  // Worker handles /mcp/*, /api/*, /authorize first; unmatched requests fall through to static assets
  }
}
```

With `run_worker_first: true`, the Worker processes all requests first. If no route matches, it calls `env.ASSETS.fetch(request)` to serve static files. SPA fallback (serving `index.html` for client-side routes) is handled by the `not_found_handling` config or by the Worker explicitly.

### REST API (`src/api.ts`)

Thin wrappers over existing business logic functions. All routes except auth require valid session cookie.

**Auth:**
- `POST /api/auth/login` — validate API key (timing-safe), return HttpOnly cookie with signed JWT (24h TTL)
- `POST /api/auth/logout` — clear cookie

**Nodes:**
- `GET /api/nodes` — search_nodes (query params: query, type, tags, sort, limit, min_importance, since)
- `GET /api/nodes/:id` — get node by ID + links (**new function needed** — no `getNodeById()` exists; implement as simple `db.select().where(eq(id))` + join tags + join links)
- `POST /api/nodes` — create_node
- `PATCH /api/nodes/:id` — update_node
- `DELETE /api/nodes/:id` — delete_node
- `POST /api/nodes/batch` — batch_update

**Graph:**
- `GET /api/connections/:id` — explore_connections (query params: limit)

**Types & Tags:**
- `GET /api/types` — list_types
- `GET /api/tags` — list_tags

**Stats & Pipeline:**
- `GET /api/stats` — get_stats
- `GET /api/forgotten` — forgotten_nodes
- `POST /api/consolidation/trigger` — trigger_consolidation

**Settings:**
- `GET /api/settings` — get all settings (**new function needed** — current `getSetting()` is per-key; implement `getAllSettings()` that queries all from KV)
- `PATCH /api/settings` — set_setting

### Authentication

1. Login page → POST API key → Worker validates (timing-safe comparison)
2. On success: set cookie `HttpOnly, Secure, SameSite=Strict`, JWT signed via HMAC-SHA256 using `crypto.subtle.sign` with `BRAIN_API_KEY` as the key, TTL 24h. Use `jose` library or manual `crypto.subtle` (no native JWT in Workers).
3. All `/api/*` routes (except `/api/auth/*`) check cookie via middleware. On 401 → frontend redirects to login.
4. Logout = clear cookie

## Layout

Sidebar + main content area (Notion/Linear pattern).

```
┌──────────┬─────────────────────────────────┐
│ Sidebar  │  Main content area              │
│          │                                  │
│ Explorer │  (varies by active view)         │
│ Graph    │                                  │
│ ──────── │                                  │
│ Actions  │                                  │
│ Projects │                                  │
│ People   │                                  │
│ Resources│                                  │
│ ──────── │                                  │
│ Pipeline │                                  │
│ Settings │                                  │
└──────────┴─────────────────────────────────┘
```

Sidebar is fixed, always visible. Dark theme throughout.

## Views

### 1. Login

Simple centered form — API key input, submit. Redirects to Explorer on success.

### 2. Explorer

The main hub for browsing all nodes regardless of type.

- **Command palette** (⌘K) — two-stage search: instant text prefix filtering as you type, semantic search (embedding) on Enter. Avoids embedding API call per keystroke.
- **Filter bar** — toggle by type (color-coded pills: action, thought, person, goal, project, resource)
- **Sort** — newest, relevance (with query), importance
- **Node list** — left panel, each row shows: title/content, type badge, tags, importance, relative date
- **Detail panel** — right slide-in on click: full metadata, editable tags, edit/delete buttons, related nodes (cosine similarity)
- **Bulk actions** — multi-select → tag, delete (merge is complex and deferred — would require metadata precedence rules, re-linking, cleanup)

### 3. Graph

Interactive graph using React Flow (rendering/interactions) + d3-force (layout computation).

- **Focus node** — graph centers on a selected node, shows connections radiating outward
- **Depth control** — slider (1-3) controlling how many levels of connections to display. Depth > 1 requires a **new backend endpoint** `GET /api/graph/:id?depth=2&limit=50` that does server-side recursive expansion (fetch connections, then connections of connections) to avoid N+1 client calls. Server caps total nodes returned to prevent explosion.
- **Visual encoding**:
  - Node color = type (same colors as Explorer pills)
  - Node size = importance
  - Edge thickness = cosine similarity score
  - Edge labels = similarity score (on hover or always, TBD)
- **Interactions**:
  - Click node → refocus graph on that node
  - Double-click → open detail panel
  - Scroll → zoom, drag → pan
  - Type filter → toggle node types on/off
- **Entry from Explorer** — "Show in graph" action on any node opens Graph centered on it
- **Info overlay** (bottom-left) — shows focus node name, connection count, type breakdown

### 4. Actions

Dedicated view for action nodes with kanban layout.

- **Toggle**: list view / board view (kanban)
- **Kanban columns**: Pending → Resolved (two columns). The current action schema only has `resolved: boolean` — no "in_progress" state. Adding a status enum would be a schema migration affecting MCP tools and agent behavior. Keep it simple for MVP; can add status enum later if needed.
- **Cards show**: content, priority (border color), due date, tags
- **Drag & drop** between columns to change status (updates node metadata)
- **Overdue highlight** — red border/text for past-due actions
- **Filters**: priority, tags
- **Inline edit** — click any field to modify
- **+ New action** — form with content, priority, due_date

### 5. Projects

Cards view for project nodes.

- **Card shows**: project name, status badge (active/completed/paused), importance
- **Counters**: number of related nodes (by tag match), number of pending actions. Fetched via a single batched endpoint `GET /api/projects/stats` that returns counts for all projects in one query (avoid per-card N+1).
- **Click card** → navigates to Explorer filtered by that project's tag
- **Edit inline** — status, name, metadata

### 6. People

Cards view for person nodes.

- **Card shows**: avatar (initial letter, colored), name, summary, importance
- **"you" badge** on is_user nodes
- **Click card** → detail panel with all metadata facets (identité, préférences, projets, relations for is_user)
- **Edit inline** — all metadata fields
- **Near-match indicator** — visual flag on nodes that have `near_match` field

### 7. Resources

Unified view for resource nodes + future file management.

- **Filter tabs**: All / Links / Files
- **Links/bookmarks** — cards/list showing title, URL, tags, importance
- **Files placeholder** — "Coming soon" banner explaining future file management (R2 + AI Search). No disabled UI — just a note. Actual file UI will be designed when AutoRAG is implemented.

### 8. Pipeline

Dashboard for monitoring brain health.

- **Stats cards** (top row): total nodes, pending actions, last consolidation time, average importance
- **Consolidation history**: list of recent runs showing status of each step (stepScore → stepInsights → stepConsolidate) with ✓/✗/⊘
- **Type breakdown**: horizontal bar chart showing node count per type
- **Forgotten nodes**: horizontal scroll of cards showing low-importance / never-accessed nodes
- **Requires backend addition**: store consolidation run results in `BRAIN_KV` (key: `PIPELINE:<ISO timestamp>`, value: JSON summary of step results, TTL: 7 days, keep last 50 runs max)

### 9. Settings

Simple form view.

- **Timezone** — dropdown or text input
- **AI provider** — select (workers-ai / gemini)
- **API key** — display (masked), copy button
- **Future SaaS**: subscription management, account settings

## Shared Components

- **Detail panel** — slide-in from right, shared across Explorer and typed views. Shows full metadata, editable fields, tags, related nodes.
- **Command palette** (⌘K) — available on all views. Semantic search, quick navigation to any node.
- **Dark theme** — consistent dark palette throughout. Colors per type:
  - thought: `#8b8baa`
  - action: `#e8a44a`
  - person: `#4ac0e8`
  - goal: `#5ae85a`
  - project: `#e85a8a`
  - resource: `#c8a45a`

## URL Routes (frontend)

```
/login
/explorer
/graph/:nodeId?
/actions
/projects
/people
/resources
/pipeline
/settings
```

Default route `/` redirects to `/explorer`. All routes require auth (redirect to `/login` if no valid cookie).

## Error Handling

- **API errors** → toast notifications (shadcn `sonner` or similar)
- **Empty search results** → "No nodes found" with suggestion to adjust filters
- **401 (expired cookie)** → auto-redirect to login
- **Validation errors** (node update) → inline error on the field
- **Consolidation lock active** → disabled trigger button with "Pipeline running..." message
- **Network errors** → toast with retry option

## Pagination

All list endpoints support offset-based pagination: `?offset=0&limit=20`. Frontend implements infinite scroll or "Load more" button. Default limit: 20 nodes per page.

## Backend Changes Required

1. **`src/api.ts`** (new) — REST API routes wrapping existing functions
2. **`src/index.ts`** — add routing for `/api/*` inside `defaultHandler`, serve static assets via `env.ASSETS.fetch()` for unmatched routes
3. **`src/auth.ts`** — add JWT session cookie creation/validation (using `crypto.subtle` HMAC-SHA256)
4. **`src/nodes.ts`** — add `getNodeById()` function
5. **`src/settings.ts`** — add `getAllSettings()` function
6. **`src/nodes.ts`** — add `getGraphData(nodeId, depth, limit)` for multi-level graph expansion
7. **`src/consolidation.ts`** — log run results to `BRAIN_KV` after each pipeline execution
8. **`wrangler.jsonc`** — add `assets` config with `run_worker_first: true`
9. **`pnpm-workspace.yaml`** (new) — add `gui/` to workspace packages
10. **`gui/`** (new) — React frontend project

## Out of Scope (for now)

- AutoRAG file upload backend (R2 + AI Search integration)
- Multi-user / multi-tenant
- Subscription / billing (Stripe)
- Mobile-responsive design (desktop-first)
- Real-time updates (WebSocket) — polling or manual refresh is fine for MVP
- Playbook management UI
