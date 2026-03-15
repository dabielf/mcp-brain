# MCP Brain

A persistent memory layer that transforms your AI from a disposable freelancer — a new stranger every conversation — into a true daily partner. It knows who you are, what you're working on, and how things have evolved. No more todo apps, no more project management tools — just talk to your brain.

It connects to any MCP-compatible client: Claude Code, Claude.ai, ChatGPT, local LLMs — the brain stays the same regardless of which AI you're talking to. Your data is yours, portable, and provider-independent.

**Target users:** Built with neurodivergent users in mind (executive function support, context persistence), but useful to anyone who wants a real "Jarvis" — solo devs, entrepreneurs juggling multiple projects, anyone tired of repeating themselves to their AI. Tech-aware enough for a ChatGPT Plus or Claude Pro subscription, but not necessarily comfortable with terminal tools. The experience should feel like a natural conversation, not like operating a database.

**SaaS trajectory:** Currently single-user, but architecture decisions are made with multi-tenant SaaS in mind. The pitch: turn your AI tools into a personal assistant that truly knows you — and keep your data portable if you switch providers or go local.

## Stack

- **Runtime:** Cloudflare Workers (TypeScript)
- **DB:** Supabase Postgres + pgvector (Drizzle ORM + postgres.js)
- **AI:** Swappable via `ai_provider` setting — Workers AI (default) or Gemini 3.1 Flash Lite. BGE-M3 for embeddings (always Workers AI). LLM calls routed through `callLLM()` / `callLLMForDedup()`.
- **MCP:** `@modelcontextprotocol/sdk` + `agents`

## Structure

- `src/index.ts` — entry point: OAuth provider, MCP handler
- `src/mcp.ts` — MCP server with 23 tools (trigger_consolidation, search with min_importance, set_setting with ai_provider, manage_context, init_context)
- `src/nodes.ts` — node CRUD, search, stats, consolidation
- `src/types.ts` — node type CRUD
- `src/dedup.ts` — 3-tier dedup (node types, nodes, tags)
- `src/validation.ts` — metadata schema validation
- `src/ai.ts` — AI provider abstraction: callLLM, callLLMForDedup, embed, Gemini REST client
- `src/contexts.ts` — context CRUD, semantic search, KV init cache, migration
- `src/consolidation.ts` — hourly pipeline: importance scoring, cross-cutting insights, anchor consolidation, context updates
- `src/auth.ts` — authentication helpers
- `src/schema.ts` — Drizzle schema (7 tables with pgvector, prefixed mb_)
- `src/database.ts` — Supabase connection
- `src/context.ts` — initContext (KV-first), legacy quick context helpers (redirected to contexts.ts)
- `src/env.ts` — Env interface, constants

## Design Philosophy

- **The brain is invisible.** The end user should never see node IDs, tool names, or JSON. They just talk. The AI remembers, saves, connects, and surfaces — all behind the scenes. If the user has to learn how the system works, we've failed.
- **Agent-first design.** The AI agent is the only interface. Every tool name, parameter, and description is optimized for agent discoverability. The agent must intuitively know which tool to call and how, without documentation. Fewer, more capable tools beat many specialized ones. Descriptions include trigger phrases. Param names are self-explanatory.
- **Proactive, not reactive.** The brain saves things worth remembering without being asked. It surfaces relevant context when it matters. It corrects itself when corrected. The user shouldn't have to manage their own memory.
- **Always ask: "how would an agent use this?"** before adding tools, params, or features. And: "would the user need to know this exists?" — if yes, rethink the design.

## Key Patterns

- All LLM calls go through `callLLM()` or `callLLMForDedup()` in `ai.ts` — routes to Workers AI or Gemini based on `ai_provider` setting
- Embeddings always use Workers AI BGE-M3 regardless of provider
- Response parsing handles both `response.response` and `response.choices` formats
- Embeddings stored as `vector(1024)` columns with HNSW indexes
- Similarity = `1 - cosineDistance()` (pgvector `<=>` returns distance 0-2)
- 3-tier dedup: exact match → cosine >0.85 auto-merge → 0.5-0.85 LLM confirm → create new
- No classifier — the AI assistant decides what nodes/types to create
- NodeType schemas validate metadata on create/update (extra fields always allowed)
- No auto-linking — connections computed live via vector search (explore_connections)
- Consolidation pipeline (hourly cron): stepScore → stepInsights → stepConsolidate → stepContexts
- Core types (action, goal, thought, person, resource, project) are code-managed via `src/core-types.ts` and protected from modification/deletion
- `mb_node_links` table kept for manual links only (via link_manager)
- `drizzle-kit push` doesn't work with Supabase pooler — use raw SQL via postgres.js
- All table names prefixed with `mb_` for Supabase readability
- **Context system**: persistent living summaries in `mb_contexts` (separate from nodes). Dual storage: DB for persistence/search, KV (`INIT:cache`) for instant init. Three types: personal (always hot), quick (handoff), thematic (projects/topics). Consolidation proposes `pending_updates`; agent reviews with user.
- **KV-first init**: `init_context` reads one KV key for all hot contexts + open actions. Zero DB queries on warm path. Cache rebuilt on any context/action mutation.
- `init_context` returns: `{personal, quick_contexts[], hot_contexts[], actions[], playbook}`. All from KV cache except playbook (DB).
- Quick-context functions in `src/context.ts` still use legacy KV directly. New code should use `manage_context` instead. Legacy `CTX:` KV prefix kept for backward compat.

## Schema (7 tables)

- `mb_node_types` — name (PK), description, schema (jsonb), embedding
- `mb_nodes` — id (uuid PK), type (FK), metadata (jsonb), embedding, importance (real), consolidated_at, pipeline_processed_at (timestamptz)
- `mb_node_links` — node_a_id + node_b_id (composite PK), label, metadata (jsonb)
- `mb_tags` — name (PK), embedding
- `mb_node_tags` — node_id + tag_name (composite PK)
- `mb_playbooks` — name (PK), description, content, embedding
- `mb_contexts` — name (PK), context_type (personal|quick|thematic), content, pending_updates (jsonb), metadata (jsonb), embedding, last_touched, pinned (bool)

## MCP Tools (23)

Type management: create_type, list_types, update_type, delete_type
Node CRUD: create_node, search_nodes (unified: nodes + contexts), update_node, delete_node, batch_update
Graph: link_manager, explore_connections
Discovery: list_tags, update_tag, forgotten_nodes, trigger_consolidation
Utilities: get_stats, set_setting (timezone, ai_provider)
Context: manage_context (replaces manage_quick_context for new usage)
Session: manage_quick_context (legacy, redirects to manage_context), init_context
Playbooks: list_playbooks, load_playbook, manage_playbook

## Bindings (Env)

`AI`, `BRAIN_KV`, `OAUTH_KV` (same namespace, required by oauth-provider lib), `SUPABASE_DB_URL` (secret), `BRAIN_API_KEY` (secret), `GEMINI_API_KEY` (secret, optional)

## Commands

- `pnpm run dev` — local dev
- `pnpm run deploy` — deploy to Cloudflare
- `pnpm run typecheck` — tsc --noEmit

## Auth

All endpoints require OAuth or `Authorization: Bearer <BRAIN_API_KEY>`.

## Git

- **Main branch:** `master` (not `main` — `main` is an empty placeholder)
