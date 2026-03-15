import { pgTable, text, uuid, jsonb, index, timestamp, primaryKey, integer, real, boolean } from "drizzle-orm/pg-core";
import { vector } from "drizzle-orm/pg-core";

export const nodeTypes = pgTable(
  "mb_node_types",
  {
    name: text("name").primaryKey(),
    description: text("description").notNull(),
    schema: jsonb("schema").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    embedding: vector("embedding", { dimensions: 1024 }),
  },
  (table) => [
    index("mb_node_types_embedding_idx").using("hnsw", table.embedding.op("vector_cosine_ops")),
  ]
);

export const nodes = pgTable(
  "mb_nodes",
  {
    id: uuid("id").primaryKey(),
    type: text("type").notNull().references(() => nodeTypes.name),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    embedding: vector("embedding", { dimensions: 1024 }),
    accessCount: integer("access_count").notNull().default(0),
    lastAccessed: timestamp("last_accessed", { withTimezone: true }),
    consolidatedAt: timestamp("consolidated_at", { withTimezone: true }),
    importance: real("importance"),
    pipelineProcessedAt: timestamp("pipeline_processed_at", { withTimezone: true }),
  },
  (table) => [
    index("mb_nodes_type_idx").on(table.type),
    index("mb_nodes_created_at_idx").on(table.createdAt),
    index("mb_nodes_importance_idx").on(table.importance),
    index("mb_nodes_pipeline_idx").on(table.pipelineProcessedAt),
    index("mb_nodes_embedding_idx").using("hnsw", table.embedding.op("vector_cosine_ops")),
  ]
);

export const nodeLinks = pgTable(
  "mb_node_links",
  {
    nodeAId: uuid("node_a_id").notNull().references(() => nodes.id),
    nodeBId: uuid("node_b_id").notNull().references(() => nodes.id),
    label: text("label"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    score: real("score").notNull().default(0.5),
  },
  (table) => [
    primaryKey({ columns: [table.nodeAId, table.nodeBId] }),
    index("mb_node_links_a_idx").on(table.nodeAId),
    index("mb_node_links_b_idx").on(table.nodeBId),
    index("mb_node_links_score_idx").on(table.score),
  ]
);

export const tags = pgTable(
  "mb_tags",
  {
    name: text("name").primaryKey(),
    kind: text("kind").notNull().default("tag"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    embedding: vector("embedding", { dimensions: 1024 }),
  },
  (table) => [
    index("mb_tags_embedding_idx").using("hnsw", table.embedding.op("vector_cosine_ops")),
  ]
);

export const nodeTags = pgTable(
  "mb_node_tags",
  {
    nodeId: uuid("node_id").notNull().references(() => nodes.id),
    tagName: text("tag_name").notNull().references(() => tags.name),
  },
  (table) => [
    primaryKey({ columns: [table.nodeId, table.tagName] }),
    index("mb_node_tags_tag_name_idx").on(table.tagName),
  ]
);

export const settings = pgTable("mb_settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").$type<unknown>().notNull(),
});

export const playbooks = pgTable(
  "mb_playbooks",
  {
    name: text("name").primaryKey(),
    description: text("description").notNull(),
    content: text("content").notNull(),
    embedding: vector("embedding", { dimensions: 1024 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("mb_playbooks_embedding_idx").using("hnsw", table.embedding.op("vector_cosine_ops")),
  ]
);

export const contexts = pgTable(
  "mb_contexts",
  {
    name: text("name").primaryKey(),
    contextType: text("context_type").notNull().default("thematic"),
    content: text("content").notNull().default(""),
    pendingUpdates: jsonb("pending_updates").$type<unknown[] | null>(),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    embedding: vector("embedding", { dimensions: 1024 }),
    lastTouched: timestamp("last_touched", { withTimezone: true }).notNull(),
    pinned: boolean("pinned").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("idx_mb_contexts_type").on(table.contextType),
    index("idx_mb_contexts_last_touched").on(table.lastTouched),
    index("idx_mb_contexts_pinned").on(table.pinned),
    index("idx_mb_contexts_embedding").using("hnsw", table.embedding.op("vector_cosine_ops")),
  ]
);
