import { pgTable, text, uuid, jsonb, index, timestamp, primaryKey } from "drizzle-orm/pg-core";
import { vector } from "drizzle-orm/pg-core";

export const nodeTypes = pgTable(
  "node_types",
  {
    name: text("name").primaryKey(),
    description: text("description").notNull(),
    schema: jsonb("schema").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    embedding: vector("embedding", { dimensions: 1024 }),
  },
  (table) => [
    index("node_types_embedding_idx").using("hnsw", table.embedding.op("vector_cosine_ops")),
  ]
);

export const nodes = pgTable(
  "nodes",
  {
    id: uuid("id").primaryKey(),
    type: text("type").notNull().references(() => nodeTypes.name),
    name: text("name").notNull(),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    embedding: vector("embedding", { dimensions: 1024 }),
  },
  (table) => [
    index("nodes_type_idx").on(table.type),
    index("nodes_created_at_idx").on(table.createdAt),
    index("nodes_embedding_idx").using("hnsw", table.embedding.op("vector_cosine_ops")),
  ]
);

export const nodeLinks = pgTable(
  "node_links",
  {
    nodeAId: uuid("node_a_id").notNull().references(() => nodes.id),
    nodeBId: uuid("node_b_id").notNull().references(() => nodes.id),
    label: text("label"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.nodeAId, table.nodeBId] }),
    index("node_links_a_idx").on(table.nodeAId),
    index("node_links_b_idx").on(table.nodeBId),
  ]
);

export const tags = pgTable(
  "tags",
  {
    name: text("name").primaryKey(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    embedding: vector("embedding", { dimensions: 1024 }),
  },
  (table) => [
    index("tags_embedding_idx").using("hnsw", table.embedding.op("vector_cosine_ops")),
  ]
);

export const nodeTags = pgTable(
  "node_tags",
  {
    nodeId: uuid("node_id").notNull().references(() => nodes.id),
    tagName: text("tag_name").notNull().references(() => tags.name),
  },
  (table) => [
    primaryKey({ columns: [table.nodeId, table.tagName] }),
  ]
);
