import { eq } from "drizzle-orm";
import type { Env } from "./env.js";
import { embed } from "./ai.js";
import { skills } from "./schema.js";
import type { Database } from "./database.js";

export async function listSkills(
  db: Database
): Promise<{ skills: { name: string; description: string; updated_at: string }[] }> {
  const rows = await db
    .select({
      name: skills.name,
      description: skills.description,
      updatedAt: skills.updatedAt,
    })
    .from(skills)
    .orderBy(skills.name);

  return {
    skills: rows.map(r => ({
      name: r.name,
      description: r.description,
      updated_at: r.updatedAt.toISOString(),
    })),
  };
}

export async function loadSkill(
  name: string,
  db: Database
): Promise<{ name: string; content: string }> {
  const [row] = await db
    .select({ name: skills.name, content: skills.content })
    .from(skills)
    .where(eq(skills.name, name));
  if (!row) throw new Error(`Skill "${name}" not found`);
  return { name: row.name, content: row.content };
}

export async function manageSkill(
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
    await db.insert(skills).values({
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
      .select({ name: skills.name, description: skills.description })
      .from(skills)
      .where(eq(skills.name, name));
    if (!existing) throw new Error(`Skill "${name}" not found`);

    const newDesc = description ?? existing.description;
    const vector = await embed(`${name}: ${newDesc}`, env);

    await db.update(skills).set({
      ...(description ? { description } : {}),
      ...(content ? { content } : {}),
      embedding: vector,
      updatedAt: new Date(),
    }).where(eq(skills.name, name));
    return { ok: true, action, name };
  }

  if (action === "delete") {
    const [existing] = await db
      .select({ name: skills.name })
      .from(skills)
      .where(eq(skills.name, name));
    if (!existing) throw new Error(`Skill "${name}" not found`);

    await db.delete(skills).where(eq(skills.name, name));
    return { ok: true, action, name };
  }

  throw new Error(`Unknown action: ${action}`);
}
