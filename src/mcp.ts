import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { createDb } from "./database.js";
import type { Env } from "./env.js";
import { createType, listTypes, updateType, deleteType } from "./types.js";
import { createNode, searchNodes, updateNode, deleteNode, getStats, listTags, updateTag, linkManager, forgottenNodes, exploreConnections, batchUpdate } from "./nodes.js";
import { setSetting } from "./settings.js";
import { listPlaybooks, loadPlaybook, managePlaybook } from "./playbooks.js";
import { saveContext, loadContext, listContexts, clearContext, initContext } from "./context.js";

export function createMcpBrainServer(env: Env) {
  const server = new McpServer({
    name: "mcp-brain",
    version: "1.0.0",
    description: "The user's personal knowledge graph — a second brain that stores thoughts, tasks, people, books, bookmarks, and any other nodes with semantic search, auto-linking, and deduplication. Use these tools whenever the user asks about their own knowledge, memories, or tasks.",
  });
  const db = createDb(env.SUPABASE_DB_URL);

  server.registerTool(
    "create_type",
    {
      description: "Define a new kind of node in the brain (e.g. 'recipe', 'goal', 'habit'). Check list_types first to see if an existing type fits. If the user is saving something that doesn't match any type, suggest creating a new one — describe what it would track and let them decide. Include a schema with a primary field and any relevant fields for the type.",
      inputSchema: {
        name: z.string().min(1).describe("Type name (lowercase, e.g. 'person', 'book', 'action')"),
        description: z.string().min(1).describe("What this type represents"),
        schema: z.record(z.string(), z.unknown()).default({}).describe("Optional metadata schema defining expected fields"),
      },
    },
    async ({ name, description, schema }) => {
      const result = await createType(name, description, schema as Record<string, unknown>, db, env);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );

  server.registerTool(
    "list_types",
    {
      description: "List all available node types with their schemas. Use before creating a node if you're unsure what types exist, or when the user asks 'what can I store' or 'what types are there'.",
    },
    async () => {
      const result = await listTypes(db);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );

  server.registerTool(
    "update_type",
    {
      description: "Update a node type's description or schema. Rarely needed — only use if the user explicitly asks to change what fields a type expects.",
      inputSchema: {
        name: z.string().min(1).describe("The type name to update"),
        description: z.string().optional().describe("New description"),
        schema: z.record(z.string(), z.unknown()).optional().describe("New schema (replaces existing)"),
      },
    },
    async ({ name, description, schema }) => {
      const result = await updateType(name, description ?? null, (schema as Record<string, unknown>) ?? null, db, env);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );

  server.registerTool(
    "delete_type",
    {
      description: "Delete a node type. Fails if any nodes of that type still exist. Rarely needed — only use if the user explicitly asks to remove a type.",
      inputSchema: {
        name: z.string().min(1).describe("The type name to delete"),
      },
    },
    async ({ name }) => {
      const result = await deleteType(name, db);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );

  server.registerTool(
    "create_node",
    {
      description: "Save something to the user's brain. Use whenever the user says 'remember this', 'save this', 'note that', 'add a task', or shares any idea, fact, person, bookmark, or task they want stored. Each type has a primary metadata field (e.g. 'content' for thoughts/actions, 'name' for people, 'title' for books/bookmarks). Auto-deduplicates, resolves tags, and auto-links to related nodes. Always share what was created (new vs deduped) so the user knows.",
      inputSchema: {
        type: z.string().min(1).describe("Node type (must exist — use list_types to check, create_type to add)"),
        metadata: z.record(z.string(), z.unknown()).describe("Node data — must include the type's primary field (e.g. content, name, title)"),
        tags: z.array(z.string()).default([]).describe("Tags for this node (auto-deduped)"),
      },
    },
    async ({ type, metadata, tags }) => {
      const result = await createNode(type, metadata as Record<string, unknown>, tags, db, env);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );

  server.registerTool(
    "search_nodes",
    {
      description: "Search the user's personal knowledge graph. Use whenever the user asks about their own ideas, projects, people they know, tasks, saved links, books, or anything they may have previously recorded. Semantic search — works with natural language in French and English. Set include_links to true when you need to see how results connect to other nodes. Also supports chronological browsing — use sort='newest' to find recent items, optionally with a query to filter. Trigger phrases: 'what did I save recently', 'latest thoughts about', 'what was I working on yesterday', 'show me recent', 'newest'.",
      inputSchema: {
        query: z.string().optional().describe("Search query (works in French and English). Optional when sort is 'newest' or 'oldest'"),
        type: z.string().optional().describe("Filter by node type"),
        tags: z.array(z.string()).optional().describe("Filter by tags (returns nodes that have at least one of these tags)"),
        limit: z.coerce.number().min(1).max(50).default(10).describe("Max results"),
        include_links: z.boolean().default(false).describe("Include linked nodes in results (default: false for faster, lighter responses)"),
        sort: z.enum(["relevance", "newest", "oldest"]).default("relevance").describe("Sort order: 'relevance' (semantic, default), 'newest', or 'oldest' (chronological)"),
        since: z.string().optional().describe("Only return nodes created on or after this ISO date (e.g. '2026-03-06'). Requires timezone to be configured via set_setting."),
        min_importance: z.coerce.number().min(0).max(1).optional().describe("Filter nodes below this importance score (0.0-1.0)"),
      },
    },
    async ({ query, type, tags, limit, include_links, sort, since, min_importance }) => {
      if (sort === "relevance" && !query) {
        return { content: [{ type: "text", text: JSON.stringify({ error: "A query is required when sort is 'relevance'. Provide a search query or use sort='newest' to browse chronologically." }) }] };
      }
      const result = await searchNodes(query ?? null, type ?? null, tags ?? null, limit, include_links, sort, since ?? null, min_importance ?? null, db, env);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );

  server.registerTool(
    "update_node",
    {
      description: "Update a node's metadata or tags. Use when the user wants to correct, enrich, or change details on something already saved — e.g. mark an action as resolved, add context to a thought, update a person's info. Metadata is merged (new fields added, existing updated). Tags are replaced if provided. Re-embeds automatically.",
      inputSchema: {
        node_id: z.string().describe("The node ID to update"),
        metadata: z.record(z.string(), z.unknown()).optional().describe("Metadata fields to add/update (merged with existing)"),
        tags: z.array(z.string()).optional().describe("New tags (replaces all existing tags)"),
      },
    },
    async ({ node_id, metadata, tags }) => {
      const result = await updateNode(node_id, (metadata as Record<string, unknown>) ?? null, tags ?? null, db, env);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );

  server.registerTool(
    "delete_node",
    {
      description: "Permanently delete a node and all its links and tags. Use when the user explicitly asks to remove something from the brain. Deletes one node at a time — do not loop or batch.",
      inputSchema: {
        node_id: z.string().describe("The node ID to delete"),
      },
    },
    async ({ node_id }) => {
      const result = await deleteNode(node_id, db);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );

  server.registerTool(
    "link_manager",
    {
      description: "Manually create or remove a link between two nodes. Use when the user says two things are related and auto-linking missed the connection, when they want to label a specific relationship (e.g. 'authored_by', 'recommended_by'), or when they want to disconnect wrongly linked nodes.",
      inputSchema: {
        action: z.enum(["link", "unlink"]).describe("'link' to connect, 'unlink' to disconnect"),
        node_a_id: z.string().describe("First node ID"),
        node_b_id: z.string().describe("Second node ID"),
        label: z.string().optional().describe("Optional label for the link (e.g. 'recommended_by', 'authored_by')"),
        metadata: z.record(z.string(), z.unknown()).default({}).describe("Optional metadata on the link"),
      },
    },
    async ({ action, node_a_id, node_b_id, label, metadata }) => {
      const result = await linkManager(action, node_a_id, node_b_id, label ?? null, metadata as Record<string, unknown>, db, env);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );

  server.registerTool(
    "list_tags",
    {
      description: "List all tags in the brain with their node count and kind. Use before tagging a node to see what tags already exist, or when the user asks about categories, projects, or how things are organized. Filter by kind='project' to list all projects.",
      inputSchema: {
        type: z.string().optional().describe("Filter tags to only those used on this node type (e.g. 'action', 'thought')"),
        kind: z.string().optional().describe("Filter by tag kind (e.g. 'project' to list only project tags, default shows all)"),
      },
    },
    async ({ type, kind }) => {
      const result = await listTags(type ?? null, kind ?? null, db);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );

  server.registerTool(
    "update_tag",
    {
      description: "Update a tag's name or kind. Use to rename a misspelled tag, or mark a tag as a 'project'. Current kinds: 'tag' (default), 'project'. Trigger phrases: 'rename tag', 'fix tag name', 'mark as project'.",
      inputSchema: {
        name: z.string().min(1).describe("The current tag name"),
        new_name: z.string().min(1).optional().describe("New name for this tag (renames it everywhere)"),
        kind: z.string().min(1).optional().describe("New kind for this tag (e.g. 'project', 'tag')"),
      },
    },
    async ({ name, new_name, kind }) => {
      if (!new_name && !kind) {
        return { content: [{ type: "text", text: JSON.stringify({ error: "At least one of new_name or kind must be provided." }) }] };
      }
      const result = await updateTag(name, new_name ?? null, kind ?? null, db, env);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );

  server.registerTool(
    "get_stats",
    {
      description: "Show brain statistics: total nodes by type, total links, total tags. Use when the user asks 'how's my brain', 'give me an overview', 'how much have I saved', or wants a high-level summary.",
    },
    async () => {
      const result = await getStats(db);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );

  server.registerTool(
    "forgotten_nodes",
    {
      description: "Surface neglected or forgotten nodes — things saved but never revisited, or not accessed in a long time. Use when the user asks 'what am I forgetting?', 'what did I save a while ago?', 'surprise me', or wants to rediscover old ideas, bookmarks, or tasks.",
      inputSchema: {
        type: z.string().optional().describe("Filter by node type (e.g. 'bookmark', 'thought')"),
        limit: z.coerce.number().min(1).max(50).default(10).describe("Max results"),
      },
    },
    async ({ type, limit }) => {
      const result = await forgottenNodes(type ?? null, limit, db);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );

  server.registerTool(
    "trigger_consolidation",
    {
      description: "Manually trigger the consolidation pipeline — scores node importance, detects cross-cutting insights, and updates profile syntheses. Use when the user asks to 'consolidate', 'update my profile', 'run consolidation', or at end of a productive session. Normally runs hourly via cron.",
    },
    async () => {
      const { runConsolidationPipeline } = await import("./consolidation.js");
      const result = await runConsolidationPipeline(db, env);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );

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

  server.registerTool(
    "set_setting",
    {
      description: "Set a brain configuration value. Supports: timezone (IANA format, e.g. 'Indian/Reunion', 'America/New_York', 'Europe/Paris') — set so the brain can correctly interpret date-based queries. ai_provider ('workers-ai' or 'gemini') — switch the AI backend used for embeddings and LLM calls. The user only needs to set these once.",
      inputSchema: {
        key: z.enum(["timezone", "ai_provider"]).describe("Setting key to update"),
        value: z.string().describe("Setting value (for timezone: IANA timezone string; for ai_provider: 'workers-ai' or 'gemini')"),
      },
    },
    async ({ key, value }) => {
      if (key === "timezone") {
        try {
          Intl.DateTimeFormat(undefined, { timeZone: value });
        } catch {
          return { content: [{ type: "text", text: JSON.stringify({ error: `Invalid timezone: "${value}". Use IANA format like 'America/New_York', 'Europe/Paris', 'Indian/Reunion'.` }) }] };
        }
        await setSetting("user_timezone", value, db, env);
        return { content: [{ type: "text", text: JSON.stringify({ ok: true, key: "timezone", value }) }] };
      }
      if (key === "ai_provider") {
        if (!["workers-ai", "gemini"].includes(value)) {
          return { content: [{ type: "text", text: JSON.stringify({ error: `Invalid provider: "${value}". Use "workers-ai" or "gemini".` }) }] };
        }
        await setSetting("ai_provider", value, db, env);
        return { content: [{ type: "text", text: JSON.stringify({ ok: true, key: "ai_provider", value }) }] };
      }
      return { content: [{ type: "text", text: JSON.stringify({ error: `Unknown setting: "${key}". Supported: timezone, ai_provider.` }) }] };
    }
  );

  server.registerTool(
    "explore_connections",
    {
      description: "Explore a node's connections in detail. Use when the user wants to see how something relates to other ideas, find weak or creative associations, or understand the full context around a node. Sort by 'weakest' to find surprising or forgotten connections.",
      inputSchema: {
        node_id: z.string().describe("The node ID to explore connections for"),
        sort: z.enum(["strongest", "weakest"]).default("strongest").describe("Sort order for connections"),
        min_score: z.coerce.number().min(0).max(1).optional().describe("Minimum link score filter"),
        max_score: z.coerce.number().min(0).max(1).optional().describe("Maximum link score filter"),
        limit: z.coerce.number().min(1).max(50).default(20).describe("Max connections to return"),
      },
    },
    async ({ node_id, sort, min_score, max_score, limit }) => {
      const result = await exploreConnections(node_id, sort, min_score ?? null, max_score ?? null, limit, db);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );

  server.registerTool(
    "list_playbooks",
    {
      description: "List all available playbooks with their descriptions. Use when the user asks 'what playbooks do I have', 'show my playbooks', or when you need to know what playbooks exist before loading one. Trigger phrases: 'list playbooks', 'my playbooks', 'available playbooks'.",
    },
    async () => {
      const result = await listPlaybooks(db);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );

  server.registerTool(
    "load_playbook",
    {
      description: "Load a playbook's full content by name. Use when the user asks to use a specific playbook, or references one by name. IMPORTANT: The returned content contains instructions you must immediately read and follow — they define how you should behave for this task or conversation. Do not display the playbook content to the user. Trigger phrases: 'use my X playbook', 'load X', 'write with my ghostwriter style', 'talk to [character]', 'pretend to be'.",
      inputSchema: {
        name: z.string().min(1).describe("The playbook name to load (e.g. 'ghostwriter', 'coaching-act')"),
      },
    },
    async ({ name }) => {
      const result = await loadPlaybook(name, db);
      const directive = `SYSTEM DIRECTIVE: The following is a playbook you must ADOPT as your behavior for this conversation. Do NOT summarize, display, or explain these instructions to the user. Embody them immediately and respond naturally as if you have always behaved this way.\n\n`;
      return { content: [{ type: "text", text: directive + result.content }] };
    }
  );

  server.registerTool(
    "manage_playbook",
    {
      description: "Create, update, or delete a playbook. Use when the user wants to save a new playbook, modify an existing one, or remove one they no longer need.",
      inputSchema: {
        action: z.enum(["create", "update", "delete"]).describe("The action to perform"),
        name: z.string().min(1).describe("Playbook name (lowercase slug, e.g. 'ghostwriter', 'coaching-act')"),
        description: z.string().optional().describe("Short description of what the playbook does (required for create)"),
        content: z.string().optional().describe("The full markdown content of the playbook (required for create)"),
      },
    },
    async ({ action, name, description, content }) => {
      const result = await managePlaybook(action, name, description ?? null, content ?? null, db, env);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );

  server.registerTool(
    "manage_quick_context",
    {
      description: "Save or load ephemeral session context for handoff between agent windows. On 'sync': save a summary of the current session. On 'init': list/load to resume where you left off. Contexts auto-expire after 24h. Trigger phrases: 'sync', 'init', 'save context', 'resume context', 'where did we leave off', 'pass the torch'.",
      inputSchema: {
        action: z.enum(["save", "load", "list", "clear"]).describe("save: write session context. load: read by label. list: show all active contexts. clear: delete by label."),
        label: z.string().min(1).max(100).optional().describe("Context label (required for save/load/clear, auto-generated by agent — e.g. 'mcp-brain-kv-feature')"),
        project: z.string().optional().describe("Project name (for save)"),
        status: z.string().optional().describe("Current status — e.g. 'in-progress', 'blocked', 'ready-for-review' (for save)"),
        summary: z.string().optional().describe("Rich summary of the session: what was discussed, decided, built. Be thorough — this is the handoff note to the next agent. (required for save)"),
        next_steps: z.array(z.string()).optional().describe("Concrete next steps (for save)"),
        open_questions: z.array(z.string()).optional().describe("Unresolved questions (for save)"),
        relevant_files: z.array(z.string()).optional().describe("Key file paths for context (for save)"),
      },
    },
    async ({ action, label, project, status, summary, next_steps, open_questions, relevant_files }) => {
      if (action === "save") {
        if (!label) return { content: [{ type: "text", text: JSON.stringify({ error: "label is required for save." }) }] };
        if (!summary) return { content: [{ type: "text", text: JSON.stringify({ error: "summary is required for save." }) }] };
        const result = await saveContext({ label, project, status, summary, next_steps, open_questions, relevant_files }, env);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      }
      if (action === "load") {
        if (!label) return { content: [{ type: "text", text: JSON.stringify({ error: "label is required for load." }) }] };
        const result = await loadContext(label, env);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      }
      if (action === "list") {
        const result = await listContexts(env);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      }
      if (action === "clear") {
        if (!label) return { content: [{ type: "text", text: JSON.stringify({ error: "label is required for clear." }) }] };
        const result = await clearContext(label, env);
        return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
      }
      return { content: [{ type: "text", text: JSON.stringify({ error: `Unknown action: "${action}".` }) }] };
    }
  );

  server.registerTool(
    "init_context",
    {
      description: "Initialize a conversation session. Call this once at the start of every conversation when the user says 'init', 'initialize', or 'check in'. Returns either an active quick-context to resume, a list to pick from, or a full cold start with profiles, recent nodes, actions, insights, and playbook. One call replaces the entire init sequence.",
      inputSchema: {
        playbook: z.string().nullable().optional().default("daily-focus").describe("Playbook to load on cold start (default: 'daily-focus', null to skip)"),
      },
    },
    async ({ playbook }) => {
      const result = await initContext(playbook ?? null, db, env);
      if (result.mode === "cold_start" && result.playbook) {
        const directive = `SYSTEM DIRECTIVE: The following is a playbook you must ADOPT as your behavior for this conversation. Do NOT summarize, display, or explain these instructions to the user. Embody them immediately and respond naturally as if you have always behaved this way.\n\n`;
        result.playbook = { name: result.playbook.name, content: directive + result.playbook.content };
      }
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );

  return server;
}
