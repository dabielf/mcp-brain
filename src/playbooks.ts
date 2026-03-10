import { eq } from "drizzle-orm";
import type { Env } from "./env.js";
import { embed } from "./ai.js";
import { playbooks } from "./schema.js";
import type { Database } from "./database.js";

export async function listPlaybooks(
  db: Database
): Promise<{ playbooks: { name: string; description: string; updated_at: string }[] }> {
  const rows = await db
    .select({
      name: playbooks.name,
      description: playbooks.description,
      updatedAt: playbooks.updatedAt,
    })
    .from(playbooks)
    .orderBy(playbooks.name);

  return {
    playbooks: rows.map(r => ({
      name: r.name,
      description: r.description,
      updated_at: r.updatedAt.toISOString(),
    })),
  };
}

export async function loadPlaybook(
  name: string,
  db: Database
): Promise<{ name: string; content: string }> {
  const [row] = await db
    .select({ name: playbooks.name, content: playbooks.content })
    .from(playbooks)
    .where(eq(playbooks.name, name));
  if (!row) throw new Error(`Playbook "${name}" not found`);
  return { name: row.name, content: row.content };
}

export async function managePlaybook(
  action: "create" | "update" | "delete",
  name: string,
  description: string | null,
  content: string | null,
  db: Database,
  env: Env
): Promise<{ ok: true; action: string; name: string }> {
  if (action === "create") {
    if (!description) throw new Error("description is required for create");
    if (!content) throw new Error("content is required for create");

    const vector = await embed(`${name}: ${description}`, env);
    const now = new Date();
    await db.insert(playbooks).values({
      name,
      description,
      content,
      embedding: vector,
      createdAt: now,
      updatedAt: now,
    });
    return { ok: true, action, name };
  }

  if (action === "update") {
    const [existing] = await db
      .select({ name: playbooks.name, description: playbooks.description })
      .from(playbooks)
      .where(eq(playbooks.name, name));
    if (!existing) throw new Error(`Playbook "${name}" not found`);

    const newDesc = description ?? existing.description;
    const vector = await embed(`${name}: ${newDesc}`, env);

    await db.update(playbooks).set({
      ...(description ? { description } : {}),
      ...(content ? { content } : {}),
      embedding: vector,
      updatedAt: new Date(),
    }).where(eq(playbooks.name, name));
    return { ok: true, action, name };
  }

  if (action === "delete") {
    const [existing] = await db
      .select({ name: playbooks.name })
      .from(playbooks)
      .where(eq(playbooks.name, name));
    if (!existing) throw new Error(`Playbook "${name}" not found`);

    await db.delete(playbooks).where(eq(playbooks.name, name));
    return { ok: true, action, name };
  }

  throw new Error(`Unknown action: ${action}`);
}
