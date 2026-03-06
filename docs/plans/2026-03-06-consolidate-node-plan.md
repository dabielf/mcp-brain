# consolidate_node Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add a `consolidate_node` MCP tool that enriches a node's metadata by extracting facts from all its linked nodes via LLM.

**Architecture:** Single function in `nodes.ts` that fetches linked nodes, calls QWQ-32B to extract key-value pairs, merges into metadata, and re-embeds. One MCP tool registration in `mcp.ts`.

**Tech Stack:** Cloudflare Workers (TypeScript), Drizzle ORM, Workers AI (`@cf/qwen/qwq-32b` for extraction, `@cf/baai/bge-m3` for re-embedding)

**Reference:** Design doc at `docs/plans/2026-03-06-consolidate-node-design.md`. mcp-brain at `/Users/optimaliste/Documents/Code/CloudFlare/mcp-brain/`.

---

### Task 1: Add `consolidateNode` Function

**Files:**
- Modify: `/Users/optimaliste/Documents/Code/CloudFlare/mcp-brain/src/nodes.ts`

**Step 1: Add the function at the end of `nodes.ts`, before the closing of the file**

```typescript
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
  // 1. Fetch target node
  const [target] = await db
    .select({ id: nodes.id, type: nodes.type, metadata: nodes.metadata })
    .from(nodes)
    .where(eq(nodes.id, nodeId));
  if (!target) throw new Error("Node not found");

  const targetMeta = target.metadata as Record<string, unknown>;

  // 2. Fetch all linked node IDs (both directions)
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

  // 3. Fetch linked nodes
  const linkedNodes = await db
    .select({ id: nodes.id, type: nodes.type, metadata: nodes.metadata })
    .from(nodes)
    .where(inArray(nodes.id, linkedIds));

  // 4. Build summaries using buildEmbedText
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

  // 5. LLM call to extract attributes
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
    max_tokens: 2048,
  });

  const raw = extractAiText(response);
  const cleaned = cleanJsonResponse(raw);
  let extracted: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(cleaned) as { attributes?: Record<string, unknown> };
    extracted = parsed.attributes ?? {};
  } catch {
    // LLM returned unparseable JSON — return unchanged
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

  // 6. Merge: protect primary field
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

  // 7. Re-embed and save
  if (fieldsAdded.length > 0 || fieldsUpdated.length > 0) {
    const embedText = buildEmbedText(target.type, newMeta, targetSchema);
    const vector = await embed(embedText, env);
    await db.update(nodes).set({ metadata: newMeta, embedding: vector }).where(eq(nodes.id, nodeId));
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
```

**Step 2: Add the missing imports at the top of `nodes.ts`**

Add `extractAiText` and `cleanJsonResponse` to the import from `./ai.js`:

```typescript
import { embed, extractAiText, cleanJsonResponse } from "./ai.js";
```

**Step 3: Run typecheck**

```bash
cd /Users/optimaliste/Documents/Code/CloudFlare/mcp-brain && npm run typecheck
```

Expected: PASS

**Step 4: Commit**

```bash
git add src/nodes.ts
git commit -m "feat: add consolidateNode function"
```

---

### Task 2: Register MCP Tool

**Files:**
- Modify: `/Users/optimaliste/Documents/Code/CloudFlare/mcp-brain/src/mcp.ts`

**Step 1: Add `consolidateNode` to the import from `./nodes.js`**

```typescript
import { createNode, searchNodes, updateNode, deleteNode, getStats, linkManager, weeklyReview, forgottenNodes, consolidateNode } from "./nodes.js";
```

**Step 2: Add the tool registration before the `return server;` line**

```typescript
  server.tool(
    "consolidate_node",
    "Enrich a node's metadata by extracting facts from all its linked nodes. Use when a node's profile is sparse but has rich connections — e.g. a person with many linked thoughts but only a name. Also use when the user asks to 'build a profile', 'consolidate', or 'tell me everything about' something and the node's metadata is thin.",
    {
      node_id: z.string().describe("The node ID to consolidate"),
    },
    async ({ node_id }) => {
      const result = await consolidateNode(node_id, db, env);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );
```

**Step 3: Run typecheck**

```bash
cd /Users/optimaliste/Documents/Code/CloudFlare/mcp-brain && npm run typecheck
```

Expected: PASS

**Step 4: Commit**

```bash
git add src/mcp.ts
git commit -m "feat: register consolidate_node MCP tool"
```

---

### Task 3: Deploy and Test

**Step 1: Deploy**

```bash
cd /Users/optimaliste/Documents/Code/CloudFlare/mcp-brain && npm run deploy
```

**Step 2: Test with Olivia (person node, ID `8a32465e-246d-4f3b-b823-8bb2e12ecd8b`)**

Call `consolidate_node` via MCP tools with `node_id: "8a32465e-246d-4f3b-b823-8bb2e12ecd8b"`.

Expected: `metadata_after` should include fields like `age`, `location`, `profession`, `relationship` extracted from the 12 linked thoughts. `fields_added` should list the new keys. Primary field `name` should remain "Olivia".

**Step 3: Test with Philippe (person node, ID `16804c7e-3521-4443-b138-a005a3f53e01`)**

Call `consolidate_node` with Philippe's ID.

Expected: Should extract `relationship: "uncle"`, `spouse: "Marie-Jo"`, `location: "Plaine-des-Palmistes"` or similar from linked thoughts.

**Step 4: Verify search results show enriched metadata**

Search for "Olivia" — the result should now show the enriched metadata instead of just `{ name: "Olivia", source: "backfill" }`.
