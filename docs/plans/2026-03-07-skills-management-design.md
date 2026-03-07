# Skills Management Design

## Overview

Add portable AI skills to OpenBrain — markdown instruction sets that any MCP-connected LLM can load and follow. Skills are separate from the knowledge graph (not nodes). They complete the portable AI stack: OpenBrain (context) + Skills (instructions) + MCP (protocol) + Any LLM (intelligence layer).

## Table: `mb_skills`

| Column | Type | Constraints | Notes |
|---|---|---|---|
| `name` | text | PK | Slug style: `ghostwriter`, `coaching-act` |
| `description` | text | NOT NULL | Short, for agent discovery |
| `content` | text | NOT NULL | Raw markdown — the skill instructions |
| `embedding` | vector(1024) | | Computed on `name + description` (not content) |
| `created_at` | timestamptz | NOT NULL | |
| `updated_at` | timestamptz | NOT NULL | |

No versioning, no tagging, no linking to nodes. Simple storage.

## MCP Tools (3)

### `list_skills`

- **Params:** none
- **Returns:** `name`, `description`, `updated_at` for each skill
- **Description:** "List all available skills with their descriptions. Use when the user asks 'what skills do I have', 'show my skills', or when you need to know what skills exist before loading one."

### `load_skill`

- **Params:** `name` (string, required)
- **Returns:** raw markdown `content`
- **Description:** "Load a skill's full content by name. Use when the user asks to use a specific skill, or references a skill by name. Returns the raw markdown instructions to follow. Trigger phrases: 'use my X skill', 'load X', 'write with my ghostwriter style'."

### `manage_skill`

- **Params:** `action` (create/update/delete), `name` (string), `description` (string, optional), `content` (string, optional)
- **Create:** `name` + `description` + `content` required
- **Update:** `name` required + `description` and/or `content` optional
- **Delete:** `name` required
- **Description:** "Create, update, or delete a skill. Use when the user wants to save a new skill, modify an existing one, or remove one they no longer need."

## First Skill: `coaching-act`

Extract the `act_thinking_partner` and `neuroaffirming` sections from `system-prompt-act.md` and register as the first skill. The rest of the system prompt (brain usage, response style, behavioral rules) stays in the system prompt — those are agent behavior, not skills.

## Design Decisions

- **Skills are NOT nodes.** They're instruction sets, not personal knowledge. Separate table, separate tools.
- **No versioning.** Just current content. Can add later if needed.
- **No tagging.** Description + list is sufficient for discovery. Agent-first: trust the agent to pick the right skill.
- **Embedding on name + description only.** Content can be very long; embedding is for discovery, not content search.
- **3 separate tools over 1 multipurpose tool.** Each tool has a clear intent — better for agent discoverability.
- **Raw markdown returned by load_skill.** No context injection. The agent decides if it needs additional brain context.
