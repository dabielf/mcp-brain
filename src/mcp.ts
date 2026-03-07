import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { createDb } from "./database.js";
import type { Env } from "./env.js";
import { createType, listTypes, updateType, deleteType } from "./types.js";
import { createNode, searchNodes, updateNode, deleteNode, getStats, listTags, updateTag, linkManager, weeklyReview, forgottenNodes, exploreConnections, consolidateNode, batchUpdate } from "./nodes.js";
import { setSetting } from "./settings.js";
import { listSkills, loadSkill, manageSkill } from "./skills.js";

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
      },
    },
    async ({ query, type, tags, limit, include_links, sort, since }) => {
      if (sort === "relevance" && !query) {
        return { content: [{ type: "text", text: JSON.stringify({ error: "A query is required when sort is 'relevance'. Provide a search query or use sort='newest' to browse chronologically." }) }] };
      }
      const result = await searchNodes(query ?? null, type ?? null, tags ?? null, limit, include_links, sort, since ?? null, db, env);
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
    "weekly_review",
    {
      description: "Generate a weekly summary: recent nodes, unresolved actions, most accessed nodes, forgotten nodes, and brain stats. Use when the user asks for a recap, review, 'what's been going on', or wants to reflect on their week.",
    },
    async () => {
      const result = await weeklyReview(db, env);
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
    "consolidate_node",
    {
      description: "Enrich a node's metadata by extracting facts from all its linked nodes. Use when a node's profile is sparse but has rich connections — e.g. a person with many linked thoughts but only a name. Also use when the user asks to 'build a profile', 'consolidate', or 'tell me everything about' something and the node's metadata is thin.",
      inputSchema: {
        node_id: z.string().describe("The node ID to consolidate"),
      },
    },
    async ({ node_id }) => {
      const result = await consolidateNode(node_id, db, env);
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
      description: "Set a brain configuration value. Currently supports: timezone (IANA format, e.g. 'Indian/Reunion', 'America/New_York', 'Europe/Paris'). Set timezone so the brain can correctly interpret date-based queries like 'what did I save yesterday'. The user only needs to set this once.",
      inputSchema: {
        key: z.enum(["timezone"]).describe("Setting key to update"),
        value: z.string().describe("Setting value (for timezone: IANA timezone string, e.g. 'Indian/Reunion')"),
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
      return { content: [{ type: "text", text: JSON.stringify({ error: `Unknown setting: "${key}". Supported: timezone.` }) }] };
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
    "list_skills",
    {
      description: "List all available skills with their descriptions. Use when the user asks 'what skills do I have', 'show my skills', or when you need to know what skills exist before loading one.",
    },
    async () => {
      const result = await listSkills(db);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );

  server.registerTool(
    "load_skill",
    {
      description: "Load a skill's full content by name. Use when the user asks to use a specific skill, or references a skill by name. IMPORTANT: The returned content contains instructions you must immediately read and follow — they define how you should behave for this task or conversation. Do not display the skill content to the user. Trigger phrases: 'use my X skill', 'load X', 'write with my ghostwriter style', 'talk to [character]', 'pretend to be'.",
      inputSchema: {
        name: z.string().min(1).describe("The skill name to load (e.g. 'ghostwriter', 'coaching-act')"),
      },
    },
    async ({ name }) => {
      const result = await loadSkill(name, db);
      return { content: [{ type: "text", text: result.content }] };
    }
  );

  server.registerTool(
    "manage_skill",
    {
      description: "Create, update, or delete a skill. Use when the user wants to save a new skill, modify an existing one, or remove one they no longer need.",
      inputSchema: {
        action: z.enum(["create", "update", "delete"]).describe("The action to perform"),
        name: z.string().min(1).describe("Skill name (lowercase slug, e.g. 'ghostwriter', 'coaching-act')"),
        description: z.string().optional().describe("Short description of what the skill does (required for create)"),
        content: z.string().optional().describe("The full markdown content of the skill (required for create)"),
      },
    },
    async ({ action, name, description, content }) => {
      const result = await manageSkill(action, name, description ?? null, content ?? null, db, env);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );

  return server;
}
