# Convex as Backend Replacement — Evaluation

**Date:** 2026-03-14
**Context:** Evaluating Convex (convex.dev) as a potential replacement for Supabase Postgres + pgvector + Drizzle ORM on Cloudflare Workers, for the mcp-brain project (personal knowledge graph, ~22 MCP tools, vector search, consolidation pipeline).

---

## 1. Vector Search / Embeddings

**Native support: Yes.** Convex has built-in vector search with cosine similarity.

| Feature | Convex | pgvector (current) |
|---|---|---|
| Max dimensions | 2–4096 | Unlimited (practical ~2000) |
| Similarity metrics | Cosine only (more planned) | Cosine, L2, inner product |
| Max results per query | 256 | Unlimited |
| Filter fields per index | 16 | Unlimited (SQL WHERE) |
| Vector indexes per table | 4 | Unlimited |
| Vectors to search by | 1 per query | Multiple (subquery) |
| Consistency | Fully consistent (read-after-write) | Depends on index type |
| Index type | Approximate NN (proprietary) | HNSW or IVFFlat |

**Assessment:** Convex vector search covers the mcp-brain use case (BGE-M3 = 1024 dims, single vector queries, filtered by type/tags). The 256 max results limit is fine. The inability to search by multiple vectors simultaneously and cosine-only metric are minor constraints. The lack of raw similarity score manipulation (our `1 - cosineDistance()` blended scoring formula) is a concern — Convex returns a `_score` field but unclear how customizable blending is.

**Key gap:** No equivalent to `1 - cosineDistance()` arithmetic in SQL. The blended score formula (`0.8*cosine + 0.1*strength + 0.1*importance`) would need to be computed in application code after vector search returns results, which means you can't sort by blended score at the DB level.

---

## 2. Cloudflare Workers Integration

**Convex is NOT deployed on CF Workers — it's its own hosted backend.** The integration story is:

- Your CF Worker calls Convex via its HTTP client (`ConvexHttpClient`) or REST API
- Convex functions run on Convex's own runtime (V8-based, similar to Workers)
- You'd effectively have **two runtimes**: CF Worker for MCP protocol handling + Convex for data

**Architecture change:** Currently, mcp-brain is a single CF Worker that directly queries Supabase. With Convex, you'd either:
1. Move ALL logic into Convex functions (queries/mutations/actions) and use CF Worker only as a thin MCP proxy → significant rewrite
2. Keep CF Worker as the brain and call Convex as a data layer → added latency per call, lose Convex's reactive benefits

**Self-hosting option:** Convex is now open-source (FSL Apache 2.0) and self-hostable via Docker + Postgres. This could run on a VPS but NOT on Cloudflare Workers.

---

## 3. Real-Time: Convex vs Supabase

| Feature | Convex | Supabase |
|---|---|---|
| Model | Reactive subscriptions (every query is live) | PostgreSQL WAL-based pub/sub |
| Latency | Sub-50ms at 5K connections | 100-200ms p99 |
| Setup | Automatic (zero config) | Manual subscription setup |
| Consistency | Strongly consistent | Eventually consistent |

**Assessment:** Convex's real-time is genuinely superior. However, mcp-brain doesn't use real-time subscriptions — it's a request/response MCP server. The GUI could benefit, but it's not a core requirement.

---

## 4. Pricing Comparison

### Convex (Free & Starter)
- Free tier: 1M function calls/month, 0.5 GB DB storage, 0.5 GB vector storage
- Starter (pay-as-you-go): $2.20/M function calls, $0.22/GB-month DB, $0.55/GB-month vector storage
- Professional: $25/member/month + usage (25M calls included, 50 GB DB included)

### Supabase (current)
- Free tier: 500 MB DB, 2 projects
- Pro: $25/month, 8 GB DB, unlimited API requests
- No separate vector storage billing (pgvector uses regular DB storage)

**Assessment:** For mcp-brain's usage pattern (low volume, single user, ~few thousand nodes), both free tiers work. Convex charges separately for vector storage ($0.55/GB vs Supabase's unified DB storage at $0.125/GB on Pro). At scale, Convex's per-function-call billing could add up for a chatty MCP server.

---

## 5. Query Language / ORM Equivalent

**No SQL. No ORM.** Convex uses TypeScript functions exclusively.

```typescript
// Convex query (equivalent to SELECT with WHERE)
const results = await ctx.db
  .query("nodes")
  .withIndex("by_type", q => q.eq("type", "thought"))
  .filter(q => q.gt(q.field("importance"), 0.7))
  .take(20);
```

**Key differences from current stack:**
- No raw SQL — all queries are TypeScript functions deployed to Convex
- No JOINs — you manually fetch related documents with `Promise.all`
- No aggregations (COUNT, SUM, AVG) — must compute in application code
- No complex WHERE clauses with OR across different fields
- Schema defined in Convex's own format, not Drizzle

**Assessment:** This is the **biggest friction point**. mcp-brain uses complex SQL queries (cosine distance calculations, jsonb operators for metadata, aggregations for stats, multi-table joins for tag relationships). Rewriting all of `nodes.ts`, `types.ts`, `dedup.ts`, `consolidation.ts` would be substantial. The blended scoring formula alone requires post-query computation instead of DB-level sorting.

---

## 6. Scheduled Tasks / Cron

**Yes, built-in.** Two types:
1. **Cron Jobs:** Static schedules defined at deploy time (`crons.interval()`, `crons.hourly()`, etc.)
2. **Scheduled Functions:** Dynamic, durable scheduling from mutations (minutes to months ahead)
3. **Runtime Crons:** Via component for dynamic cron registration

**Assessment:** Equivalent to current CF Workers cron triggers. The consolidation pipeline (`stepScore → stepInsights → stepConsolidate`) would map well. Scheduled functions are actually more powerful than CF cron (which only supports static schedules).

---

## 7. Key Limitations

| Constraint | Limit |
|---|---|
| Document size | 1 MiB |
| Fields per document | 1024 |
| Query/mutation execution | 1 second |
| Action execution | 10 minutes |
| Documents scanned per query | 32,000 |
| Documents written per mutation | 16,000 |
| Concurrent queries (free) | 16 |
| Data read per transaction | 16 MiB |

**Concerns for mcp-brain:**
- **1-second query/mutation limit** could be tight for consolidation steps that process many nodes
- **No JOINs** means fetching nodes + their tags requires multiple queries
- **32K document scan limit** is fine for current scale but worth monitoring
- **jsonb equivalent?** Convex documents are schemaless JSON, so metadata fields work naturally — actually simpler than jsonb operators

---

## 8. Authentication

Convex offers:
- **Convex Auth** (built-in): passwords, OAuth (80+ providers), magic links, OTPs
- **Third-party:** Clerk, Auth0, custom OIDC
- **Custom auth:** Any OpenID Connect provider

**Assessment:** mcp-brain currently uses a simple Bearer token (`BRAIN_API_KEY`) + OAuth provider for Claude.ai. Convex Auth is overkill for single-user, but custom auth integration is possible.

---

## 9. Migration Path

Convex provides a [migration guide from Postgres](https://stack.convex.dev/migrate-data-postgres-to-convex). Key challenges:

1. **Schema translation:** Drizzle schema → Convex schema (different format, no SQL types)
2. **Query rewrite:** ALL SQL queries → Convex TypeScript functions (biggest effort)
3. **Vector migration:** pgvector embeddings → Convex vector indexes (data portable, index rebuild needed)
4. **No rollback story:** Moving away from Convex requires exporting via Airbyte or backup/restore
5. **Two-deploy schema changes:** New indexes require deployment before code using them

**Effort estimate:** For mcp-brain, this would be a near-complete rewrite of the data layer (~1500+ lines across nodes.ts, types.ts, dedup.ts, consolidation.ts, context.ts, schema.ts, database.ts). The MCP tool layer (mcp.ts) would need moderate changes. 2-3 weeks minimum for a careful migration.

---

## 10. MCP Server / AI Integrations

**Convex has its own MCP server** (for AI code assistants to introspect Convex deployments). This is for development tooling, not for building MCP servers on Convex.

**AI agent framework:** Convex has `get-convex/agent` — a framework for building AI agents with:
- Vector search (semantic), text search, hybrid search (RRF)
- Conversation threading
- Tool use

**Assessment:** The `agent` framework is interesting but orthogonal — mcp-brain IS the agent backend, not something that uses an agent framework.

---

## Overall Verdict

### Pros
- Real-time reactivity (great for GUI, overkill for MCP server)
- Built-in vector search with strong consistency
- TypeScript-native (no SQL/ORM mismatch)
- Better cron/scheduling than CF Workers
- Self-hostable (open source)
- Built-in auth

### Cons
- **No SQL = massive rewrite** of all data layer code
- **No JOINs, no aggregations** — significant loss of query expressiveness
- **Blended scoring impossible at DB level** — must post-process
- **Two-runtime architecture** (CF Worker + Convex) or full migration off CF Workers
- **Vendor coupling** — FSL license, proprietary query model, harder to migrate away
- **Vector search less flexible** than pgvector (cosine only, 256 max results, no multi-vector)
- **Separate vector storage billing** at higher rate than unified DB storage

### Recommendation

**Not recommended as a replacement for mcp-brain.** The cost/benefit ratio is unfavorable:

1. The biggest value prop (real-time) is irrelevant for an MCP server
2. The biggest cost (full data layer rewrite, loss of SQL expressiveness) is high
3. The current stack (Supabase + pgvector + Drizzle) is well-suited for the use case
4. pgvector is more flexible than Convex vector search for the blended scoring needs

**Where Convex would shine:** A new project with real-time collaborative UI, simple data model, and TypeScript-everything philosophy. Not a migration target for an existing Postgres-heavy backend with complex queries.

**If considering Convex for new features:** The GUI could potentially use Convex for real-time dashboard updates while keeping the core brain on Supabase. But that adds operational complexity for marginal gain.

---

## Sources

- [Convex Vector Search Docs](https://docs.convex.dev/search/vector-search)
- [Convex Limits](https://docs.convex.dev/production/state/limits)
- [Convex Pricing](https://www.convex.dev/pricing)
- [Convex Cron Jobs](https://docs.convex.dev/scheduling/cron-jobs)
- [Convex Authentication](https://docs.convex.dev/auth)
- [Convex vs Relational Databases](https://stack.convex.dev/convex-vs-relational-databases)
- [Migrating from Postgres to Convex](https://stack.convex.dev/migrate-data-postgres-to-convex)
- [Convex MCP Server](https://docs.convex.dev/ai/convex-mcp-server)
- [Convex Self-Hosting](https://docs.convex.dev/self-hosting)
- [Convex vs Supabase (2025)](https://makersden.io/blog/convex-vs-supabase-2025)
- [Convex vs Supabase (2026)](https://bertomill.medium.com/convex-vs-supabase-which-backend-should-you-choose-in-2026-50d228c517de)
- [Convex Open Source](https://www.convex.dev/open-source)
- [Convex Agent Framework](https://docs.convex.dev/agents)
