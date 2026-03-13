import { eq, sql, and, or, count, inArray } from "drizzle-orm";
import { CORE_TYPES } from "./core-types.js";
import { cosineDistance } from "drizzle-orm";
import type { Env } from "./env.js";
import { embed, cleanJsonResponse, callLLM } from "./ai.js";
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
  near_match?: { id: string; metadata: Record<string, unknown> };
}> {
  const t0 = Date.now();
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

  // Resolve all tags in parallel
  const resolvedResults = await Promise.all(tagNames.map(tag => resolveTag(tag, db, env)));
  const resolvedTags = resolvedResults.map(r => r.name);

  // Insert tag associations in parallel
  await Promise.all(resolvedTags.map(tagName =>
    db.insert(nodeTags).values({ nodeId: result.id, tagName }).onConflictDoNothing()
  ));

  // Auto-tag: project nodes get their name as a tag with kind="project"
  if (type === "project" && result.created) {
    const projectName = metadata.name as string | undefined;
    if (projectName) {
      const resolved = await resolveTag(projectName, db, env);
      await Promise.all([
        db.update(tags).set({ kind: "project" }).where(eq(tags.name, resolved.name)),
        db.insert(nodeTags).values({ nodeId: result.id, tagName: resolved.name }).onConflictDoNothing(),
      ]);
      if (!resolvedTags.includes(resolved.name)) {
        resolvedTags.push(resolved.name);
      }
    }
  }

  console.log(JSON.stringify({ event: "perf", op: "create_node", created: result.created, tags: resolvedTags.length, ms: Date.now() - t0 }));
  return {
    id: result.id,
    type: result.type,
    metadata: result.metadata,
    created: result.created,
    tags: resolvedTags,
    links: [],
    ...(result.near_match ? { near_match: result.near_match } : {}),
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
  importance: number | null;
  links: { id: string; type: string; label: string | null; summary: string; score: number }[];
};

async function hydrateResults(
  rows: { id: string; type: string; metadata: unknown; createdAt: Date; score: number; accessCount: number; lastAccessed: Date | null; importance: number | null }[],
  tagFilter: string[] | null,
  includeLinks: boolean,
  db: Database,
): Promise<SearchResult[]> {
  if (rows.length === 0) return [];

  const rowIds = rows.map(r => r.id);

  // Batch-load all tags in 1 query instead of N
  const allTagRows = await db
    .select({ nodeId: nodeTags.nodeId, tagName: nodeTags.tagName })
    .from(nodeTags)
    .where(inArray(nodeTags.nodeId, rowIds));

  const tagsByNode = new Map<string, string[]>();
  for (const t of allTagRows) {
    const arr = tagsByNode.get(t.nodeId) ?? [];
    arr.push(t.tagName);
    tagsByNode.set(t.nodeId, arr);
  }

  // Batch-load all links in 2 queries if needed
  let linksByNode = new Map<string, { id: string; type: string; label: string | null; summary: string; score: number }[]>();
  if (includeLinks) {
    const [linkedA, linkedB] = await Promise.all([
      db.select({ nodeId: nodeLinks.nodeAId, id: nodeLinks.nodeBId, label: nodeLinks.label, score: nodeLinks.score })
        .from(nodeLinks).where(inArray(nodeLinks.nodeAId, rowIds)),
      db.select({ nodeId: nodeLinks.nodeBId, id: nodeLinks.nodeAId, label: nodeLinks.label, score: nodeLinks.score })
        .from(nodeLinks).where(inArray(nodeLinks.nodeBId, rowIds)),
    ]);

    // Group by source node and collect all linked IDs
    const linkMap = new Map<string, { id: string; label: string | null; score: number }[]>();
    for (const l of [...linkedA, ...linkedB]) {
      const arr = linkMap.get(l.nodeId) ?? [];
      arr.push({ id: l.id, label: l.label, score: l.score ?? 0 });
      linkMap.set(l.nodeId, arr);
    }

    // Collect all unique linked node IDs for batch fetch
    const allLinkedIds = new Set<string>();
    for (const links of linkMap.values()) {
      for (const l of links) allLinkedIds.add(l.id);
    }

    if (allLinkedIds.size > 0) {
      const [linkedNodes, typeRows] = await Promise.all([
        db.select({ id: nodes.id, type: nodes.type, metadata: nodes.metadata })
          .from(nodes).where(inArray(nodes.id, [...allLinkedIds])),
        db.select({ name: nodeTypes.name, schema: nodeTypes.schema })
          .from(nodeTypes),
      ]);

      const nodeMap = new Map(linkedNodes.map(n => [n.id, n]));
      const typeSchemas = Object.fromEntries(typeRows.map(t => [t.name, t.schema as Record<string, unknown>]));

      for (const [sourceId, rawLinks] of linkMap) {
        rawLinks.sort((a, b) => b.score - a.score);
        const capped = rawLinks.length > 10 ? rawLinks.filter(l => l.score >= 0.4).slice(0, 10) : rawLinks;

        const hydrated: typeof linksByNode extends Map<string, infer V> ? V : never = [];
        for (const l of capped) {
          const ln = nodeMap.get(l.id);
          if (!ln) continue;
          const schema = typeSchemas[ln.type] ?? {};
          const primary = getPrimaryField(schema);
          const meta = ln.metadata as Record<string, unknown>;
          const primaryVal = primary ? String(meta[primary] ?? "") : JSON.stringify(meta);
          const summary = primaryVal.length > 100 ? primaryVal.slice(0, 100) + "..." : primaryVal;
          hydrated.push({ id: ln.id, type: ln.type, label: l.label, summary, score: l.score });
        }
        linksByNode.set(sourceId, hydrated);
      }
    }
  }

  const results: SearchResult[] = [];
  for (const r of rows) {
    const nodeTagNames = tagsByNode.get(r.id) ?? [];
    if (tagFilter && tagFilter.length > 0) {
      if (!tagFilter.some(t => nodeTagNames.includes(t))) continue;
    }
    results.push({
      id: r.id,
      type: r.type,
      metadata: r.metadata as Record<string, unknown>,
      tags: nodeTagNames,
      created_at: r.createdAt.toISOString(),
      score: r.score,
      access_count: r.accessCount,
      last_accessed: r.lastAccessed?.toISOString() ?? null,
      importance: r.importance ?? null,
      links: linksByNode.get(r.id) ?? [],
    });
  }

  // Bump access count — truly fire-and-forget (don't await)
  if (results.length > 0) {
    db.update(nodes)
      .set({ accessCount: sql`${nodes.accessCount} + 1`, lastAccessed: sql`NOW()` })
      .where(inArray(nodes.id, results.map(r => r.id)))
      .then(() => {}, () => {});
  }

  return results;
}

export async function searchNodes(
  query: string | null,
  type: string | null,
  tagFilter: string[] | null,
  limit: number,
  includeLinks: boolean,
  sort: "relevance" | "newest" | "oldest",
  since: string | null,
  minImportance: number | null,
  db: Database,
  env: Env,
  offset: number = 0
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

  const conditions: ReturnType<typeof eq>[] = [];
  if (type) conditions.push(eq(nodes.type, type));
  if (sinceDate) conditions.push(sql`${nodes.createdAt} >= ${sinceDate.toISOString()}::timestamptz` as any);
  if (minImportance !== null) {
    conditions.push(sql`${nodes.importance} >= ${minImportance}` as any);
  }

  const hasTagFilter = tagFilter && tagFilter.length > 0;

  const selectFields = {
    id: nodes.id,
    type: nodes.type,
    metadata: nodes.metadata,
    createdAt: nodes.createdAt,
    accessCount: nodes.accessCount,
    lastAccessed: nodes.lastAccessed,
    importance: nodes.importance,
  };

  const t0 = Date.now();

  // Path A: Chronological browse (sort != "relevance" AND query is null)
  if (sort !== "relevance" && !query) {
    let q;
    if (hasTagFilter) {
      q = db.select(selectFields)
        .from(nodes)
        .innerJoin(nodeTags, eq(nodes.id, nodeTags.nodeId))
        .where(and(inArray(nodeTags.tagName, tagFilter!), ...conditions))
        .groupBy(nodes.id, nodes.type, nodes.metadata, nodes.createdAt, nodes.embedding, nodes.accessCount, nodes.lastAccessed, nodes.importance);
    } else {
      q = db.select(selectFields)
        .from(nodes)
        .where(conditions.length > 0 ? and(...conditions) : undefined);
    }
    const rows = await q
      .orderBy(sort === "newest" ? sql`${nodes.createdAt} DESC` : sql`${nodes.createdAt} ASC`)
      .offset(offset)
      .limit(limit);

    const hydrated = rows.map(r => ({ ...r, score: 0 }));
    const results = await hydrateResults(hydrated, null, includeLinks, db);
    console.log(JSON.stringify({ event: "perf", op: "search_nodes", path: "chrono", rows: rows.length, ms: Date.now() - t0 }));
    return { results };
  }

  // Path B: Semantic + time sort (sort != "relevance" AND query is provided)
  if (sort !== "relevance" && query) {
    const vector = await embed(query, env);
    const similarity = sql<number>`1 - (${cosineDistance(nodes.embedding, vector)})`;
    const cosineCondition = sql`1 - (${cosineDistance(nodes.embedding, vector)}) > 0.3`;

    let q;
    if (hasTagFilter) {
      q = db.select({ ...selectFields, cosineScore: similarity })
        .from(nodes)
        .innerJoin(nodeTags, eq(nodes.id, nodeTags.nodeId))
        .where(and(inArray(nodeTags.tagName, tagFilter!), cosineCondition, ...conditions))
        .groupBy(nodes.id, nodes.type, nodes.metadata, nodes.createdAt, nodes.embedding, nodes.accessCount, nodes.lastAccessed, nodes.importance);
    } else {
      q = db.select({ ...selectFields, cosineScore: similarity })
        .from(nodes)
        .where(and(...conditions, cosineCondition));
    }
    const rows = await q
      .orderBy(sort === "newest" ? sql`${nodes.createdAt} DESC` : sql`${nodes.createdAt} ASC`)
      .offset(offset)
      .limit(limit);

    const hydrated = rows.map(r => ({ ...r, score: r.cosineScore }));
    const results = await hydrateResults(hydrated, null, includeLinks, db);
    console.log(JSON.stringify({ event: "perf", op: "search_nodes", path: "semantic+time", rows: rows.length, ms: Date.now() - t0 }));
    return { results };
  }

  // Path C: Relevance sort (sort == "relevance") — existing behavior
  const vector = await embed(query!, env);
  const similarity = sql<number>`1 - (${cosineDistance(nodes.embedding, vector)})`;

  let q;
  if (hasTagFilter) {
    q = db.select({ ...selectFields, cosineScore: similarity })
      .from(nodes)
      .innerJoin(nodeTags, eq(nodes.id, nodeTags.nodeId))
      .where(and(inArray(nodeTags.tagName, tagFilter!), ...conditions))
      .groupBy(nodes.id, nodes.type, nodes.metadata, nodes.createdAt, nodes.embedding, nodes.accessCount, nodes.lastAccessed, nodes.importance);
  } else {
    q = db.select({ ...selectFields, cosineScore: similarity })
      .from(nodes)
      .where(conditions.length > 0 ? and(...conditions) : undefined);
  }
  const rows = await q
    .orderBy(cosineDistance(nodes.embedding, vector))
    .limit((limit + offset) * 2);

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
    const imp = r.importance ?? 0.5; // neutral default for unscored
    return { ...r, score: 0.8 * r.cosineScore + 0.1 * strength + 0.1 * imp };
  });

  scored.sort((a, b) => b.score - a.score);
  const topRows = scored.slice(offset, offset + limit);

  const results = await hydrateResults(topRows, null, includeLinks, db);
  console.log(JSON.stringify({ event: "perf", op: "search_nodes", path: "relevance", rows: rows.length, ms: Date.now() - t0 }));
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
    const [, resolvedResults] = await Promise.all([
      db.delete(nodeTags).where(eq(nodeTags.nodeId, nodeId)),
      Promise.all(tagNames.map(tag => resolveTag(tag, db, env))),
    ]);
    resolvedTags = resolvedResults.map(r => r.name);
    await Promise.all(resolvedTags.map(tagName =>
      db.insert(nodeTags).values({ nodeId, tagName }).onConflictDoNothing()
    ));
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

  // Delete links + tags in parallel, then the node
  await Promise.all([
    db.delete(nodeLinks).where(or(eq(nodeLinks.nodeAId, nodeId), eq(nodeLinks.nodeBId, nodeId))),
    db.delete(nodeTags).where(eq(nodeTags.nodeId, nodeId)),
  ]);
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
  status_breakdown: Record<string, Record<string, number>>;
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

  // Build all breakdown queries in parallel
  const breakdownPromises: { typeName: string; field: string; fieldDef: any; promise: Promise<{ val: string; count: number }[]> }[] = [];

  for (const [typeName, def] of Object.entries(CORE_TYPES)) {
    if (!nodesByType[typeName]) continue;
    for (const [field, fieldDef] of Object.entries(def.schema)) {
      if (fieldDef.primary) continue;
      if (fieldDef.type === "boolean" || (fieldDef.type === "enum" && fieldDef.values)) {
        const defaultVal = fieldDef.type === "boolean" ? String(fieldDef.default ?? "false") : String(fieldDef.default ?? "unknown");
        breakdownPromises.push({
          typeName, field, fieldDef,
          promise: db
            .select({
              val: sql<string>`COALESCE(${nodes.metadata}->>'${sql.raw(field)}', '${sql.raw(defaultVal)}')`,
              count: count(),
            })
            .from(nodes)
            .where(eq(nodes.type, typeName))
            .groupBy(sql`COALESCE(${nodes.metadata}->>'${sql.raw(field)}', '${sql.raw(defaultVal)}')`),
        });
      }
    }
  }

  // Fire all breakdown queries + insight count + link/tag counts in parallel
  const insightPromise = nodesByType["thought"]
    ? db.select({ count: count() }).from(nodes)
        .innerJoin(nodeTags, eq(nodes.id, nodeTags.nodeId))
        .where(and(eq(nodes.type, "thought"), eq(nodeTags.tagName, "insight")))
    : Promise.resolve([{ count: 0 }]);

  const [breakdownResults, [insightRow], [linkCount], [tagCount]] = await Promise.all([
    Promise.all(breakdownPromises.map(p => p.promise)),
    insightPromise,
    db.select({ count: count() }).from(nodeLinks),
    db.select({ count: count() }).from(tags),
  ]);

  const statusBreakdown: Record<string, Record<string, number>> = {};
  for (let i = 0; i < breakdownPromises.length; i++) {
    const { typeName, field, fieldDef } = breakdownPromises[i]!;
    const rows = breakdownResults[i]!;
    if (!statusBreakdown[typeName]) statusBreakdown[typeName] = {};
    if (fieldDef.type === "boolean") {
      for (const r of rows) {
        const label = r.val === "true" ? field : `not_${field}`;
        statusBreakdown[typeName][label] = (statusBreakdown[typeName][label] ?? 0) + r.count;
      }
    } else {
      for (const r of rows) statusBreakdown[typeName][r.val] = r.count;
    }
  }

  if (nodesByType["thought"]) {
    const insightCount = insightRow?.count ?? 0;
    if (!statusBreakdown["thought"]) statusBreakdown["thought"] = {};
    statusBreakdown["thought"].insight = insightCount;
    statusBreakdown["thought"].regular = (nodesByType["thought"] ?? 0) - insightCount;
  }

  return {
    total_nodes: totalNodes,
    nodes_by_type: nodesByType,
    status_breakdown: statusBreakdown,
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
  const [[nodeA], [nodeB]] = await Promise.all([
    db.select({ id: nodes.id, embedding: nodes.embedding }).from(nodes).where(eq(nodes.id, nodeAId)),
    db.select({ id: nodes.id, embedding: nodes.embedding }).from(nodes).where(eq(nodes.id, nodeBId)),
  ]);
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

  // Batch-load tags for all results in 1 query
  const rowIds = rows.map(r => r.id);
  const allTagRows = rowIds.length > 0
    ? await db.select({ nodeId: nodeTags.nodeId, tagName: nodeTags.tagName })
        .from(nodeTags).where(inArray(nodeTags.nodeId, rowIds))
    : [];
  const tagsByNode = new Map<string, string[]>();
  for (const t of allTagRows) {
    const arr = tagsByNode.get(t.nodeId) ?? [];
    arr.push(t.tagName);
    tagsByNode.set(t.nodeId, arr);
  }

  const results = rows.map(r => ({
    id: r.id,
    type: r.type,
    metadata: r.metadata as Record<string, unknown>,
    tags: tagsByNode.get(r.id) ?? [],
    created_at: r.createdAt.toISOString(),
    access_count: r.accessCount,
    last_accessed: r.lastAccessed?.toISOString() ?? null,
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
  const [target] = await db
    .select({ id: nodes.id, embedding: nodes.embedding })
    .from(nodes)
    .where(eq(nodes.id, nodeId));
  if (!target) throw new Error("Node not found");

  // Manual links from link_manager (parallel)
  const [linkedA, linkedB] = await Promise.all([
    db.select({ id: nodeLinks.nodeBId, label: nodeLinks.label, score: nodeLinks.score })
      .from(nodeLinks).where(eq(nodeLinks.nodeAId, nodeId)),
    db.select({ id: nodeLinks.nodeAId, label: nodeLinks.label, score: nodeLinks.score })
      .from(nodeLinks).where(eq(nodeLinks.nodeBId, nodeId)),
  ]);
  const manualLinks = [...linkedA, ...linkedB];

  // Live vector search for semantic connections (skip if no embedding)
  let vectorResults: { id: string; score: number }[] = [];
  if (target.embedding) {
    const similarity = sql<number>`1 - (${cosineDistance(nodes.embedding, target.embedding)})`;
    vectorResults = await db
      .select({ id: nodes.id, score: similarity })
      .from(nodes)
      .where(sql`${nodes.id} != ${nodeId}`)
      .orderBy(cosineDistance(nodes.embedding, target.embedding))
      .limit(limit + manualLinks.length);
  }

  // Merge: manual links take precedence, then vector results fill up to limit
  const seen = new Set<string>();
  const merged: { id: string; label: string | null; score: number }[] = [];

  for (const ml of manualLinks) {
    if (seen.has(ml.id)) continue;
    seen.add(ml.id);
    merged.push(ml);
  }
  for (const vr of vectorResults) {
    if (seen.has(vr.id)) continue;
    seen.add(vr.id);
    merged.push({ id: vr.id, label: null, score: vr.score });
  }

  // Apply score filters
  let filtered = merged;
  if (minScore !== null) filtered = filtered.filter(l => l.score >= minScore);
  if (maxScore !== null) filtered = filtered.filter(l => l.score <= maxScore);

  if (sort === "strongest") {
    filtered.sort((a, b) => b.score - a.score);
  } else {
    filtered.sort((a, b) => a.score - b.score);
  }
  filtered = filtered.slice(0, limit);

  if (filtered.length === 0) {
    return { node_id: nodeId, connections: [] };
  }

  // Hydrate with node details
  const connectedNodes = await db
    .select({ id: nodes.id, type: nodes.type, metadata: nodes.metadata })
    .from(nodes)
    .where(inArray(nodes.id, filtered.map(l => l.id)));

  const connectedTypes = [...new Set(connectedNodes.map(n => n.type))];
  const typeRows = await db
    .select({ name: nodeTypes.name, schema: nodeTypes.schema })
    .from(nodeTypes)
    .where(inArray(nodeTypes.name, connectedTypes));
  const typeSchemas = Object.fromEntries(typeRows.map(t => [t.name, t.schema as Record<string, unknown>]));

  const connections = filtered.map(link => {
    const ln = connectedNodes.find(n => n.id === link.id);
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
    .select({ id: nodes.id, type: nodes.type, metadata: nodes.metadata, embedding: nodes.embedding })
    .from(nodes)
    .where(eq(nodes.id, nodeId));
  if (!target) throw new Error("Node not found");

  const targetMeta = target.metadata as Record<string, unknown>;

  // Find related nodes via live vector search
  if (!target.embedding) {
    return {
      id: nodeId, type: target.type, metadata_before: targetMeta, metadata_after: targetMeta,
      fields_added: [], fields_updated: [], linked_nodes_read: 0,
    };
  }
  const related = await db
    .select({ id: nodes.id, type: nodes.type, metadata: nodes.metadata })
    .from(nodes)
    .where(sql`${nodes.id} != ${nodeId} AND 1 - (${cosineDistance(nodes.embedding, target.embedding)}) > 0.5`)
    .orderBy(cosineDistance(nodes.embedding, target.embedding))
    .limit(10);

  if (related.length === 0) {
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

  const linkedNodes = related;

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

  const raw = await callLLM(
    [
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
    4096,
    env,
    db
  );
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
    await db.update(nodes).set({ metadata: newMeta, embedding: vector, consolidatedAt: new Date() }).where(eq(nodes.id, nodeId));
  } else {
    await db.update(nodes).set({ consolidatedAt: new Date() }).where(eq(nodes.id, nodeId));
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

export async function getNodeById(
  id: string,
  db: Database
): Promise<{
  id: string;
  type: string;
  metadata: Record<string, unknown>;
  tags: string[];
  created_at: string;
  access_count: number;
  last_accessed: string | null;
  importance: number | null;
  links: { node_id: string; label: string | null; metadata: Record<string, unknown> }[];
} | null> {
  const rows = await db
    .select()
    .from(nodes)
    .where(eq(nodes.id, id))
    .limit(1);

  if (rows.length === 0) return null;
  const row = rows[0]!;

  const [tagRows, linkRows] = await Promise.all([
    db.select({ tagName: nodeTags.tagName }).from(nodeTags).where(eq(nodeTags.nodeId, id)),
    db.select().from(nodeLinks).where(or(eq(nodeLinks.nodeAId, id), eq(nodeLinks.nodeBId, id))),
  ]);

  // Fire-and-forget access bump
  db.update(nodes)
    .set({ accessCount: sql`${nodes.accessCount} + 1`, lastAccessed: new Date() })
    .where(eq(nodes.id, id))
    .then(() => {}, () => {});

  return {
    id: row.id,
    type: row.type,
    metadata: row.metadata as Record<string, unknown>,
    tags: tagRows.map(t => t.tagName),
    created_at: row.createdAt.toISOString(),
    access_count: row.accessCount,
    last_accessed: row.lastAccessed?.toISOString() || null,
    importance: row.importance,
    links: linkRows.map(l => ({
      node_id: l.nodeAId === id ? l.nodeBId : l.nodeAId,
      label: l.label,
      metadata: l.metadata as Record<string, unknown>,
    })),
  };
}

export async function getGraphData(
  nodeId: string,
  depth: number,
  limit: number,
  db: Database
): Promise<{
  nodes: { id: string; type: string; label: string; importance: number | null }[];
  edges: { source: string; target: string; score: number }[];
}> {
  const maxDepth = Math.min(depth, 3);
  const maxNodes = Math.min(limit, 100);

  const seen = new Set<string>();
  const graphNodes: Map<string, { id: string; type: string; label: string; importance: number | null }> = new Map();
  const graphEdges: { source: string; target: string; score: number }[] = [];
  const queue: { id: string; level: number }[] = [{ id: nodeId, level: 0 }];

  const rootRows = await db.select().from(nodes).where(eq(nodes.id, nodeId)).limit(1);
  if (rootRows.length === 0) return { nodes: [], edges: [] };
  const root = rootRows[0]!;
  const rootMeta = root.metadata as Record<string, unknown>;
  graphNodes.set(nodeId, {
    id: nodeId,
    type: root.type,
    label: (rootMeta.name || rootMeta.content || rootMeta.title || root.type) as string,
    importance: root.importance,
  });
  seen.add(nodeId);

  while (queue.length > 0 && graphNodes.size < maxNodes) {
    const current = queue.shift()!;
    if (current.level >= maxDepth) continue;

    const connections = await exploreConnections(current.id, "strongest", null, null, 15, db);
    for (const conn of connections.connections) {
      if (graphNodes.size >= maxNodes) break;

      graphEdges.push({ source: current.id, target: conn.id, score: conn.score });

      if (!seen.has(conn.id)) {
        seen.add(conn.id);
        graphNodes.set(conn.id, {
          id: conn.id,
          type: conn.type,
          label: conn.summary,
          importance: null,
        });
        queue.push({ id: conn.id, level: current.level + 1 });
      }
    }
  }

  return {
    nodes: Array.from(graphNodes.values()),
    edges: graphEdges,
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

  // Resolve + remove tags in parallel
  const [resolvedResults] = await Promise.all([
    Promise.all(addTagNames.map(tag => resolveTag(tag, db, env))),
    Promise.all(removeTagNames.map(tag =>
      db.delete(nodeTags).where(and(inArray(nodeTags.nodeId, validIds), eq(nodeTags.tagName, tag)))
    )),
  ]);
  const resolvedAddTags = resolvedResults.map(r => r.name);

  // Insert all tag associations in parallel
  await Promise.all(resolvedAddTags.flatMap(tagName =>
    validIds.map(nodeId =>
      db.insert(nodeTags).values({ nodeId, tagName }).onConflictDoNothing()
    )
  ));

  return {
    ok: true,
    updated: validIds.length,
    skipped,
    tags_added: resolvedAddTags,
    tags_removed: removeTagNames,
  };
}
