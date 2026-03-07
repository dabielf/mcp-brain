import { eq, sql, and, or, count, inArray } from "drizzle-orm";
import { cosineDistance } from "drizzle-orm";
import type { Env } from "./env.js";
import { AUTO_LINK_MIN, AUTO_LINK_MAX } from "./env.js";
import { embed, extractAiText, cleanJsonResponse } from "./ai.js";
import { resolveNode, resolveTag } from "./dedup.js";
import { getSetting } from "./settings.js";
import { validateMetadata, getPrimaryField, buildEmbedText } from "./validation.js";
import { nodes, nodeTypes, nodeLinks, tags, nodeTags } from "./schema.js";
import type { Database } from "./database.js";

export async function createNode(
  type: string,
  metadata: Record<string, unknown>,
  tagNames: string[],
  db: Database,
  env: Env
): Promise<{
  id: string;
  type: string;
  metadata: Record<string, unknown>;
  created: boolean;
  tags: string[];
  links: string[];
}> {
  const [typeRow] = await db
    .select({ name: nodeTypes.name, schema: nodeTypes.schema })
    .from(nodeTypes)
    .where(eq(nodeTypes.name, type));
  if (!typeRow) throw new Error(`Node type "${type}" does not exist. Create it first with create_type.`);

  const schema = typeRow.schema as Record<string, unknown>;
  if (Object.keys(schema).length > 0) {
    const validation = validateMetadata(metadata, schema);
    if (!validation.valid) {
      throw new Error(`Metadata validation failed: ${validation.errors.join("; ")}`);
    }
    metadata = validation.withDefaults;
  }

  const result = await resolveNode({ type, metadata }, schema, db, env);

  const resolvedTags: string[] = [];
  for (const tag of tagNames) {
    const resolved = await resolveTag(tag, db, env);
    resolvedTags.push(resolved.name);
    await db.insert(nodeTags)
      .values({ nodeId: result.id, tagName: resolved.name })
      .onConflictDoNothing();
  }

  const primaryField = getPrimaryField(schema);
  const nodeLabel = primaryField ? String(metadata[primaryField] ?? "") : JSON.stringify(metadata);

  const autoLinks: string[] = [];
  if (result.created) {
    const embedText = buildEmbedText(type, metadata, schema);
    const vector = await embed(embedText, env);

    const similarity = sql<number>`1 - (${cosineDistance(nodes.embedding, vector)})`;
    const related = await db
      .select({
        id: nodes.id,
        score: similarity,
      })
      .from(nodes)
      .where(sql`${nodes.id} != ${result.id}`)
      .orderBy(cosineDistance(nodes.embedding, vector))
      .limit(10);

    const toLink = related.filter(r => r.score >= AUTO_LINK_MIN && r.score < AUTO_LINK_MAX);

    for (const r of toLink) {
      await db.insert(nodeLinks).values({
        nodeAId: result.id,
        nodeBId: r.id,
        label: null,
        metadata: {},
        score: r.score,
        createdAt: new Date(),
      }).onConflictDoNothing();

      autoLinks.push(r.id);
    }

    // Auto-consolidate linked entity-type nodes
    if (autoLinks.length > 0) {
      const consolidateTypes = (await getSetting<string[]>("auto_consolidate_types", db, env)) ?? [];
      if (consolidateTypes.length > 0) {
        const linkedNodeRows = await db
          .select({ id: nodes.id, type: nodes.type })
          .from(nodes)
          .where(inArray(nodes.id, autoLinks));
        for (const ln of linkedNodeRows) {
          if (consolidateTypes.includes(ln.type)) {
            await consolidateNode(ln.id, db, env);
          }
        }
      }
    }
  }

  return {
    id: result.id,
    type: result.type,
    metadata: result.metadata,
    created: result.created,
    tags: resolvedTags,
    links: autoLinks,
  };
}

type SearchResult = {
  id: string;
  type: string;
  metadata: Record<string, unknown>;
  tags: string[];
  created_at: string;
  score: number;
  access_count: number;
  last_accessed: string | null;
  links: { id: string; type: string; label: string | null; summary: string; score: number }[];
};

async function hydrateResults(
  rows: { id: string; type: string; metadata: unknown; createdAt: Date; score: number; accessCount: number; lastAccessed: Date | null }[],
  tagFilter: string[] | null,
  includeLinks: boolean,
  db: Database,
): Promise<SearchResult[]> {
  const results = await Promise.all(rows.map(async (r) => {
    const tagRows = await db
      .select({ tagName: nodeTags.tagName })
      .from(nodeTags)
      .where(eq(nodeTags.nodeId, r.id));
    const nodeTagNames = tagRows.map(t => t.tagName);

    if (tagFilter && tagFilter.length > 0) {
      if (!tagFilter.some(t => nodeTagNames.includes(t))) return null;
    }

    const links: { id: string; type: string; label: string | null; summary: string; score: number }[] = [];

    if (includeLinks) {
      const linkedA = await db
        .select({ id: nodeLinks.nodeBId, label: nodeLinks.label, score: nodeLinks.score })
        .from(nodeLinks)
        .where(eq(nodeLinks.nodeAId, r.id));

      const linkedB = await db
        .select({ id: nodeLinks.nodeAId, label: nodeLinks.label, score: nodeLinks.score })
        .from(nodeLinks)
        .where(eq(nodeLinks.nodeBId, r.id));

      const linkedIds = [...linkedA, ...linkedB];
      linkedIds.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
      const cappedLinks = linkedIds.length > 10
        ? linkedIds.filter(l => (l.score ?? 0) >= 0.4).slice(0, 10)
        : linkedIds;

      if (cappedLinks.length > 0) {
        const linkedNodes = await db
          .select({ id: nodes.id, type: nodes.type, metadata: nodes.metadata })
          .from(nodes)
          .where(inArray(nodes.id, cappedLinks.map(l => l.id)));

        const linkedTypes = [...new Set(linkedNodes.map(n => n.type))];
        const typeRows = await db
          .select({ name: nodeTypes.name, schema: nodeTypes.schema })
          .from(nodeTypes)
          .where(inArray(nodeTypes.name, linkedTypes));
        const typeSchemas = Object.fromEntries(typeRows.map(t => [t.name, t.schema as Record<string, unknown>]));

        for (const ln of linkedNodes) {
          const linkInfo = cappedLinks.find(l => l.id === ln.id);
          const schema = typeSchemas[ln.type] ?? {};
          const primary = getPrimaryField(schema);
          const meta = ln.metadata as Record<string, unknown>;
          const primaryVal = primary ? String(meta[primary] ?? "") : JSON.stringify(meta);
          const summary = primaryVal.length > 100 ? primaryVal.slice(0, 100) + "..." : primaryVal;
          links.push({
            id: ln.id,
            type: ln.type,
            label: linkInfo?.label ?? null,
            summary,
            score: linkInfo?.score ?? 0,
          });
        }

        links.sort((a, b) => b.score - a.score);
      }
    }

    return {
      id: r.id,
      type: r.type,
      metadata: r.metadata as Record<string, unknown>,
      tags: nodeTagNames,
      created_at: r.createdAt.toISOString(),
      score: r.score,
      access_count: r.accessCount,
      last_accessed: r.lastAccessed?.toISOString() ?? null,
      links,
    };
  }));

  const filtered = results.filter((r): r is NonNullable<typeof r> => r !== null);

  // Bump access count for returned nodes (fire-and-forget)
  const returnedIds = filtered.map(r => r.id);
  if (returnedIds.length > 0) {
    await db.update(nodes)
      .set({
        accessCount: sql`${nodes.accessCount} + 1`,
        lastAccessed: sql`NOW()`,
      })
      .where(inArray(nodes.id, returnedIds));
  }

  return filtered;
}

export async function searchNodes(
  query: string | null,
  type: string | null,
  tagFilter: string[] | null,
  limit: number,
  includeLinks: boolean,
  sort: "relevance" | "newest" | "oldest",
  since: string | null,
  db: Database,
  env: Env
): Promise<{ results: SearchResult[] }> {
  // Resolve sinceDate if provided
  let sinceDate: Date | null = null;
  if (since) {
    const timezone = await getSetting<string>("user_timezone", db, env);
    if (!timezone) {
      throw new Error(
        "No timezone configured. Ask the user for their location and use set_setting to save their timezone (IANA format, e.g. 'Indian/Reunion') before retrying."
      );
    }
    const naive = new Date(since + "T00:00:00Z");
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
      hour12: false,
    }).formatToParts(naive);
    const get = (t: string) => parts.find(p => p.type === t)?.value ?? "0";
    const inTz = new Date(`${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}:${get("second")}Z`);
    const offsetMs = inTz.getTime() - naive.getTime();
    sinceDate = new Date(naive.getTime() - offsetMs);
  }

  const conditions = [];
  if (type) conditions.push(eq(nodes.type, type));
  if (sinceDate) conditions.push(sql`${nodes.createdAt} >= ${sinceDate.toISOString()}::timestamptz`);

  // Path A: Chronological browse (sort != "relevance" AND query is null)
  if (sort !== "relevance" && !query) {
    const rows = await db
      .select({
        id: nodes.id,
        type: nodes.type,
        metadata: nodes.metadata,
        createdAt: nodes.createdAt,
        accessCount: nodes.accessCount,
        lastAccessed: nodes.lastAccessed,
      })
      .from(nodes)
      .where(conditions.length > 0 ? and(...conditions) : undefined)
      .orderBy(sort === "newest" ? sql`${nodes.createdAt} DESC` : sql`${nodes.createdAt} ASC`)
      .limit(limit);

    const hydrated = rows.map(r => ({ ...r, score: 0 }));
    const results = await hydrateResults(hydrated, tagFilter, includeLinks, db);
    return { results };
  }

  // Path B: Semantic + time sort (sort != "relevance" AND query is provided)
  if (sort !== "relevance" && query) {
    const vector = await embed(query, env);
    const similarity = sql<number>`1 - (${cosineDistance(nodes.embedding, vector)})`;

    const cosineCondition = sql`1 - (${cosineDistance(nodes.embedding, vector)}) > 0.3`;
    const allConditions = [...conditions, cosineCondition];

    const rows = await db
      .select({
        id: nodes.id,
        type: nodes.type,
        metadata: nodes.metadata,
        createdAt: nodes.createdAt,
        cosineScore: similarity,
        accessCount: nodes.accessCount,
        lastAccessed: nodes.lastAccessed,
      })
      .from(nodes)
      .where(and(...allConditions))
      .orderBy(sort === "newest" ? sql`${nodes.createdAt} DESC` : sql`${nodes.createdAt} ASC`)
      .limit(limit);

    const hydrated = rows.map(r => ({ ...r, score: r.cosineScore }));
    const results = await hydrateResults(hydrated, tagFilter, includeLinks, db);
    return { results };
  }

  // Path C: Relevance sort (sort == "relevance") — existing behavior
  const vector = await embed(query!, env);
  const similarity = sql<number>`1 - (${cosineDistance(nodes.embedding, vector)})`;

  const rows = await db
    .select({
      id: nodes.id,
      type: nodes.type,
      metadata: nodes.metadata,
      createdAt: nodes.createdAt,
      cosineScore: similarity,
      accessCount: nodes.accessCount,
      lastAccessed: nodes.lastAccessed,
    })
    .from(nodes)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(cosineDistance(nodes.embedding, vector))
    .limit(limit * 2); // fetch extra to allow reranking

  // Compute blended score in JS
  const maxCount = Math.max(...rows.map(r => r.accessCount), 0);
  const maxLog = Math.log2(maxCount + 1) || 1;
  const now = Date.now();

  const scored = rows.map(r => {
    const daysSince = r.lastAccessed
      ? (now - r.lastAccessed.getTime()) / 86400000
      : (now - r.createdAt.getTime()) / 86400000;
    const recency = 1 / (1 + daysSince / 30);
    const strength = maxCount > 0
      ? (Math.log2(r.accessCount + 1) / maxLog) * recency
      : 0;
    return { ...r, score: 0.9 * r.cosineScore + 0.1 * strength };
  });

  scored.sort((a, b) => b.score - a.score);
  const topRows = scored.slice(0, limit);

  const results = await hydrateResults(topRows, tagFilter, includeLinks, db);
  return { results };
}

export async function updateNode(
  nodeId: string,
  metadata: Record<string, unknown> | null,
  tagNames: string[] | null,
  db: Database,
  env: Env
): Promise<{ ok: true; id: string; metadata: Record<string, unknown>; tags: string[] }> {
  const [existing] = await db
    .select({ id: nodes.id, type: nodes.type, metadata: nodes.metadata })
    .from(nodes)
    .where(eq(nodes.id, nodeId));
  if (!existing) throw new Error("Node not found");

  const newMetadata = metadata
    ? { ...(existing.metadata as Record<string, unknown>), ...metadata }
    : (existing.metadata as Record<string, unknown>);

  const [typeRow] = await db
    .select({ schema: nodeTypes.schema })
    .from(nodeTypes)
    .where(eq(nodeTypes.name, existing.type));

  const schema = (typeRow?.schema as Record<string, unknown>) ?? {};
  if (Object.keys(schema).length > 0) {
    const validation = validateMetadata(newMetadata, schema);
    if (!validation.valid) {
      throw new Error(`Metadata validation failed: ${validation.errors.join("; ")}`);
    }
  }

  const embedText = buildEmbedText(existing.type, newMetadata, schema);
  const vector = await embed(embedText, env);

  await db.update(nodes).set({
    ...(metadata ? { metadata: newMetadata } : {}),
    embedding: vector,
  }).where(eq(nodes.id, nodeId));

  let resolvedTags: string[] = [];
  if (tagNames !== null) {
    await db.delete(nodeTags).where(eq(nodeTags.nodeId, nodeId));
    for (const tag of tagNames) {
      const resolved = await resolveTag(tag, db, env);
      resolvedTags.push(resolved.name);
      await db.insert(nodeTags)
        .values({ nodeId, tagName: resolved.name })
        .onConflictDoNothing();
    }
  } else {
    const tagRows = await db
      .select({ tagName: nodeTags.tagName })
      .from(nodeTags)
      .where(eq(nodeTags.nodeId, nodeId));
    resolvedTags = tagRows.map(t => t.tagName);
  }

  return { ok: true, id: nodeId, metadata: newMetadata, tags: resolvedTags };
}

export async function deleteNode(
  nodeId: string,
  db: Database
): Promise<{ ok: true; node_id: string; deleted_type: string; deleted_metadata: Record<string, unknown> }> {
  const [existing] = await db
    .select({ id: nodes.id, type: nodes.type, metadata: nodes.metadata })
    .from(nodes)
    .where(eq(nodes.id, nodeId));
  if (!existing) throw new Error("Node not found");

  await db.delete(nodeLinks).where(or(
    eq(nodeLinks.nodeAId, nodeId),
    eq(nodeLinks.nodeBId, nodeId),
  ));
  await db.delete(nodeTags).where(eq(nodeTags.nodeId, nodeId));
  await db.delete(nodes).where(eq(nodes.id, nodeId));

  return { ok: true, node_id: nodeId, deleted_type: existing.type, deleted_metadata: existing.metadata as Record<string, unknown> };
}

export async function listTags(
  type: string | null,
  kind: string | null,
  db: Database
): Promise<{ tags: { name: string; kind: string; node_count: number }[] }> {
  const conditions = [];
  if (kind) conditions.push(eq(tags.kind, kind));

  if (type) {
    const rows = await db
      .select({ name: nodeTags.tagName, kind: tags.kind, count: count() })
      .from(nodeTags)
      .innerJoin(nodes, eq(nodeTags.nodeId, nodes.id))
      .innerJoin(tags, eq(nodeTags.tagName, tags.name))
      .where(conditions.length > 0 ? and(eq(nodes.type, type), ...conditions) : eq(nodes.type, type))
      .groupBy(nodeTags.tagName, tags.kind)
      .orderBy(sql`count(*) DESC`);
    return { tags: rows.map(r => ({ name: r.name, kind: r.kind, node_count: r.count })) };
  }

  const rows = await db
    .select({ name: nodeTags.tagName, kind: tags.kind, count: count() })
    .from(nodeTags)
    .innerJoin(tags, eq(nodeTags.tagName, tags.name))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .groupBy(nodeTags.tagName, tags.kind)
    .orderBy(sql`count(*) DESC`);
  return { tags: rows.map(r => ({ name: r.name, kind: r.kind, node_count: r.count })) };
}

export async function updateTag(
  tagName: string,
  newName: string | null,
  kind: string | null,
  db: Database,
  env: Env
): Promise<{ ok: true; name: string; kind: string }> {
  const [existing] = await db.select({ name: tags.name, kind: tags.kind }).from(tags).where(eq(tags.name, tagName));
  if (!existing) throw new Error(`Tag "${tagName}" not found`);

  let finalName = tagName;
  let finalKind = existing.kind;

  if (newName && newName !== tagName) {
    const [conflict] = await db.select({ name: tags.name }).from(tags).where(eq(tags.name, newName));
    if (conflict) throw new Error(`Tag "${newName}" already exists`);

    const vector = await embed(newName, env);
    await db.insert(tags).values({ name: newName, kind: kind ?? existing.kind, createdAt: new Date(), embedding: vector });
    await db.update(nodeTags).set({ tagName: newName }).where(eq(nodeTags.tagName, tagName));
    await db.delete(tags).where(eq(tags.name, tagName));
    finalName = newName;
    finalKind = kind ?? existing.kind;
  } else if (kind) {
    await db.update(tags).set({ kind }).where(eq(tags.name, tagName));
    finalKind = kind;
  }

  return { ok: true, name: finalName, kind: finalKind };
}

export async function getStats(
  db: Database
): Promise<{
  total_nodes: number;
  nodes_by_type: Record<string, number>;
  total_links: number;
  total_tags: number;
}> {
  const typeCountRows = await db
    .select({ type: nodes.type, count: count() })
    .from(nodes)
    .groupBy(nodes.type);

  const nodesByType: Record<string, number> = {};
  let totalNodes = 0;
  for (const row of typeCountRows) {
    nodesByType[row.type] = row.count;
    totalNodes += row.count;
  }

  const [linkCount] = await db.select({ count: count() }).from(nodeLinks);
  const [tagCount] = await db.select({ count: count() }).from(tags);

  return {
    total_nodes: totalNodes,
    nodes_by_type: nodesByType,
    total_links: linkCount?.count ?? 0,
    total_tags: tagCount?.count ?? 0,
  };
}

export async function linkManager(
  action: "link" | "unlink",
  nodeAId: string,
  nodeBId: string,
  label: string | null,
  metadata: Record<string, unknown>,
  db: Database,
  env: Env
): Promise<{ ok: true; action: string; node_a: string; node_b: string; score?: number }> {
  const [nodeA] = await db.select({ id: nodes.id, embedding: nodes.embedding }).from(nodes).where(eq(nodes.id, nodeAId));
  const [nodeB] = await db.select({ id: nodes.id, embedding: nodes.embedding }).from(nodes).where(eq(nodes.id, nodeBId));
  if (!nodeA) throw new Error(`Node ${nodeAId} not found`);
  if (!nodeB) throw new Error(`Node ${nodeBId} not found`);

  if (action === "link") {
    let score = 0.5;
    if (nodeA.embedding && nodeB.embedding) {
      const [row] = await db.select({
        score: sql<number>`1 - (${cosineDistance(nodes.embedding, nodeB.embedding)})`,
      }).from(nodes).where(eq(nodes.id, nodeAId));
      if (row) score = row.score;
    }

    await db.insert(nodeLinks).values({
      nodeAId,
      nodeBId,
      label,
      metadata,
      score,
      createdAt: new Date(),
    }).onConflictDoNothing();

    return { ok: true, action, node_a: nodeAId, node_b: nodeBId, score };
  } else {
    await db.delete(nodeLinks).where(and(
      eq(nodeLinks.nodeAId, nodeAId),
      eq(nodeLinks.nodeBId, nodeBId),
    ));
    await db.delete(nodeLinks).where(and(
      eq(nodeLinks.nodeAId, nodeBId),
      eq(nodeLinks.nodeBId, nodeAId),
    ));
    return { ok: true, action, node_a: nodeAId, node_b: nodeBId };
  }
}

export async function weeklyReview(
  db: Database,
  env: Env
): Promise<{
  period: { start: string; end: string };
  new_nodes: { type: string; metadata: Record<string, unknown>; created_at: string }[];
  unresolved_actions: { id: string; metadata: Record<string, unknown>; priority: string; due_date: string | null }[];
  most_accessed: { id: string; type: string; metadata: Record<string, unknown>; access_count: number }[];
  forgotten: { id: string; type: string; metadata: Record<string, unknown>; access_count: number; last_accessed: string | null }[];
  stats: { total_nodes: number; nodes_by_type: Record<string, number>; total_links: number };
}> {
  const now = new Date();
  const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

  const recentNodes = await db
    .select({
      type: nodes.type,
      metadata: nodes.metadata,
      createdAt: nodes.createdAt,
    })
    .from(nodes)
    .where(sql`${nodes.createdAt} >= ${weekAgo.toISOString()}::timestamptz`)
    .orderBy(nodes.createdAt);

  const unresolvedActions = await db
    .select({
      id: nodes.id,
      metadata: nodes.metadata,
    })
    .from(nodes)
    .where(and(
      eq(nodes.type, "action"),
      sql`(${nodes.metadata}->>'resolved')::boolean IS NOT TRUE`
    ));

  const mostAccessed = await db
    .select({
      id: nodes.id,
      type: nodes.type,
      metadata: nodes.metadata,
      accessCount: nodes.accessCount,
    })
    .from(nodes)
    .where(sql`${nodes.lastAccessed} >= ${weekAgo.toISOString()}::timestamptz`)
    .orderBy(sql`${nodes.accessCount} DESC`)
    .limit(5);

  const forgotten = await db
    .select({
      id: nodes.id,
      type: nodes.type,
      metadata: nodes.metadata,
      accessCount: nodes.accessCount,
      lastAccessed: nodes.lastAccessed,
    })
    .from(nodes)
    .orderBy(
      sql`${nodes.accessCount} ASC`,
      sql`${nodes.lastAccessed} ASC NULLS FIRST`,
      sql`${nodes.createdAt} ASC`
    )
    .limit(5);

  const stats = await getStats(db);

  return {
    period: {
      start: weekAgo.toISOString().split("T")[0]!,
      end: now.toISOString().split("T")[0]!,
    },
    new_nodes: recentNodes.map(n => ({
      type: n.type,
      metadata: n.metadata as Record<string, unknown>,
      created_at: n.createdAt.toISOString(),
    })),
    unresolved_actions: unresolvedActions.map(a => {
      const meta = a.metadata as Record<string, unknown>;
      return {
        id: a.id,
        metadata: meta,
        priority: (meta.priority as string) ?? "medium",
        due_date: (meta.due_date as string) ?? null,
      };
    }),
    most_accessed: mostAccessed.map(n => ({
      id: n.id,
      type: n.type,
      metadata: n.metadata as Record<string, unknown>,
      access_count: n.accessCount,
    })),
    forgotten: forgotten.map(n => ({
      id: n.id,
      type: n.type,
      metadata: n.metadata as Record<string, unknown>,
      access_count: n.accessCount,
      last_accessed: n.lastAccessed?.toISOString() ?? null,
    })),
    stats: {
      total_nodes: stats.total_nodes,
      nodes_by_type: stats.nodes_by_type,
      total_links: stats.total_links,
    },
  };
}

export async function forgottenNodes(
  type: string | null,
  limit: number,
  db: Database
): Promise<{
  results: {
    id: string;
    type: string;
    metadata: Record<string, unknown>;
    tags: string[];
    created_at: string;
    access_count: number;
    last_accessed: string | null;
  }[];
}> {
  const conditions = [];
  if (type) conditions.push(eq(nodes.type, type));

  const rows = await db
    .select({
      id: nodes.id,
      type: nodes.type,
      metadata: nodes.metadata,
      createdAt: nodes.createdAt,
      accessCount: nodes.accessCount,
      lastAccessed: nodes.lastAccessed,
    })
    .from(nodes)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(
      sql`${nodes.accessCount} ASC`,
      sql`${nodes.lastAccessed} ASC NULLS FIRST`,
      sql`${nodes.createdAt} ASC`
    )
    .limit(limit);

  const results = await Promise.all(rows.map(async (r) => {
    const tagRows = await db
      .select({ tagName: nodeTags.tagName })
      .from(nodeTags)
      .where(eq(nodeTags.nodeId, r.id));

    return {
      id: r.id,
      type: r.type,
      metadata: r.metadata as Record<string, unknown>,
      tags: tagRows.map(t => t.tagName),
      created_at: r.createdAt.toISOString(),
      access_count: r.accessCount,
      last_accessed: r.lastAccessed?.toISOString() ?? null,
    };
  }));

  return { results };
}

export async function exploreConnections(
  nodeId: string,
  sort: "strongest" | "weakest",
  minScore: number | null,
  maxScore: number | null,
  limit: number,
  db: Database
): Promise<{
  node_id: string;
  connections: { id: string; type: string; label: string | null; summary: string; score: number }[];
}> {
  const [target] = await db.select({ id: nodes.id }).from(nodes).where(eq(nodes.id, nodeId));
  if (!target) throw new Error("Node not found");

  const linkedA = await db
    .select({ id: nodeLinks.nodeBId, label: nodeLinks.label, score: nodeLinks.score })
    .from(nodeLinks)
    .where(eq(nodeLinks.nodeAId, nodeId));
  const linkedB = await db
    .select({ id: nodeLinks.nodeAId, label: nodeLinks.label, score: nodeLinks.score })
    .from(nodeLinks)
    .where(eq(nodeLinks.nodeBId, nodeId));

  let allLinks = [...linkedA, ...linkedB];

  if (minScore !== null) allLinks = allLinks.filter(l => l.score >= minScore);
  if (maxScore !== null) allLinks = allLinks.filter(l => l.score <= maxScore);

  if (sort === "strongest") {
    allLinks.sort((a, b) => b.score - a.score);
  } else {
    allLinks.sort((a, b) => a.score - b.score);
  }

  allLinks = allLinks.slice(0, limit);

  if (allLinks.length === 0) {
    return { node_id: nodeId, connections: [] };
  }

  const linkedNodes = await db
    .select({ id: nodes.id, type: nodes.type, metadata: nodes.metadata })
    .from(nodes)
    .where(inArray(nodes.id, allLinks.map(l => l.id)));

  const linkedTypes = [...new Set(linkedNodes.map(n => n.type))];
  const typeRows = await db
    .select({ name: nodeTypes.name, schema: nodeTypes.schema })
    .from(nodeTypes)
    .where(inArray(nodeTypes.name, linkedTypes));
  const typeSchemas = Object.fromEntries(typeRows.map(t => [t.name, t.schema as Record<string, unknown>]));

  const connections = allLinks.map(link => {
    const ln = linkedNodes.find(n => n.id === link.id);
    if (!ln) return null;
    const schema = typeSchemas[ln.type] ?? {};
    const primary = getPrimaryField(schema);
    const meta = ln.metadata as Record<string, unknown>;
    const primaryVal = primary ? String(meta[primary] ?? "") : JSON.stringify(meta);
    const summary = primaryVal.length > 100 ? primaryVal.slice(0, 100) + "..." : primaryVal;
    return {
      id: ln.id,
      type: ln.type,
      label: link.label,
      summary,
      score: link.score,
    };
  }).filter((c): c is NonNullable<typeof c> => c !== null);

  return { node_id: nodeId, connections };
}

export async function consolidateNode(
  nodeId: string,
  db: Database,
  env: Env
): Promise<{
  id: string;
  type: string;
  metadata_before: Record<string, unknown>;
  metadata_after: Record<string, unknown>;
  fields_added: string[];
  fields_updated: string[];
  linked_nodes_read: number;
}> {
  const [target] = await db
    .select({ id: nodes.id, type: nodes.type, metadata: nodes.metadata })
    .from(nodes)
    .where(eq(nodes.id, nodeId));
  if (!target) throw new Error("Node not found");

  const targetMeta = target.metadata as Record<string, unknown>;

  const linkedA = await db
    .select({ id: nodeLinks.nodeBId })
    .from(nodeLinks)
    .where(eq(nodeLinks.nodeAId, nodeId));
  const linkedB = await db
    .select({ id: nodeLinks.nodeAId })
    .from(nodeLinks)
    .where(eq(nodeLinks.nodeBId, nodeId));
  const linkedIds = [...new Set([...linkedA, ...linkedB].map(l => l.id))];

  if (linkedIds.length === 0) {
    return {
      id: nodeId,
      type: target.type,
      metadata_before: targetMeta,
      metadata_after: targetMeta,
      fields_added: [],
      fields_updated: [],
      linked_nodes_read: 0,
    };
  }

  const linkedNodes = await db
    .select({ id: nodes.id, type: nodes.type, metadata: nodes.metadata })
    .from(nodes)
    .where(inArray(nodes.id, linkedIds));

  const linkedTypes = [...new Set(linkedNodes.map(n => n.type))];
  const typeRows = await db
    .select({ name: nodeTypes.name, schema: nodeTypes.schema })
    .from(nodeTypes)
    .where(inArray(nodeTypes.name, [...linkedTypes, target.type]));
  const typeSchemas = Object.fromEntries(typeRows.map(t => [t.name, t.schema as Record<string, unknown>]));

  const targetSchema = typeSchemas[target.type] ?? {};
  const primaryField = getPrimaryField(targetSchema);

  const linkedSummaries = linkedNodes
    .map((n, i) => {
      const schema = typeSchemas[n.type] ?? {};
      return `[${i + 1}] ${buildEmbedText(n.type, n.metadata as Record<string, unknown>, schema)}`;
    })
    .join("\n");

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const response = await env.AI.run("@cf/qwen/qwq-32b" as any, {
    messages: [
      {
        role: "system",
        content: `You extract factual attributes about a node in a personal knowledge graph.
Given a target node and its linked nodes, extract key-value pairs that describe the target.

Rules:
- Only include facts explicitly stated in the linked nodes
- Do not infer or speculate
${primaryField ? `- Do not modify the primary field "${primaryField}"` : ""}
- Use simple types: strings, numbers, booleans
- Use snake_case keys
- Return JSON only: {"attributes": {"key": "value", ...}}
- If nothing new to extract, return {"attributes": {}}
- Write values in the same language as the source`,
      },
      {
        role: "user",
        content: `TARGET (${target.type}): ${JSON.stringify(targetMeta)}\n\nLINKED NODES:\n${linkedSummaries}`,
      },
    ],
    max_tokens: 4096,
  });

  const raw = extractAiText(response);
  const cleaned = cleanJsonResponse(raw);
  let extracted: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(cleaned) as { attributes?: Record<string, unknown> };
    extracted = parsed.attributes ?? {};
  } catch {
    return {
      id: nodeId,
      type: target.type,
      metadata_before: targetMeta,
      metadata_after: targetMeta,
      fields_added: [],
      fields_updated: [],
      linked_nodes_read: linkedNodes.length,
    };
  }

  if (primaryField) delete extracted[primaryField];

  const fieldsAdded: string[] = [];
  const fieldsUpdated: string[] = [];
  const newMeta = { ...targetMeta };

  for (const [key, value] of Object.entries(extracted)) {
    if (value === null || value === undefined) continue;
    if (key in targetMeta) {
      if (JSON.stringify(targetMeta[key]) !== JSON.stringify(value)) {
        fieldsUpdated.push(key);
        newMeta[key] = value;
      }
    } else {
      fieldsAdded.push(key);
      newMeta[key] = value;
    }
  }

  if (fieldsAdded.length > 0 || fieldsUpdated.length > 0) {
    const embedText = buildEmbedText(target.type, newMeta, targetSchema);
    const vector = await embed(embedText, env);
    await db.update(nodes).set({ metadata: newMeta, embedding: vector }).where(eq(nodes.id, nodeId));
  }

  // Decay all links that were read during consolidation
  const decayFactor = (await getSetting<number>("decay_factor", db, env)) ?? 0.7;
  if (linkedIds.length > 0) {
    await db.update(nodeLinks)
      .set({ score: sql`${nodeLinks.score} * ${decayFactor}` })
      .where(or(
        and(eq(nodeLinks.nodeAId, nodeId), inArray(nodeLinks.nodeBId, linkedIds)),
        and(eq(nodeLinks.nodeBId, nodeId), inArray(nodeLinks.nodeAId, linkedIds)),
      ));
  }

  return {
    id: nodeId,
    type: target.type,
    metadata_before: targetMeta,
    metadata_after: newMeta,
    fields_added: fieldsAdded,
    fields_updated: fieldsUpdated,
    linked_nodes_read: linkedNodes.length,
  };
}

export async function batchUpdate(
  nodeIds: string[],
  addTagNames: string[],
  removeTagNames: string[],
  db: Database,
  env: Env
): Promise<{
  ok: true;
  updated: number;
  skipped: string[];
  tags_added: string[];
  tags_removed: string[];
}> {
  // Validate which nodes exist
  const existing = await db
    .select({ id: nodes.id })
    .from(nodes)
    .where(inArray(nodes.id, nodeIds));
  const validIds = existing.map((r) => r.id);
  const skipped = nodeIds.filter((id) => !validIds.includes(id));

  if (validIds.length === 0) {
    return { ok: true, updated: 0, skipped, tags_added: [], tags_removed: [] };
  }

  // Add tags
  const resolvedAddTags: string[] = [];
  for (const tag of addTagNames) {
    const resolved = await resolveTag(tag, db, env);
    resolvedAddTags.push(resolved.name);
    for (const nodeId of validIds) {
      await db
        .insert(nodeTags)
        .values({ nodeId, tagName: resolved.name })
        .onConflictDoNothing();
    }
  }

  // Remove tags
  for (const tag of removeTagNames) {
    await db
      .delete(nodeTags)
      .where(and(inArray(nodeTags.nodeId, validIds), eq(nodeTags.tagName, tag)));
  }

  return {
    ok: true,
    updated: validIds.length,
    skipped,
    tags_added: resolvedAddTags,
    tags_removed: removeTagNames,
  };
}
