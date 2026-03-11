import { eq } from "drizzle-orm";
import type { TypeSchema } from "./validation.js";
import { nodeTypes } from "./schema.js";
import { embed } from "./ai.js";
import { getSetting, setSetting } from "./settings.js";
import type { Database } from "./database.js";
import type { Env } from "./env.js";

export const CORE_TYPES: Record<string, { description: string; schema: TypeSchema }> = {
  action: {
    description: "Tasks, TODOs, commitments to act on",
    schema: {
      content: { type: "string", required: true, primary: true },
      priority: { type: "enum", values: ["low", "medium", "high"], default: "medium" },
      resolved: { type: "boolean", default: false },
      due_date: { type: "date" },
    },
  },
  goal: {
    description: "Objectives and intentions to work toward",
    schema: {
      content: { type: "string", required: true, primary: true },
      status: { type: "enum", values: ["active", "paused", "completed", "abandoned"], default: "active" },
      pinned_date: { type: "date" },
      target_date: { type: "date" },
    },
  },
  thought: {
    description: "Ideas, decisions, observations, insights",
    schema: {
      content: { type: "string", required: true, primary: true },
    },
  },
  person: {
    description: "People — contacts, collaborators, relationships",
    schema: {
      name: { type: "string", required: true, primary: true },
      role: { type: "string" },
      context: { type: "string" },
      is_user: { type: "boolean", default: false },
      identité: { type: "string" },
      préférences: { type: "string" },
      projets: { type: "string" },
      relations: { type: "string" },
    },
  },
  resource: {
    description: "Links, books, videos, articles — any external reference",
    schema: {
      title: { type: "string", required: true, primary: true },
      url: { type: "string" },
      resource_type: { type: "enum", values: ["link", "book", "video", "article", "podcast", "tool", "other"], default: "link" },
      author: { type: "string" },
    },
  },
  project: {
    description: "Active projects and workstreams",
    schema: {
      name: { type: "string", required: true, primary: true },
      status: { type: "enum", values: ["active", "paused", "completed", "archived"], default: "active" },
      description: { type: "string" },
    },
  },
};

export function isCoreType(name: string): boolean {
  return name in CORE_TYPES;
}

type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

let seeded = false;

export async function ensureCoreTypes(db: Database, env: Env): Promise<void> {
  if (seeded) return;
  await seedCoreTypes(db, env);
  seeded = true;
}

async function seedCoreTypes(db: Database, env: Env): Promise<void> {
  for (const [name, def] of Object.entries(CORE_TYPES)) {
    const [existing] = await db
      .select({ name: nodeTypes.name, description: nodeTypes.description, schema: nodeTypes.schema })
      .from(nodeTypes)
      .where(eq(nodeTypes.name, name));

    if (!existing) {
      const vector = await embed(`${name}: ${def.description}`, env);
      await db.insert(nodeTypes).values({
        name,
        description: def.description,
        schema: def.schema,
        createdAt: new Date(),
        embedding: vector,
      });
      continue;
    }

    const schemaChanged = JSON.stringify(existing.schema) !== JSON.stringify(def.schema);
    const descChanged = existing.description !== def.description;

    if (schemaChanged || descChanged) {
      const updates: Partial<{ description: string; schema: Record<string, unknown>; embedding: number[] }> = {};
      if (schemaChanged) updates.schema = def.schema;
      if (descChanged) {
        updates.description = def.description;
        updates.embedding = await embed(`${name}: ${def.description}`, env);
      }
      await db.update(nodeTypes).set(updates).where(eq(nodeTypes.name, name));
    }
  }

  await migrateToV2(db, env);
}

// Placeholder — filled by migration tasks (5-7)
// eslint-disable-next-line @typescript-eslint/no-unused-vars
async function migrateToV2(_db: Database, _env: Env): Promise<void> {
  // Gated by core_types_migrated setting
}
