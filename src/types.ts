import { eq, count } from "drizzle-orm";
import type { Env } from "./env.js";
import { embed } from "./ai.js";
import { resolveNodeType } from "./dedup.js";
import { nodeTypes, nodes } from "./schema.js";
import type { Database } from "./database.js";
import { isCoreType } from "./core-types.js";

export async function createType(
  name: string,
  description: string,
  schema: Record<string, unknown>,
  db: Database,
  env: Env
): Promise<{ name: string; description: string; schema: Record<string, unknown>; created: boolean }> {
  const result = await resolveNodeType(name, description, schema, db, env);

  if (!result.created) {
    const [existing] = await db
      .select({ description: nodeTypes.description, schema: nodeTypes.schema })
      .from(nodeTypes)
      .where(eq(nodeTypes.name, result.name));
    return {
      name: result.name,
      description: existing?.description ?? description,
      schema: (existing?.schema as Record<string, unknown>) ?? schema,
      created: false,
    };
  }

  return { name: result.name, description, schema, created: true };
}

export async function listTypes(
  db: Database
): Promise<{ name: string; description: string; schema: Record<string, unknown>; created_at: string }[]> {
  const rows = await db
    .select({
      name: nodeTypes.name,
      description: nodeTypes.description,
      schema: nodeTypes.schema,
      createdAt: nodeTypes.createdAt,
    })
    .from(nodeTypes)
    .orderBy(nodeTypes.name);

  return rows.map(r => ({
    name: r.name,
    description: r.description,
    schema: r.schema as Record<string, unknown>,
    created_at: r.createdAt.toISOString(),
  }));
}

export async function updateType(
  name: string,
  description: string | null,
  schema: Record<string, unknown> | null,
  db: Database,
  env: Env
): Promise<{ ok: true; name: string; description: string; schema: Record<string, unknown> }> {
  if (isCoreType(name)) {
    throw new Error(`Cannot modify core type "${name}". Core type schemas are managed in code.`);
  }
  const [existing] = await db
    .select({ name: nodeTypes.name, description: nodeTypes.description, schema: nodeTypes.schema })
    .from(nodeTypes)
    .where(eq(nodeTypes.name, name));
  if (!existing) throw new Error(`Node type "${name}" not found`);

  const newDesc = description ?? existing.description;
  const newSchema = schema ?? (existing.schema as Record<string, unknown>);

  const vector = await embed(`${name}: ${newDesc}`, env);
  await db.update(nodeTypes).set({
    ...(description ? { description: newDesc } : {}),
    ...(schema ? { schema: newSchema } : {}),
    embedding: vector,
  }).where(eq(nodeTypes.name, name));

  return { ok: true, name, description: newDesc, schema: newSchema };
}

export async function deleteType(
  name: string,
  db: Database
): Promise<{ ok: true; name: string }> {
  if (isCoreType(name)) {
    throw new Error(`Cannot delete core type "${name}". Core types are protected.`);
  }
  const [existing] = await db
    .select({ name: nodeTypes.name })
    .from(nodeTypes)
    .where(eq(nodeTypes.name, name));
  if (!existing) throw new Error(`Node type "${name}" not found`);

  const [usage] = await db
    .select({ count: count() })
    .from(nodes)
    .where(eq(nodes.type, name));
  if (usage && usage.count > 0) {
    throw new Error(`Cannot delete type "${name}": ${usage.count} nodes still use it`);
  }

  await db.delete(nodeTypes).where(eq(nodeTypes.name, name));
  return { ok: true, name };
}
