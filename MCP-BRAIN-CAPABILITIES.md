# MCP Brain — Complete Capabilities Document

> A personal second brain that lives in the cloud. Talk to it. It remembers.

MCP Brain is a personal knowledge graph that any AI assistant can use as long-term memory. It runs on Cloudflare Workers, stores everything in Postgres with semantic vector search, and exposes 22 tools via the Model Context Protocol (MCP). You don't organize anything. You don't maintain anything. You just talk — and it remembers, connects, and resurfaces what matters.

---

## Table of Contents

- [Core Philosophy](#core-philosophy)
- [Architecture Overview](#architecture-overview)
- [Complete Tool Reference](#complete-tool-reference)
- [Intelligent Features](#intelligent-features)
- [Use Cases — General](#use-cases--general)
- [Use Cases — Neurodivergent Community](#use-cases--neurodivergent-community)
- [Integration Patterns](#integration-patterns)
- [Technical Specifications](#technical-specifications)

---

## Core Philosophy

**Agent-first design.** MCP Brain is not a UI you maintain — it's infrastructure your AI assistant uses behind the scenes. The AI decides what to save, how to tag it, and when to surface it. You just have a conversation.

**Everything is a node.** Thoughts, tasks, people, books, bookmarks, goals, habits — any concept gets stored as a node with typed metadata, semantic embedding, and automatic connections to related nodes.

**Zero maintenance.** Nodes auto-deduplicate. Tags auto-resolve. Links form automatically based on semantic similarity. Access patterns are tracked silently. Forgotten ideas resurface on their own. The system maintains itself.

**Portable memory.** Because it's MCP, your brain works with Claude, ChatGPT, Gemini, open-source models — any AI that speaks the protocol. Your data is never locked into one provider.

---

## Architecture Overview

```
You ↔ AI Assistant ↔ MCP Protocol ↔ MCP Brain (Cloudflare Worker)
                                          ↓
                                    Supabase Postgres
                                    + pgvector (1024-dim)
                                    + HNSW indexes
                                          ↓
                                    Workers AI
                                    - BGE-M3 (embeddings, multilingual)
                                    - QWQ-32B (synthesis/consolidation)
                                    - GPT-OSS-20B (dedup confirmation)
```

**Stack:**
- **Runtime:** Cloudflare Workers (TypeScript) — globally distributed, zero cold starts
- **Database:** Supabase Postgres + pgvector — semantic vector search at scale
- **AI Models:** Cloudflare Workers AI — embeddings, reasoning, dedup
- **Protocol:** MCP (Model Context Protocol) — universal AI tool interface
- **ORM:** Drizzle — type-safe SQL

**Database Schema (6 tables):**
- `mb_node_types` — type definitions with schemas and embeddings
- `mb_nodes` — all nodes with metadata, embeddings, access tracking
- `mb_node_links` — bidirectional semantic links between nodes
- `mb_tags` — tag registry with kinds (tag, project)
- `mb_node_tags` — node-to-tag associations
- `mb_playbooks` — stored behavioral playbooks for AI assistants

---

## Complete Tool Reference

### Type Management

#### `create_type`
Define a new kind of node in the brain.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `name` | string | yes | Type name in lowercase (e.g. 'recipe', 'goal', 'habit') |
| `description` | string | yes | What this type represents |
| `schema` | object | no | Metadata schema defining expected fields with types, defaults, required flags |

**Schema field types:** `string`, `boolean`, `date`, `enum`, `array`, `number`

Each type can define a `primary` field — the main text representation used for search, dedup, and summarization. For example, a `thought` type's primary field is `content`; a `person` type's primary field is `name`.

Auto-deduplicates: if you try to create a type that already exists or is semantically identical to an existing type, it reuses the existing one instead of creating a duplicate.

#### `list_types`
List all available node types with their schemas. No parameters. Returns every type with its name, description, schema, and creation date.

#### `update_type`
Update a type's description or schema.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `name` | string | yes | The type to update |
| `description` | string | no | New description |
| `schema` | object | no | New schema (replaces existing) |

Re-embeds automatically when the description changes.

#### `delete_type`
Delete a node type. Fails safely if any nodes of that type still exist.

---

### Node CRUD

#### `create_node`
Save something to the brain. The core operation.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `type` | string | yes | Node type (must exist) |
| `metadata` | object | yes | Node data — must include the type's primary field |
| `tags` | array | no | Tags for categorization |

**What happens on create:**
1. **Validation** — metadata checked against type schema (required fields, types, defaults applied)
2. **Deduplication** — 3-tier check prevents duplicates (exact match → cosine >0.85 auto-merge → 0.5-0.85 LLM confirmation → create new)
3. **Embedding** — node text embedded as 1024-dim vector via BGE-M3 (multilingual)
4. **Tag resolution** — tags auto-deduped against existing tags (same 3-tier process)
5. **Auto-linking** — new node compared to all existing nodes; links formed for cosine similarity in 0.5-0.92 range
6. **Optional auto-consolidation** — linked entity nodes can be automatically enriched

**Trigger phrases:** "remember this", "save this", "note that", "add a task", or any time the user shares something worth storing.

#### `search_nodes`
Search the knowledge graph. The most used tool.

| Parameter | Type | Required | Default | Description |
|-----------|------|----------|---------|-------------|
| `query` | string | conditional | — | Natural language search (required for relevance sort) |
| `type` | string | no | — | Filter by node type |
| `tags` | array | no | — | Filter by tags (OR logic — matches any) |
| `limit` | number | no | 10 | Max results (1-50) |
| `include_links` | boolean | no | false | Include connected nodes in results |
| `sort` | enum | no | relevance | `relevance`, `newest`, or `oldest` |
| `since` | string | no | — | ISO date filter (e.g. '2026-03-06') |

**Three search modes:**

1. **Relevance** (default) — semantic similarity blended with access strength. Formula: `0.9 × cosine_score + 0.1 × strength`. Strength combines access frequency (log scale) with recency (30-day half-life). Finds what's most meaningfully related to your query, weighted toward things you actively use.

2. **Chronological + query** — finds semantically relevant nodes, ordered by time. "Show me recent thoughts about coaching" → relevance-filtered, newest-first.

3. **Chronological browse** — no semantic filter, pure time order. "What did I save this week?" → newest first, all types.

**Access tracking:** Every search result gets its access count bumped and last-accessed timestamp updated. This feeds back into the relevance scoring — frequently accessed nodes rank higher. Fire-and-forget (non-blocking).

**Link hydration:** When `include_links=true`, each result includes up to 10 connected nodes (score ≥ 0.4) with type, label, summary (100 chars), and link score.

**Multilingual:** BGE-M3 embeddings support French, English, and 100+ languages natively. Search in whatever language you think in.

#### `update_node`
Update a node's metadata or tags.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `node_id` | string | yes | Node to update |
| `metadata` | object | no | Fields to add/update (merged with existing) |
| `tags` | array | no | New tag list (replaces all existing tags) |

Metadata is **merged**, not replaced — new fields are added, existing fields are updated, unmentioned fields are preserved. Re-embeds automatically. Tags are resolved through the dedup system.

#### `delete_node`
Permanently delete a node, its links, and tag associations.

#### `batch_update`
Add or remove tags on multiple nodes at once.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `node_ids` | array | yes | Node IDs to update (max 50) |
| `add_tags` | array | no | Tags to add to all nodes |
| `remove_tags` | array | no | Tags to remove from all nodes |

Efficient bulk operation for organizing and re-categorizing. Tags are resolved through the dedup system.

---

### Graph Management

#### `link_manager`
Manually create or remove links between nodes.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `action` | enum | yes | `link` or `unlink` |
| `node_a_id` | string | yes | First node |
| `node_b_id` | string | yes | Second node |
| `label` | string | no | Relationship label (e.g. 'authored_by', 'blocks', 'inspired_by') |
| `metadata` | object | no | Extra data on the link |

Links are bidirectional. Score is automatically calculated from cosine similarity between node embeddings. Labels allow typed relationships beyond generic "related to".

#### `explore_connections`
Explore a node's full connection graph.

| Parameter | Type | Required | Default | Description |
|-----------|------|----------|---------|-------------|
| `node_id` | string | yes | — | Node to explore |
| `sort` | enum | no | strongest | `strongest` or `weakest` |
| `min_score` | number | no | — | Minimum link score (0-1) |
| `max_score` | number | no | — | Maximum link score (0-1) |
| `limit` | number | no | 20 | Max connections (1-50) |

**Sort by `weakest`** to find surprising, non-obvious connections — the loose associations that spark creativity. Sort by `strongest` to see the core cluster around an idea.

---

### Tag Management

#### `list_tags`
List all tags with usage counts.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `type` | string | no | Only show tags used on this node type |
| `kind` | string | no | Filter by kind: `tag` or `project` |

Tags with `kind: "project"` represent active projects. This creates a natural project management layer without dedicated project infrastructure.

#### `update_tag`
Rename a tag or change its kind.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `name` | string | yes | Current tag name |
| `new_name` | string | no | New name (renames everywhere) |
| `kind` | string | no | New kind (`tag` or `project`) |

Renaming propagates to all nodes. Useful for fixing typos or evolving taxonomy.

---

### Discovery

#### `forgotten_nodes`
Surface neglected nodes — things saved but never revisited.

| Parameter | Type | Required | Default | Description |
|-----------|------|----------|---------|-------------|
| `type` | string | no | — | Filter by type |
| `limit` | number | no | 10 | Max results (1-50) |

Orders by: least accessed → least recently accessed → oldest created. Designed to resurface buried ideas, abandoned tasks, forgotten contacts. The antidote to "out of sight, out of mind."

#### `consolidate_node`
Enrich a node by extracting facts from its connections.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `node_id` | string | yes | Node to consolidate |

**How it works:**
1. Reads all linked nodes
2. Uses QWQ-32B to extract factual attributes from the connections
3. Merges new attributes into the node's metadata (never touches the primary field)
4. Re-embeds the enriched node
5. Decays link scores to prevent re-extraction of stale info

**Example:** A `person` node with just a name, linked to 15 `thought` nodes from conversations → consolidation extracts their role, interests, relationship context, key topics discussed — all automatically.

#### `get_stats`
Brain statistics: total nodes by type, total links, total tags.

---

### Settings & Utilities

#### `set_setting`
Configure the brain.

| Setting | Format | Purpose |
|---------|--------|---------|
| `timezone` | IANA string (e.g. `Europe/Paris`) | Enables date-based queries ("what did I save yesterday") |
| `ai_provider` | `workers-ai` or `gemini` | Switch the AI backend for LLM calls |

#### `manage_quick_context`
Ephemeral session handoff between agent windows.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `action` | enum | yes | `save`, `load`, `list`, or `clear` |
| `label` | string | conditional | Context label (required for save/load/clear, auto-generated by agent) |
| `project` | string | no | Project name |
| `status` | string | no | Current status (e.g. 'in-progress', 'blocked') |
| `summary` | string | conditional | Rich session summary (required for save) |
| `next_steps` | array | no | Concrete next steps |
| `open_questions` | array | no | Unresolved questions |
| `relevant_files` | array | no | Key file paths |

**How it works:**
- Contexts are stored in Cloudflare KV with a 24h TTL — they auto-expire
- On "sync": the agent writes a summary of the current session as a quick-context
- On "init": the agent checks for active contexts first — if found, it proposes resuming, skipping the heavy brain search
- Labels are auto-generated by the agent (e.g. `mcp-brain-kv-feature`, `kontrol-design-v2`)
- `save` overwrites if the same label exists — use this to update an ongoing context
- `clear` removes a context when the work is done

**Why this matters:** Working memory doesn't survive between sessions. Quick-context bridges that gap — when you switch agent windows or start a new conversation, the new agent picks up exactly where the last one left off. No more "what were we doing?"

#### `init_context`
Single-call initialization for every conversation. Replaces the multi-step init sequence with one server-side call.

| Parameter | Type | Required | Default | Description |
|-----------|------|----------|---------|-------------|
| `playbook` | string \| null | no | `"daily-focus"` | Playbook to load on cold start (null to skip) |

**Returns one of three modes:**

1. **`quick_context`** — One active quick-context found. Returns the full context object. Resume directly.
2. **`pick_context`** — Multiple quick-contexts found. Returns a summary list. Ask the user which to resume, then load with `manage_quick_context(action: "load")`.
3. **`cold_start`** — No quick-contexts. Returns parallel-fetched profiles (4), recent nodes (10), pending actions (5), insights (3), and the loaded playbook. Use this data naturally to inform the conversation.

**Why this matters:** Cold start init used to require 5+ sequential MCP calls, each with a Workers→Supabase round-trip. `init_context` does everything server-side with `Promise.all()`, reducing init from ~1 minute to a single call.

---

### Playbooks

Playbooks are stored behavioral instructions that an AI assistant can load and adopt. They transform the assistant's personality, workflow, or domain expertise for the duration of a conversation.

#### `list_playbooks`
List all available playbooks with descriptions.

#### `load_playbook`
Load a playbook's full content. The AI assistant adopts the playbook's instructions as its behavior.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `name` | string | yes | Playbook name to load |

#### `manage_playbook`
Create, update, or delete playbooks.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `action` | enum | yes | `create`, `update`, or `delete` |
| `name` | string | yes | Playbook name (lowercase slug) |
| `description` | string | conditional | What the playbook does (required for create) |
| `content` | string | conditional | Full markdown content (required for create) |

---

## Intelligent Features

### 3-Tier Deduplication

Every entity type (node types, nodes, tags) goes through the same dedup pipeline:

```
Input → Exact Match? → Yes → Reuse existing
                    → No  → Cosine > 0.85? → Yes → Auto-merge (silent)
                                            → No  → Cosine > 0.5? → Yes → LLM confirms match?
                                                                                → Yes → Merge
                                                                                → No  → Create new
                                                                  → No  → Create new
```

**Why this matters:** You never have to worry about duplicates. Say "remember that the API uses REST" today and "note: the API is REST-based" next week — the system recognizes these as the same thought and merges them instead of creating noise.

### Semantic Auto-Linking

When a node is created, it's automatically compared to every existing node in the brain. Links form in the 0.5-0.92 cosine similarity range:

- **Below 0.5:** Too dissimilar — no connection
- **0.5 - 0.92:** The sweet spot — meaningfully related but distinct ideas
- **Above 0.92:** So similar it's probably a duplicate (handled by dedup)

This means your knowledge graph builds itself. Save a thought about "burnout recovery strategies" and it automatically connects to your existing nodes about therapy, energy management, and that book you saved about rest.

### Blended Relevance Scoring

Search doesn't just find semantically similar nodes — it factors in how actively you use them:

```
final_score = 0.9 × semantic_similarity + 0.1 × strength
strength = log2(access_count + 1) × recency_factor
recency = 1 / (1 + days_since_last_access / 30)
```

Nodes you frequently access and recently touched rank higher than equally relevant but neglected nodes. Your brain naturally surfaces what's currently important to you.

### Consolidation with Decay

The consolidation system uses AI to synthesize knowledge across connections:

1. A `person` node linked to 20 `thought` nodes gets enriched with extracted attributes
2. After extraction, link scores decay (default: × 0.7) to prevent stale re-reads
3. New links from fresh conversations restore relevance naturally

This creates a living profile that evolves with your interactions.

### Multilingual Embeddings

BGE-M3 (BAAI) supports 100+ languages natively. Save a thought in French, search for it in English — it just works. Mix languages freely within the same brain. No configuration needed.

---

## Use Cases — General

### Personal Knowledge Management
- **Capture ideas** as they come — no categorization needed, just dump and forget
- **Rediscover connections** between ideas from different contexts (work project links to a book note from 6 months ago)
- **Build profiles** on anything — people, companies, technologies — that enrich automatically over time
- **Track decisions** with full context ("we chose X over Y because Z") — searchable months later

### Task & Project Management
- **Actions with priorities** — save tasks with priority levels, filter by project tag
- **Project tags** — mark tags as `kind: "project"` to create lightweight project buckets
- **Batch operations** — tag/untag up to 50 nodes at once for reorganization
- **Status tracking** — action nodes with status enum (pending, in_progress, completed)

### Research & Learning
- **Save bookmarks** with annotations — URL, title, why it matters
- **Track books** with reading notes that auto-link to related thoughts
- **Build bibliographies** — consolidate a topic node to synthesize across all related sources
- **Language learning** — multilingual search means notes in any language are always findable

### Relationship Management (Personal CRM)
- **Person nodes** with auto-enriching profiles
- **Link people to contexts** — "met at conference", "works on project X", "recommended book Y"
- **Forgotten contacts** — use `forgotten_nodes(type: "person")` to resurface people you haven't thought about in a while
- **Consolidation** — automatically build rich profiles from scattered conversation notes

### Creative Work
- **Idea web** — every creative thought links to related ideas automatically
- **Explore weak connections** — `explore_connections(sort: "weakest")` to find surprising associations
- **Character/world building** — person and thought nodes form a rich narrative graph
- **Inspiration archive** — bookmarks, quotes, and thoughts all interconnected

### Playbooks & Behavioral Memory
- **Store AI personas** — coaching styles, writing voices, domain expertise
- **Load on demand** — switch between "business analyst" and "creative writer" with a command
- **Evolve playbooks** — update playbook content as your needs change
- **Share playbooks** — export and import behavioral templates

---

## Use Cases — Neurodivergent Community

MCP Brain was built by someone recovering from autistic burnout. Every design decision reflects the reality of living with ADHD, autism, or both (AuDHD). Here's how each feature maps to real neurodivergent needs:

### Executive Function Support

**Problem:** Executive dysfunction makes it nearly impossible to organize, categorize, file, or maintain any system consistently. Traditional productivity tools punish you for the gap between your 10x days and your 0x days.

**How MCP Brain helps:**
- **Zero-maintenance architecture.** Nothing to organize, file, or check back on. Just talk to your AI, and it handles storage, tagging, linking, and retrieval.
- **Auto-deduplication.** Say the same thing three different ways across three different sessions — the system recognizes it's the same idea. No duplicate cleanup, ever.
- **Auto-linking.** You don't need to remember how ideas connect. The system builds the graph for you based on semantic similarity.
- **Auto-tagging resolution.** Misspell a tag or use a synonym? The dedup system catches it and maps to the right tag.

**Concrete setup:** Create `action` nodes for tasks with `priority` and `status` fields. The AI assistant saves tasks as they come up in conversation. Search with `type: "action"` to see what's pending. No app to open, no inbox to check — just ask.

### Working Memory Compensation

**Problem:** Limited working memory means context evaporates between sessions. You start a project, get interrupted, come back three days later, and have no idea what you were doing or why.

**How MCP Brain helps:**
- **Session continuity.** At the start of any conversation, the AI silently searches for recent context, pending tasks, and relevant history. It picks up where you left off without you having to explain.
- **Temporal search.** "What was I working on yesterday?" → `search_nodes(sort: "newest", since: "2026-03-07")`. Instant context recovery.
- **Project tags.** Tag everything with the project name. Starting a work session? The AI pulls all nodes tagged with that project — decisions, tasks, ideas, people — in one search.
- **Link exploration.** Can't remember why you saved something? `explore_connections` shows what it's connected to, rebuilding the context web.

**Concrete setup:** Configure the AI to search `sort: "newest", limit: 5` at session start. Tag work with project tags (`kind: "project"`). The AI naturally references past decisions and pending tasks without you having to ask.

### Hyperfocus Capture

**Problem:** During hyperfocus, ideas flow faster than you can organize them. You need to capture everything NOW without breaking flow, and trust that you'll find it later.

**How MCP Brain helps:**
- **Rapid-fire creation.** Just say "save this" / "note that" / "remember X" — the AI creates nodes instantly. No forms, no fields to fill, no categorization decisions.
- **Automatic structure.** Even during a chaotic brain dump, every node gets embedded, tagged, linked, and deduplicated. Structure emerges from chaos after the fact.
- **Batch tagging.** After a hyperfocus session, organize 50 nodes at once with `batch_update` instead of touching each one individually.
- **No penalty for mess.** There's no "inbox zero" to maintain. Everything is searchable by meaning, not by where you put it.

**Concrete setup:** During hyperfocus, rapid-fire thoughts to the AI. After the session (or days later), use `search_nodes(sort: "newest", since: "<session_date>")` to review what you captured. Batch-tag related items with the project name.

### Emotional Regulation & Self-Awareness

**Problem:** Neurodivergent people often struggle to track emotional patterns, recognize burnout signals, or maintain awareness of their own states over time.

**How MCP Brain helps:**
- **Mood/state logging.** Create a `check-in` or `mood` type with fields for energy level, emotional state, and notes. Log state during conversations naturally.
- **Pattern search.** "When do I usually crash?" → search for check-ins tagged with `burnout` or containing crash/fatigue language. The semantic search finds relevant entries even if you used different words each time.
- **Value alignment.** Store your core values as thought nodes. The AI can reference them when you're making decisions — "this aligns with your value of X" or "you noted last month that Y matters to you."
- **Burnout prevention.** Track energy patterns over time. The AI can notice trends: "Your last three check-ins mention fatigue — you noted a similar pattern before your crash in January."

**Concrete setup:**
1. Create type: `check-in` with schema `{ energy: number (1-10), mood: string, notes: string (primary) }`
2. During conversations, the AI saves check-ins when you mention your state
3. Periodically search: `search_nodes(type: "check-in", sort: "newest", limit: 20)` to review patterns
4. Tag significant patterns with `burnout`, `flow`, `regulation`

### Rejection Sensitivity & Social Navigation

**Problem:** RSD (Rejection Sensitive Dysphoria) makes social interactions loaded. Forgetting details about people, missing follow-ups, or misremembering conversations amplifies anxiety.

**How MCP Brain helps:**
- **Person nodes with context.** Every person you interact with can have a rich profile: how you met, what they care about, communication preferences, past interactions.
- **Auto-consolidation.** Mention someone across 10 conversations — consolidation synthesizes everything you've said about them into their profile automatically.
- **Pre-meeting prep.** Before a meeting, search for the person's node with `include_links: true`. See everything connected to them — shared projects, past decisions, their preferences.
- **Follow-up tracking.** Create action nodes linked to people: "Follow up with Sarah about the proposal." Search `type: "action"` to see what's pending.

**Concrete setup:**
1. Person type with schema: `{ name (primary), role, context, communication_style, notes }`
2. AI creates/updates person nodes whenever someone is mentioned in conversation
3. Before meetings: `search_nodes(query: "person name", include_links: true)`
4. Consolidate profiles periodically: `consolidate_node(person_id)`

### Time Blindness & Temporal Awareness

**Problem:** Time blindness makes it hard to track when things happened, how long ago you made a decision, or when you last did something.

**How MCP Brain helps:**
- **Every node is timestamped.** Created_at is automatic and immutable.
- **Temporal search.** `since` parameter with timezone support gives you precise "since when" queries.
- **Access tracking.** `last_accessed` shows when you last engaged with an idea — not just when you created it.
- **Forgotten nodes.** `forgotten_nodes` specifically surfaces things you haven't looked at in a long time, fighting the "if I can't see it, it doesn't exist" problem.

**Concrete setup:** Set timezone with `set_setting(timezone: "Europe/Paris")`. Then use natural temporal queries: "what did I save this week?", "show me thoughts from January", "what tasks have I not looked at in a month?"

### Special Interest Documentation

**Problem:** Neurodivergent people accumulate deep knowledge in special interests but struggle to organize or share it. Information exists in scattered notes, bookmarks, and memories.

**How MCP Brain helps:**
- **Multi-type capture.** Bookmarks, thoughts, book notes, people — all in one graph, all interconnected.
- **Semantic discovery.** Your knowledge about a topic is found by meaning, not by folder structure. A thought about "color theory in film" connects to a bookmark about "cinematography techniques" automatically.
- **Export potential.** The full graph is queryable — build articles, presentations, or reference documents by exploring connections around a topic.
- **Playbooks for domain expertise.** Store your deep knowledge as a playbook that any AI assistant can load, effectively teaching the AI your special interest.

**Concrete setup:**
1. Save everything related to the interest: thoughts, bookmarks, book notes, people in the field
2. Tag consistently with the interest name
3. Use `explore_connections` to discover unexpected connections between sub-topics
4. Create a playbook that encodes your expertise for AI assistants to use

### Masking & Identity Processing

**Problem:** Late-diagnosed autistic adults often need space to process identity, track unmasking progress, and document their authentic vs. masked experiences.

**How MCP Brain helps:**
- **Private, persistent journal.** Thoughts about identity, masking experiences, therapy insights — all stored privately and searchable.
- **Pattern recognition.** "When do I mask the most?" → search for masking-related thoughts, see temporal and contextual patterns.
- **Therapy continuity.** Save therapy insights as thought nodes. Before your next session, search for recent insights to maintain continuity between appointments.
- **Values & identity map.** Store core values, identity statements, and boundary definitions. The AI references these naturally in conversation.

**Concrete setup:**
1. Tag identity-related thoughts with `identity`, `masking`, `therapy`, `boundaries`
2. Create check-in nodes after therapy sessions
3. Periodically explore connections between identity thoughts to find emerging patterns
4. Store boundary definitions as thought nodes for the AI to reference

### Sensory & Environment Management

**Problem:** Sensory sensitivities require tracking what environments, situations, and stimuli work or don't work — but this tracking is itself an executive function task.

**How MCP Brain helps:**
- **Sensory log.** Create a type for sensory experiences: triggers, safe environments, accommodations that work.
- **Pattern search.** "What environments help me focus?" → semantic search across sensory logs and check-ins.
- **Accommodation documentation.** Store what works (noise-canceling headphones, dim lighting, specific seating) for self-advocacy and workplace requests.

**Concrete setup:**
1. Create type: `sensory-log` with schema `{ situation: string (primary), trigger: string, intensity: number (1-10), accommodation: string }`
2. Log sensory experiences conversationally
3. Search by situation type or intensity to identify patterns
4. Consolidate patterns into a master "sensory profile" thought node

### Medication & Treatment Tracking

**Problem:** Many neurodivergent people take medication and need to track effects, side effects, dosage changes, and correlations with energy/mood — but maintaining a tracking app requires... executive function.

**How MCP Brain helps:**
- **Conversational logging.** "I upped my dose to 30mg today, feeling jittery" → saved as a thought with medication tag, timestamped.
- **Correlation search.** "How did I feel after changing doses?" → semantic search across medication-tagged nodes and check-ins.
- **Doctor visit prep.** Before an appointment: `search_nodes(tags: ["medication"], sort: "newest")` gives a chronological medication history.

**Concrete setup:**
1. Tag medication-related thoughts with `medication`
2. Cross-reference with check-in nodes for energy/mood correlation
3. Before doctor visits, pull recent medication notes chronologically

### Transition & Context Switching Support

**Problem:** Context switching is extremely costly for neurodivergent brains. Switching between projects, roles, or tasks requires rebuilding mental context from scratch.

**How MCP Brain helps:**
- **Quick-context handoff.** When you "sync" a session, the AI saves a rich summary of exactly where you are — current task, decisions made, next steps, relevant files. Open a new window, say "init", and the AI picks up right where you left off. Multiple contexts can coexist (one per project).
- **Project context snapshots.** Everything about a project is tagged and searchable. Switching projects means one search, not 20 minutes of "where was I?"
- **Playbooks for role switching.** Load a `coaching-mode` playbook for client work, switch to `developer-mode` for coding. The AI adapts its behavior instantly.
- **Pending task surfacing.** When switching contexts, the AI shows pending actions for the new context automatically.
- **Decision history.** "Why did we choose this approach?" → instant retrieval of past reasoning, even months later.

**Concrete setup:**
1. Tag everything with project names (mark as `kind: "project"`)
2. Create playbooks for different work modes
3. Say "sync" before switching — the AI saves a quick-context automatically
4. In the new window, "init" loads the quick-context for instant resumption
5. Pending tasks: `search_nodes(type: "action", tags: ["project-name"])`

### Relationship with AI as Consistent Support

**Problem:** Neurodivergent people often find AI assistants helpful but frustrating because they forget everything between sessions. Starting over every time is exhausting.

**How MCP Brain helps:**
- **Persistent personality.** The AI knows your preferences, communication style, values, and history across sessions.
- **No repeated explanations.** "I have ADHD" doesn't need to be said every time. It's stored, and the AI adapts accordingly.
- **Accumulated understanding.** Over weeks and months, the brain builds a rich model of who you are, what matters to you, and how you work best.
- **Playbook-based adaptation.** Store a playbook that teaches the AI exactly how to interact with you — communication style, things to avoid, helpful patterns.

**Concrete setup:** Store personal preferences, diagnosis details, communication needs, and values as thought nodes. The AI's session-start search loads this context silently. Over time, the AI becomes more attuned to your needs without explicit instruction.

---

## Integration Patterns

### Claude Code (CLI)
MCP Brain integrates directly into Claude Code as an MCP server. The AI assistant silently manages the brain during development sessions — saving decisions, surfacing past solutions, tracking tasks.

### Any MCP-Compatible Client
Because MCP Brain speaks the Model Context Protocol, it works with any compliant client:
- Claude Desktop
- ChatGPT (via MCP bridge)
- Open-source clients (e.g. OpenClaw)
- Custom applications

### Telegram Bot (via polling)
Pair MCP Brain with a Telegram bot for on-the-go access. A simple polling loop checks for messages and routes them to an AI assistant with brain access. Send thoughts from your phone, get context-aware responses.

### Google Workspace (via gws CLI)
Combine with the Google Workspace CLI for email management, calendar awareness, and document creation — all informed by brain context.

### Webhook / Cron Patterns
- **Morning briefing:** Cron job that searches recent actions and surfaces today's priorities
- **Weekly review:** Automated search for forgotten nodes and stale actions
- **Notification routing:** Webhook that creates brain nodes from external events

---

## Technical Specifications

### Embedding Model
- **Model:** BGE-M3 (BAAI) via Cloudflare Workers AI
- **Dimensions:** 1024
- **Languages:** 100+ (native multilingual, no configuration needed)
- **Index:** HNSW (Hierarchical Navigable Small World) on cosine distance

### AI Models
| Model | Use | Provider |
|-------|-----|----------|
| BGE-M3 | Embeddings (search, dedup, linking) | Cloudflare Workers AI |
| QWQ-32B | Consolidation synthesis | Cloudflare Workers AI |
| GPT-OSS-20B | Dedup LLM confirmation | Cloudflare Workers AI |

### Dedup Thresholds
| Threshold | Value | Meaning |
|-----------|-------|---------|
| Auto-merge | > 0.85 | Cosine similarity — identical enough to merge silently |
| LLM confirm | 0.5 - 0.85 | Similar enough to ask LLM for confirmation |
| Create new | < 0.5 | Distinct enough to be a new entity |

### Auto-Link Range
| Range | Meaning |
|-------|---------|
| < 0.5 | Too dissimilar — no auto-link |
| 0.5 - 0.92 | Meaningfully related — auto-link created |
| > 0.92 | Too similar — likely duplicate (handled by dedup) |

### Search Scoring
```
relevance_score = 0.9 × cosine_similarity + 0.1 × strength
strength = log2(access_count + 1) / max_log × recency
recency = 1 / (1 + days_since_access / 30)
```

### Limits
| Resource | Limit |
|----------|-------|
| Search results | 50 max per query |
| Batch update | 50 nodes per operation |
| Link hydration | 10 links per result |
| Link summary | 100 characters |
| Consolidation links read | Unlimited (all connected nodes) |

### Performance
- **Cloudflare Workers:** Globally distributed, sub-50ms cold starts
- **HNSW indexes:** Sub-millisecond vector similarity queries
- **Fire-and-forget access tracking:** Zero latency impact on search results
- **Supabase connection pooling:** Efficient concurrent database access

---

## What Makes MCP Brain Different

| Feature | Traditional Apps | MCP Brain |
|---------|-----------------|-----------|
| Organization | Manual (folders, tags, categories) | Automatic (semantic, AI-driven) |
| Maintenance | Regular (inbox zero, reviews, cleanup) | Zero (self-deduplicating, self-linking) |
| Cross-session memory | None (each session starts fresh) | Persistent (AI knows your history) |
| Duplicate handling | Manual dedup | 3-tier automatic (exact → cosine → LLM) |
| Connections | Manual linking or none | Automatic semantic linking |
| Search | Keyword match | Semantic + access-weighted relevance |
| AI provider lock-in | Yes (per-platform memory) | No (MCP works with any AI) |
| Multilingual | Separate per language | Native (100+ languages, mix freely) |
| Executive function cost | High (organize, maintain, review) | Near-zero (just talk) |
| Forgotten items | Lost forever | Automatically resurfaced |

---

*MCP Brain is open source. Your data stays yours. Your memory works for you — not the other way around.*
