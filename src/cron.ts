import { and, isNull, sql, inArray } from "drizzle-orm";
import { cosineDistance } from "drizzle-orm";
import type { Env } from "./env.js";
import type { Database } from "./database.js";
import { nodes } from "./schema.js";
import { getSetting } from "./settings.js";
import { consolidateNode } from "./nodes.js";

/**
 * Hourly consolidation cron.
 *
 * Works backwards from recent content — cost is proportional to new nodes,
 * not total entities. At 5000 entities with 4 new nodes/hour, that's still
 * just 4 vector searches + a few LLM calls.
 */
export async function runConsolidationCron(db: Database, env: Env) {
  const t0 = Date.now();

  const consolidateTypes = (await getSetting<string[]>("auto_consolidate_types", db, env)) ?? [];
  if (consolidateTypes.length === 0) {
    console.log(JSON.stringify({ event: "cron", op: "consolidation", skipped: true, reason: "no_consolidate_types" }));
    return;
  }

  // Phase 1: Find nodes created in the last ~65 minutes (slight overlap to avoid gaps)
  const since = new Date(Date.now() - 65 * 60 * 1000);
  const recentNodes = await db
    .select({ id: nodes.id, embedding: nodes.embedding })
    .from(nodes)
    .where(sql`${nodes.createdAt} >= ${since.toISOString()}::timestamptz`);

  // Phase 2: For each recent node, find nearby entity-type nodes that need consolidation
  const entitiesToConsolidate = new Set<string>();

  for (const recent of recentNodes) {
    if (!recent.embedding) continue;

    const nearby = await db
      .select({ id: nodes.id, consolidatedAt: nodes.consolidatedAt })
      .from(nodes)
      .where(and(
        sql`${nodes.id} != ${recent.id}`,
        inArray(nodes.type, consolidateTypes),
        sql`1 - (${cosineDistance(nodes.embedding, recent.embedding)}) > 0.5`,
      ))
      .orderBy(cosineDistance(nodes.embedding, recent.embedding))
      .limit(3);

    for (const entity of nearby) {
      if (entity.consolidatedAt && entity.consolidatedAt >= since) continue;
      entitiesToConsolidate.add(entity.id);
    }
  }

  // Phase 3: Backfill — entities never consolidated, limit 10
  const backfill = await db
    .select({ id: nodes.id })
    .from(nodes)
    .where(and(
      inArray(nodes.type, consolidateTypes),
      isNull(nodes.consolidatedAt),
    ))
    .orderBy(sql`${nodes.createdAt} ASC`)
    .limit(10);

  for (const b of backfill) {
    entitiesToConsolidate.add(b.id);
  }

  // Phase 4: Consolidate
  let consolidated = 0;
  const errors: string[] = [];

  for (const entityId of entitiesToConsolidate) {
    try {
      const result = await consolidateNode(entityId, db, env);
      if (result.fields_added.length > 0 || result.fields_updated.length > 0) {
        consolidated++;
      }
    } catch (err) {
      errors.push(`${entityId}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  console.log(JSON.stringify({
    event: "cron",
    op: "consolidation",
    recent_nodes: recentNodes.length,
    entities_checked: entitiesToConsolidate.size,
    consolidated,
    backfill: backfill.length,
    errors: errors.length > 0 ? errors : undefined,
    ms: Date.now() - t0,
  }));
}
