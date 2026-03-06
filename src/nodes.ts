import { eq, sql, and, or, count, inArray } from "drizzle-orm";
import { cosineDistance } from "drizzle-orm";
import type { Env } from "./env.js";
import { AUTO_LINK_MIN, AUTO_LINK_MAX } from "./env.js";
import { embed, synthesizeConnections } from "./ai.js";
import { resolveNode, resolveTag } from "./dedup.js";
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
  links: { id: string; synthesis: string | null }[];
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

  const autoLinks: { id: string; synthesis: string | null }[] = [];
  if (result.created) {
    const embedText = buildEmbedText(type, metadata, schema);
    const vector = await embed(embedText, env);

    const similarity = sql<number>`1 - (${cosineDistance(nodes.embedding, vector)})`;
    const related = await db
      .select({
        id: nodes.id,
        type: nodes.type,
        metadata: nodes.metadata,
        score: similarity,
      })
      .from(nodes)
      .where(sql`${nodes.id} != ${result.id}`)
      .orderBy(cosineDistance(nodes.embedding, vector))
      .limit(10);

    const toLink = related.filter(r => r.score >= AUTO_LINK_MIN && r.score < AUTO_LINK_MAX);

    if (toLink.length > 0) {
      // For synthesis, derive labels from primary fields of related nodes
      const relatedWithLabels = toLink.map(r => {
        const rMeta = r.metadata as Record<string, unknown>;
        const rLabel = primaryField ? String(rMeta[primaryField] ?? "") : JSON.stringify(rMeta);
        return { id: r.id, name: rLabel };
      });

      const syntheses = await synthesizeConnections(
        nodeLabel,
        relatedWithLabels,
        env
      );

      for (const r of toLink) {
        const synthesis = syntheses.get(r.id) ?? null;
        await db.insert(nodeLinks).values({
          nodeAId: result.id,
          nodeBId: r.id,
          label: null,
          metadata: synthesis ? { synthesis } : {},
          createdAt: new Date(),
        }).onConflictDoNothing();

        autoLinks.push({ id: r.id, synthesis });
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

export async function searchNodes(
  query: string,
  type: string | null,
  tagFilter: string[] | null,
  limit: number,
  db: Database,
  env: Env
): Promise<{
  results: {
    id: string;
    type: string;
    metadata: Record<string, unknown>;
    tags: string[];
    created_at: string;
    score: number;
    access_count: number;
    last_accessed: string | null;
    links: { id: string; type: string; label: string | null }[];
  }[];
}> {
  const vector = await embed(query, env);

  const similarity = sql<number>`1 - (${cosineDistance(nodes.embedding, vector)})`;

  const conditions = [];
  if (type) conditions.push(eq(nodes.type, type));

  // Query with cosine similarity, compute strength boost in JS after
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

  // Re-sort by blended score and take the requested limit
  scored.sort((a, b) => b.score - a.score);
  const topRows = scored.slice(0, limit);

  const results = await Promise.all(topRows.map(async (r) => {
    const tagRows = await db
      .select({ tagName: nodeTags.tagName })
      .from(nodeTags)
      .where(eq(nodeTags.nodeId, r.id));
    const nodeTagNames = tagRows.map(t => t.tagName);

    if (tagFilter && tagFilter.length > 0) {
      if (!tagFilter.some(t => nodeTagNames.includes(t))) return null;
    }

    const linkedA = await db
      .select({ id: nodeLinks.nodeBId, label: nodeLinks.label })
      .from(nodeLinks)
      .where(eq(nodeLinks.nodeAId, r.id));

    const linkedB = await db
      .select({ id: nodeLinks.nodeAId, label: nodeLinks.label })
      .from(nodeLinks)
      .where(eq(nodeLinks.nodeBId, r.id));

    const linkedIds = [...linkedA, ...linkedB];
    const links: { id: string; type: string; label: string | null }[] = [];

    if (linkedIds.length > 0) {
      const linkedNodes = await db
        .select({ id: nodes.id, type: nodes.type })
        .from(nodes)
        .where(inArray(nodes.id, linkedIds.map(l => l.id)));

      for (const ln of linkedNodes) {
        const linkInfo = linkedIds.find(l => l.id === ln.id);
        links.push({
          id: ln.id,
          type: ln.type,
          label: linkInfo?.label ?? null,
        });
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

  const filteredResults = results.filter((r): r is NonNullable<typeof r> => r !== null);

  // Bump access count for returned nodes (fire-and-forget)
  const returnedIds = filteredResults.map(r => r.id);
  if (returnedIds.length > 0) {
    await db.update(nodes)
      .set({
        accessCount: sql`${nodes.accessCount} + 1`,
        lastAccessed: sql`NOW()`,
      })
      .where(inArray(nodes.id, returnedIds));
  }

  return { results: filteredResults };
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
  db: Database
): Promise<{ ok: true; action: string; node_a: string; node_b: string }> {
  const [nodeA] = await db.select({ id: nodes.id }).from(nodes).where(eq(nodes.id, nodeAId));
  const [nodeB] = await db.select({ id: nodes.id }).from(nodes).where(eq(nodes.id, nodeBId));
  if (!nodeA) throw new Error(`Node ${nodeAId} not found`);
  if (!nodeB) throw new Error(`Node ${nodeBId} not found`);

  if (action === "link") {
    await db.insert(nodeLinks).values({
      nodeAId,
      nodeBId,
      label,
      metadata,
      createdAt: new Date(),
    }).onConflictDoNothing();
  } else {
    await db.delete(nodeLinks).where(and(
      eq(nodeLinks.nodeAId, nodeAId),
      eq(nodeLinks.nodeBId, nodeBId),
    ));
    await db.delete(nodeLinks).where(and(
      eq(nodeLinks.nodeAId, nodeBId),
      eq(nodeLinks.nodeBId, nodeAId),
    ));
  }

  return { ok: true, action, node_a: nodeAId, node_b: nodeBId };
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
