import { eq, or, sql, inArray, and } from "drizzle-orm";
import type { TypeSchema } from "./validation.js";
import { nodeTypes, nodes, nodeLinks, nodeTags, tags as tagsTable } from "./schema.js";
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

  // Check KV cache first — avoids 7+ DB roundtrips on every request
  const cached = await env.BRAIN_KV.get("CORE_TYPES_SEEDED");
  if (cached) {
    seeded = true;
    return;
  }

  await seedCoreTypes(db, env);
  seeded = true;

  // Cache for 1 hour — matches cron interval
  await env.BRAIN_KV.put("CORE_TYPES_SEEDED", "1", { expirationTtl: 3600 });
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

async function migrateToV2(db: Database, env: Env): Promise<void> {
  const migrated = await getSetting<boolean>("core_types_migrated", db, env);
  if (migrated) return;

  console.log(JSON.stringify({ event: "migration", status: "starting" }));

  await db.transaction(async (tx) => {
    // 1. Resource absorbs bookmark/book/video
    await tx.execute(sql`
      UPDATE mb_nodes SET type = 'resource', metadata = metadata || '{"resource_type": "link"}'::jsonb
      WHERE type = 'bookmark'
    `);
    await tx.execute(sql`
      UPDATE mb_nodes SET type = 'resource', metadata = metadata || '{"resource_type": "book"}'::jsonb
      WHERE type = 'book'
    `);
    await tx.execute(sql`
      UPDATE mb_nodes SET type = 'resource', metadata = metadata || '{"resource_type": "video"}'::jsonb
      WHERE type = 'video'
    `);
    await tx.execute(sql`
      DELETE FROM mb_node_types WHERE name IN ('bookmark', 'book', 'video')
    `);

    // 2. Profile → person
    await migrateProfiles(tx, env);

    // 3. Project nodes from tags
    await migrateProjectTags(tx, env);
  });

  await setSetting("core_types_migrated", true, db, env);
  console.log(JSON.stringify({ event: "migration", status: "completed" }));
}

async function migrateProfiles(tx: Transaction, env: Env): Promise<void> {
  const profileNodes = await tx
    .select({ id: nodes.id, metadata: nodes.metadata })
    .from(nodes)
    .where(eq(nodes.type, "profile"));

  if (profileNodes.length === 0) return;

  // Build facet → content map
  const facets = new Map<string, string>();
  for (const p of profileNodes) {
    const meta = p.metadata as Record<string, unknown>;
    const facet = meta.facet as string | undefined;
    const content = meta.content as string | undefined;
    if (facet && content) facets.set(facet, content);
  }

  // Extract user name from identité facet
  const identité = facets.get("identité") ?? "";
  const firstLine = identité.split(/[.\n]/)[0]?.trim() ?? "";
  const nameMatch = firstLine.match(/^([A-ZÀ-Ý][a-zà-ÿ]+(?:\s+[A-ZÀ-Ý][a-zà-ÿ]+)*)/);
  const userName = nameMatch?.[1] ?? "User";

  // Find existing person with is_user: true
  const [existingUser] = await tx
    .select({ id: nodes.id, metadata: nodes.metadata })
    .from(nodes)
    .where(and(eq(nodes.type, "person"), sql`(${nodes.metadata}->>'is_user')::boolean = true`));

  const personMeta: Record<string, unknown> = {
    name: existingUser ? (existingUser.metadata as Record<string, unknown>).name : userName,
    is_user: true,
    ...(facets.has("identité") ? { identité: facets.get("identité") } : {}),
    ...(facets.has("préférences") ? { préférences: facets.get("préférences") } : {}),
    ...(facets.has("projets") ? { projets: facets.get("projets") } : {}),
    ...(facets.has("relations") ? { relations: facets.get("relations") } : {}),
  };

  if (existingUser) {
    const merged = { ...(existingUser.metadata as Record<string, unknown>), ...personMeta };
    const vector = await embed(`person: ${merged.name}`, env);
    await tx.update(nodes).set({ metadata: merged, embedding: vector }).where(eq(nodes.id, existingUser.id));
  } else {
    const nodeId = crypto.randomUUID();
    const vector = await embed(`person: ${personMeta.name}`, env);
    await tx.insert(nodes).values({
      id: nodeId,
      type: "person",
      metadata: personMeta,
      createdAt: new Date(),
      embedding: vector,
    });
  }

  // Delete profile nodes (tags + links first due to FK constraints)
  const profileIds = profileNodes.map((p) => p.id);
  await tx.delete(nodeTags).where(inArray(nodeTags.nodeId, profileIds));
  await tx.delete(nodeLinks).where(
    or(inArray(nodeLinks.nodeAId, profileIds), inArray(nodeLinks.nodeBId, profileIds))
  );
  await tx.delete(nodes).where(inArray(nodes.id, profileIds));

  // Delete profile type
  await tx.execute(sql`DELETE FROM mb_node_types WHERE name = 'profile'`);
}

async function migrateProjectTags(tx: Transaction, env: Env): Promise<void> {
  const projectTags = await tx
    .select({ name: tagsTable.name })
    .from(tagsTable)
    .where(eq(tagsTable.kind, "project"));

  for (const tag of projectTags) {
    const [existing] = await tx
      .select({ id: nodes.id })
      .from(nodes)
      .where(and(eq(nodes.type, "project"), sql`(${nodes.metadata}->>'name') = ${tag.name}`));

    if (existing) continue;

    const nodeId = crypto.randomUUID();
    const meta = { name: tag.name, status: "active" };
    const vector = await embed(`project: ${tag.name}`, env);

    await tx.insert(nodes).values({
      id: nodeId,
      type: "project",
      metadata: meta,
      createdAt: new Date(),
      embedding: vector,
    });

    await tx.insert(nodeTags).values({ nodeId, tagName: tag.name }).onConflictDoNothing();
  }
}
