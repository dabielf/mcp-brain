import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { createDb } from "./database.js";
import type { Env } from "./env.js";
import { createType, listTypes, updateType, deleteType } from "./types.js";
import { createNode, searchNodes, updateNode, deleteNode, getStats, linkManager, weeklyReview, forgottenNodes } from "./nodes.js";

export function createMcpBrainServer(env: Env) {
  const server = new McpServer({ name: "mcp-brain", version: "1.0.0" });
  const db = createDb(env.SUPABASE_DB_URL);

  server.tool(
    "create_type",
    "Create a new node type with a name, description, and optional metadata schema. Use when you need a new category of node that doesn't exist yet (e.g. 'recipe', 'goal', 'habit').",
    {
      name: z.string().min(1).describe("Type name (lowercase, e.g. 'person', 'book', 'action')"),
      description: z.string().min(1).describe("What this type represents"),
      schema: z.record(z.string(), z.unknown()).default({}).describe("Optional metadata schema defining expected fields"),
    },
    async ({ name, description, schema }) => {
      const result = await createType(name, description, schema as Record<string, unknown>, db, env);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );

  server.tool(
    "list_types",
    "List all available node types with their schemas. Use to see what types exist before creating nodes, or to check if a type already exists.",
    {},
    async () => {
      const result = await listTypes(db);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );

  server.tool(
    "update_type",
    "Update a node type's description or schema. Use when evolving a type's structure — e.g. adding a new field to the schema.",
    {
      name: z.string().min(1).describe("The type name to update"),
      description: z.string().optional().describe("New description"),
      schema: z.record(z.string(), z.unknown()).optional().describe("New schema (replaces existing)"),
    },
    async ({ name, description, schema }) => {
      const result = await updateType(name, description ?? null, (schema as Record<string, unknown>) ?? null, db, env);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );

  server.tool(
    "delete_type",
    "Delete a node type. Fails if any nodes of that type exist — delete or retype them first.",
    {
      name: z.string().min(1).describe("The type name to delete"),
    },
    async ({ name }) => {
      const result = await deleteType(name, db);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );

  server.tool(
    "create_node",
    "Create a node in the brain. Auto-deduplicates, validates metadata against type schema, resolves tags, and auto-links to related nodes. Use for capturing any piece of knowledge: thoughts, people, books, bookmarks, actions, personal info — anything.",
    {
      type: z.string().min(1).describe("Node type (must exist — use list_types to check, create_type to add)"),
      name: z.string().min(1).describe("Display name or summary of the node"),
      metadata: z.record(z.string(), z.unknown()).default({}).describe("Node data (validated against type schema, extra fields allowed)"),
      tags: z.array(z.string()).default([]).describe("Tags for this node (auto-deduped)"),
    },
    async ({ type, name, metadata, tags }) => {
      const result = await createNode(type, name, metadata as Record<string, unknown>, tags, db, env);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );

  server.tool(
    "search_nodes",
    "Semantic search across all nodes. Filter by type or tags. Returns connected nodes for context. Use when the user asks about anything in their brain — people, ideas, tasks, saved links, books, etc.",
    {
      query: z.string().describe("Search query (works in French and English)"),
      type: z.string().optional().describe("Filter by node type"),
      tags: z.array(z.string()).optional().describe("Filter by tags (returns nodes that have at least one of these tags)"),
      limit: z.coerce.number().min(1).max(50).default(10).describe("Max results"),
    },
    async ({ query, type, tags, limit }) => {
      const result = await searchNodes(query, type ?? null, tags ?? null, limit, db, env);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );

  server.tool(
    "update_node",
    "Update a node's name, metadata, or tags. Metadata is merged (new fields added, existing fields updated). Tags are replaced if provided. Re-embeds automatically.",
    {
      node_id: z.string().describe("The node ID to update"),
      name: z.string().optional().describe("New name"),
      metadata: z.record(z.string(), z.unknown()).optional().describe("Metadata fields to add/update (merged with existing)"),
      tags: z.array(z.string()).optional().describe("New tags (replaces all existing tags)"),
    },
    async ({ node_id, name, metadata, tags }) => {
      const result = await updateNode(node_id, name ?? null, (metadata as Record<string, unknown>) ?? null, tags ?? null, db, env);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );

  server.tool(
    "delete_node",
    "Permanently delete a node and all its links and tags. Use when the user wants to remove something from the brain.",
    {
      node_id: z.string().describe("The node ID to delete"),
    },
    async ({ node_id }) => {
      const result = await deleteNode(node_id, db);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );

  server.tool(
    "link_manager",
    "Create or remove a link between two nodes. Use to manually connect related things or disconnect wrongly linked nodes.",
    {
      action: z.enum(["link", "unlink"]).describe("'link' to connect, 'unlink' to disconnect"),
      node_a_id: z.string().describe("First node ID"),
      node_b_id: z.string().describe("Second node ID"),
      label: z.string().optional().describe("Optional label for the link (e.g. 'recommended_by', 'authored_by')"),
      metadata: z.record(z.string(), z.unknown()).default({}).describe("Optional metadata on the link"),
    },
    async ({ action, node_a_id, node_b_id, label, metadata }) => {
      const result = await linkManager(action, node_a_id, node_b_id, label ?? null, metadata as Record<string, unknown>, db);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );

  server.tool(
    "get_stats",
    "Show brain statistics: total nodes by type, total links, total tags. Use when the user asks how big their brain is or wants an overview.",
    {},
    async () => {
      const result = await getStats(db);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );

  server.tool(
    "weekly_review",
    "Generate a weekly summary: recent nodes, unresolved actions, and brain stats. Use when the user asks for a review or wants to reflect on their week.",
    {},
    async () => {
      const result = await weeklyReview(db, env);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );

  server.tool(
    "forgotten_nodes",
    "Surface neglected or forgotten nodes — things saved but never revisited, or not accessed in a long time. Use when the user asks 'what am I forgetting?' or wants to rediscover old ideas.",
    {
      type: z.string().optional().describe("Filter by node type (e.g. 'bookmark', 'thought')"),
      limit: z.coerce.number().min(1).max(50).default(10).describe("Max results"),
    },
    async ({ type, limit }) => {
      const result = await forgottenNodes(type ?? null, limit, db);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );

  return server;
}
