# GUI for mcp-brain — Design Spec

## Overview

A visual management interface for mcp-brain, integrated into the existing Cloudflare Worker. Primary audience: François (power user / daily driver). Secondary: future SaaS users.

Three core purposes:
1. **Visual exploration** — browse nodes, see connections as a graph, understand the brain's structure at a glance
2. **Type management** — manage actions (kanban), projects (cards + counters), people (cards + facets), resources (links + future files)
3. **Monitoring & debug** — stats, consolidation pipeline health, forgotten nodes, type breakdown

## Stack

- **Frontend**: React + Vite + TailwindCSS + shadcn/ui + React Router
- **Graph**: React Flow (2D force-directed, interactive nodes/edges)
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

- `/mcp/*` → MCP handler (existing, unchanged)
- `/api/*` → REST API (new)
- `/*` → static assets (GUI SPA, with SPA fallback to index.html)

### REST API (`src/api.ts`)

Thin wrappers over existing business logic functions. All routes except auth require valid session cookie.

**Auth:**
- `POST /api/auth/login` — validate API key (timing-safe), return HttpOnly cookie with signed JWT (24h TTL)
- `POST /api/auth/logout` — clear cookie

**Nodes:**
- `GET /api/nodes` — search_nodes (query params: query, type, tags, sort, limit, min_importance, since)
- `GET /api/nodes/:id` — get node by ID + links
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
- `GET /api/settings` — get current settings (timezone, ai_provider)
- `PATCH /api/settings` — set_setting

### Authentication

1. Login page → POST API key → Worker validates (timing-safe comparison)
2. On success: set cookie `HttpOnly, Secure, SameSite=Strict`, JWT signed with secret derived from `BRAIN_API_KEY`, TTL 24h
3. All `/api/*` routes (except `/api/auth/*`) check cookie via middleware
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

- **Command palette** (⌘K) — semantic search across all nodes, tags, types
- **Filter bar** — toggle by type (color-coded pills: action, thought, person, goal, project, resource)
- **Sort** — newest, relevance (with query), importance
- **Node list** — left panel, each row shows: title/content, type badge, tags, importance, relative date
- **Detail panel** — right slide-in on click: full metadata, editable tags, edit/delete buttons, related nodes (cosine similarity)
- **Bulk actions** — multi-select → merge, tag, delete

### 3. Graph

Interactive force-directed graph using React Flow.

- **Focus node** — graph centers on a selected node, shows connections radiating outward
- **Depth control** — slider (1-4) controlling how many levels of connections to display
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
- **Kanban columns**: Pending → In Progress → Resolved
- **Cards show**: content, priority (border color), due date, tags
- **Drag & drop** between columns to change status (updates node metadata)
- **Overdue highlight** — red border/text for past-due actions
- **Filters**: priority, tags
- **Inline edit** — click any field to modify
- **+ New action** — form with content, priority, due_date

### 5. Projects

Cards view for project nodes.

- **Card shows**: project name, status badge (active/completed/paused), importance
- **Counters**: number of related nodes (by tag match), number of pending actions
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
- **Files section** (AutoRAG placeholder):
  - Upload zone (drag & drop) — disabled/coming-soon state for now
  - File list — name, type, size, upload date, indexation status
  - Each file linked to its resource node
- **When AutoRAG is implemented**: upload to R2 → creates resource node → AI Search indexes → searchable from Explorer

### 8. Pipeline

Dashboard for monitoring brain health.

- **Stats cards** (top row): total nodes, pending actions, last consolidation time, average importance
- **Consolidation history**: list of recent runs showing status of each step (stepScore → stepInsights → stepConsolidate) with ✓/✗/⊘
- **Type breakdown**: horizontal bar chart showing node count per type
- **Forgotten nodes**: horizontal scroll of cards showing low-importance / never-accessed nodes
- **Requires backend addition**: store consolidation run results in KV for history display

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

## Backend Changes Required

1. **`src/api.ts`** (new) — REST API routes wrapping existing functions
2. **`src/index.ts`** — add routing for `/api/*` and static asset serving
3. **`src/auth.ts`** — add JWT session cookie creation/validation
4. **`wrangler.jsonc`** — add static assets config
5. **`package.json`** — add workspace for `gui/`
6. **Consolidation logging** — store run results in `BRAIN_KV` for Pipeline view history

## Out of Scope (for now)

- AutoRAG file upload backend (R2 + AI Search integration)
- Multi-user / multi-tenant
- Subscription / billing (Stripe)
- Mobile-responsive design (desktop-first)
- Real-time updates (WebSocket) — polling or manual refresh is fine for MVP
- Playbook management UI
