# Person Dedup Disambiguation Implementation Plan

> **For agentic workers:** REQUIRED: Use superpowers:subagent-driven-development (if subagents available) or superpowers:executing-plans to implement this plan. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prevent silent merging of different people who share the same name by making person-node dedup go through LLM confirmation with full metadata context, and returning a `near_match` hint when the LLM can't decide.

**Architecture:** Modify `resolveNode()` in `src/dedup.ts` to skip auto-merge (Tier 1 & 2) for person nodes, enrich the LLM prompt with full metadata, and support an `uncertain` LLM response that produces a `near_match` field. Propagate `near_match` through `createNode()` in `src/nodes.ts` and `create_node` in `src/mcp.ts`. Update tool descriptions and all system prompts to instruct agents on disambiguation.

**Tech Stack:** TypeScript, Cloudflare Workers, Drizzle ORM, Zod

**Spec:** `docs/superpowers/specs/2026-03-12-person-dedup-disambiguation-design.md`

---

## File Structure

| File | Action | Responsibility |
|---|---|---|
| `src/dedup.ts` | Modify | Person-aware dedup logic in `resolveNode()` — skip auto-merge, enriched LLM prompt, `uncertain` handling, `near_match` in return type |
| `src/nodes.ts` | Modify | Propagate `near_match` from `resolveNode()` through `createNode()` return type |
| `src/mcp.ts` | Modify | Propagate `near_match` in `create_node` response; update `create_node` tool description |
| `system-prompt-base.md` | Modify | Add person disambiguation instructions to SAVING section |
| `system-prompt-act.md` | Modify | Add person disambiguation instructions to `<saving>` section |
| `system-prompt-claude-code.md` | Modify | Add person disambiguation instructions to "When to save" section |
| `~/.claude/CLAUDE.md` | Modify | Add person disambiguation instructions to Saving section |

---

## Chunk 1: Backend Changes

### Task 1: Update `resolveNode()` return type and person-aware Tier 1

**Files:**
- Modify: `src/dedup.ts:88-118` (resolveNode Tier 1 block)

- [ ] **Step 1: Update the return type of `resolveNode()`**

Add the optional `near_match` field to the return type. At the top of `resolveNode()` (line 88), change the return type:

```typescript
export async function resolveNode(
  proposed: { type: string; metadata: Record<string, unknown> },
  schema: Record<string, unknown>,
  db: Database,
  env: Env
): Promise<{ id: string; type: string; metadata: Record<string, unknown>; created: boolean; near_match?: { id: string; metadata: Record<string, unknown> } }> {
```

- [ ] **Step 2: Add `isPersonType` flag**

Right after `const primaryField = getPrimaryField(schema);` (line 94), add:

```typescript
const isPersonType = proposed.type === "person";
```

- [ ] **Step 3: Make Tier 1 skip auto-merge for person nodes**

The current Tier 1 block (lines 97-118) auto-merges on exact primary field match. For person nodes, we need to collect the match as a candidate instead and fall through to LLM. Replace the Tier 1 block:

```typescript
// Tier 1: exact match on primary field within type
let tier1Candidate: { id: string; metadata: Record<string, unknown> } | null = null;

if (primaryField && proposed.metadata[primaryField]) {
  const normalized = String(proposed.metadata[primaryField]).toLowerCase().trim();
  const existing = await db
    .select({
      id: nodes.id,
      metadata: nodes.metadata,
    })
    .from(nodes)
    .where(and(
      eq(nodes.type, proposed.type),
      sql`LOWER((${nodes.metadata}->>${primaryField})::text) = ${normalized}`
    ))
    .limit(1);

  if (existing[0]) {
    if (isPersonType) {
      // Don't auto-merge persons — collect as candidate for LLM
      tier1Candidate = { id: existing[0].id, metadata: existing[0].metadata as Record<string, unknown> };
    } else {
      const merged = { ...existing[0].metadata as Record<string, unknown>, ...proposed.metadata };
      if (Object.keys(proposed.metadata).length > 0) {
        await db.update(nodes).set({ metadata: merged }).where(eq(nodes.id, existing[0].id));
      }
      return { id: existing[0].id, type: proposed.type, metadata: merged, created: false };
    }
  }
}
```

- [ ] **Step 4: Verify typecheck passes**

Run: `pnpm run typecheck`
Expected: PASS (or only pre-existing warnings)

- [ ] **Step 5: Commit**

```bash
git add src/dedup.ts
git commit -m "feat(dedup): skip Tier 1 auto-merge for person nodes"
```

---

### Task 2: Person-aware Tier 2 and enriched Tier 3 LLM prompt

**Files:**
- Modify: `src/dedup.ts:124-186` (Tier 2 and Tier 3 blocks)

**IMPORTANT:** Lines 120-122 of `src/dedup.ts` (the embed computation block: `buildEmbedText` + `embed`) must be preserved unchanged between the Tier 1 and Tier 2 blocks. Only replace the specific line ranges noted below.

- [ ] **Step 1: Make Tier 2 skip auto-merge for person nodes**

Replace the Tier 2 auto-merge block (lines 139-145). For person nodes, fall through to LLM instead:

```typescript
if (bestMatch && bestMatch.score > DEDUP_AUTO_MERGE) {
  if (isPersonType) {
    // Don't auto-merge persons — fall through to LLM
  } else {
    const merged = { ...bestMatch.metadata as Record<string, unknown>, ...proposed.metadata };
    if (Object.keys(proposed.metadata).length > 0) {
      await db.update(nodes).set({ metadata: merged }).where(eq(nodes.id, bestMatch.id));
    }
    return { id: bestMatch.id, type: proposed.type, metadata: merged, created: false };
  }
}
```

- [ ] **Step 2: Build the person LLM candidates list including tier1Candidate**

Before the Tier 3 LLM block, build a combined candidate list for person nodes. This ensures exact-name matches from Tier 1 AND cosine matches from Tier 2 are all sent to the LLM:

```typescript
// For person nodes: build candidates from Tier 1 exact match + Tier 2 cosine matches
let personCandidates: { id: string; metadata: Record<string, unknown>; score: number }[] = [];
if (isPersonType) {
  // Add Tier 1 exact match if found
  if (tier1Candidate) {
    personCandidates.push({ ...tier1Candidate, score: 1.0 });
  }
  // Add cosine matches that aren't already in the list
  for (const m of matches.filter(m => m.score > DEDUP_LLM_THRESHOLD)) {
    if (!personCandidates.some(c => c.id === m.id)) {
      personCandidates.push({ id: m.id, metadata: m.metadata as Record<string, unknown>, score: m.score });
    }
  }
}
```

- [ ] **Step 3: Replace Tier 3 LLM block with person-aware version**

Replace the existing Tier 3 block (lines 148-186). For person nodes, use the enriched candidate list and a different LLM prompt. For non-person nodes, keep the original behavior:

```typescript
// Tier 3: LLM confirmation
const shouldLLM = isPersonType
  ? personCandidates.length > 0
  : bestMatch && bestMatch.score > DEDUP_LLM_THRESHOLD;

if (shouldLLM) {
  if (isPersonType) {
    // Person-specific: send full metadata to LLM
    const candidateDescriptions = personCandidates.map(c => ({
      id: c.id,
      ...c.metadata,
    }));

    try {
      const raw = await callLLMForDedup([
        {
          role: "system",
          content: `You decide if a proposed person is the same as an existing one.
Compare ALL available context (name, role, relationship, context, etc.), not just the name.
IMPORTANT: If both the proposed and an existing person have is_user: true, they are always the same person — return the match immediately.
Return JSON only.
If clearly the same person: {"match": "existing-id"}
If clearly different people: {"match": null}
If you can't tell (same name, insufficient context): {"match": null, "uncertain": true}`,
        },
        {
          role: "user",
          content: `Proposed person: ${JSON.stringify(proposed.metadata)}\nExisting people: ${JSON.stringify(candidateDescriptions)}`,
        },
      ], 64, env, db);
      const cleaned = cleanJsonResponse(raw);
      const parsed = JSON.parse(cleaned) as { match: string | null; uncertain?: boolean };

      if (parsed.match && personCandidates.some(c => c.id === parsed.match)) {
        // LLM confirmed match — merge
        const matchCandidate = personCandidates.find(c => c.id === parsed.match)!;
        const merged = { ...matchCandidate.metadata, ...proposed.metadata };
        await db.update(nodes).set({ metadata: merged }).where(eq(nodes.id, parsed.match));
        return { id: parsed.match, type: proposed.type, metadata: merged, created: false };
      }

      if (parsed.uncertain && personCandidates.length > 0) {
        // LLM uncertain — create new but flag near_match
        const best = personCandidates[0];
        const nodeId = crypto.randomUUID();
        const embedText = buildEmbedText(proposed.type, proposed.metadata, schema);
        const vector = await embed(embedText, env);
        await db.insert(nodes).values({
          id: nodeId,
          type: proposed.type,
          metadata: proposed.metadata,
          createdAt: new Date(),
          embedding: vector,
        });
        return {
          id: nodeId,
          type: proposed.type,
          metadata: proposed.metadata,
          created: true,
          near_match: { id: best.id, metadata: best.metadata },
        };
      }

      // LLM said clearly different — fall through to create new
    } catch {
      // Unparseable — fall through to create new (safe default for persons)
    }
  } else {
    // Non-person: original Tier 3 behavior
    const proposedLabel = primaryField ? String(proposed.metadata[primaryField]) : JSON.stringify(proposed.metadata);
    const candidates = matches
      .filter(m => m.score > DEDUP_LLM_THRESHOLD)
      .map(m => {
        const meta = m.metadata as Record<string, unknown>;
        const label = primaryField ? String(meta[primaryField] ?? "") : JSON.stringify(meta);
        return { id: m.id, label };
      });

    try {
      const raw = await callLLMForDedup([
        {
          role: "system",
          content: `You decide if a proposed node is the same as an existing one. Return JSON only.
If it matches an existing node, return: {"match": "existing-id"}
If it's genuinely new, return: {"match": null}`,
        },
        {
          role: "user",
          content: `Proposed: "${proposedLabel}" (type: ${proposed.type})\nExisting nodes: ${JSON.stringify(candidates)}`,
        },
      ], 64, env, db);
      const cleaned = cleanJsonResponse(raw);
      const parsed = JSON.parse(cleaned) as { match: string | null };
      if (parsed.match && candidates.some(c => c.id === parsed.match)) {
        const matchId = parsed.match;
        const matchRow = matches.find(m => m.id === matchId);
        if (matchRow) {
          const merged = { ...matchRow.metadata as Record<string, unknown>, ...proposed.metadata };
          if (Object.keys(proposed.metadata).length > 0) {
            await db.update(nodes).set({ metadata: merged }).where(eq(nodes.id, matchId));
          }
          return { id: matchId, type: proposed.type, metadata: merged, created: false };
        }
      }
    } catch {
      // unparseable = treat as new
    }
  }
}
```

- [ ] **Step 4: Verify typecheck passes**

Run: `pnpm run typecheck`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/dedup.ts
git commit -m "feat(dedup): person-aware Tier 2/3 with enriched LLM prompt and near_match"
```

---

### Task 3: Propagate `near_match` through `createNode()` and `create_node` MCP tool

**Files:**
- Modify: `src/nodes.ts:12-79` (createNode function)
- Modify: `src/mcp.ts:76-90` (create_node tool)

- [ ] **Step 1: Update `createNode()` return type in `src/nodes.ts`**

Add `near_match` to the return type (line 18-25):

```typescript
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
```

- [ ] **Step 2: Propagate `near_match` in the return statement**

Update the return block at line 71-78 to include `near_match` if present:

```typescript
  return {
    id: result.id,
    type: result.type,
    metadata: result.metadata,
    created: result.created,
    tags: resolvedTags,
    links: [],
    ...(result.near_match ? { near_match: result.near_match } : {}),
  };
```

- [ ] **Step 3: Update `create_node` tool description in `src/mcp.ts`**

Replace the `create_node` description (line 79) to mention person disambiguation and `near_match`:

```typescript
description: "Save something to the user's brain. Available core types: action, goal, thought, person, resource, project. Use list_types to see all types including custom ones. Auto-deduplicates, resolves tags, and auto-links to related nodes. Always share what was created (new vs deduped) so the user knows. For person nodes: include distinguishing context (role, relationship, how you met) — not just the name. If the response includes near_match, a similar person already exists and you should ask the user if it's the same person before proceeding.",
```

- [ ] **Step 4: Verify typecheck passes**

Run: `pnpm run typecheck`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/nodes.ts src/mcp.ts
git commit -m "feat: propagate near_match through createNode and create_node tool"
```

---

## Chunk 2: System Prompt & Documentation Changes

### Task 4: Update system-prompt-base.md

**Files:**
- Modify: `system-prompt-base.md:21-28` (SAVING section)

- [ ] **Step 1: Add person disambiguation instructions**

In the SAVING section, after the line `- People mentioned with context → create or update "person" node.` (line 26), add:

```
- When creating a person: always include distinguishing context (role, relationship, how they know the user). Just a name is not enough — two people can share the same name.
- If the brain flags a potential duplicate person (near_match), ask the user to confirm before merging. If same person: delete the new one and update the existing. If different: keep both.
```

- [ ] **Step 2: Commit**

```bash
git add system-prompt-base.md
git commit -m "docs: add person disambiguation instructions to base system prompt"
```

---

### Task 5: Update system-prompt-act.md

**Files:**
- Modify: `system-prompt-act.md:108-115` (`<saving>` section)

- [ ] **Step 1: Add person disambiguation instructions**

In the `<saving>` section, after the line `- People mentioned with context -> "person" node (or update existing)` (line 112), add:

```
- When creating a person: always include distinguishing context (role, relationship, how they know the user). Just a name is not enough — two people can share the same name.
- If the brain flags a potential duplicate person (near_match), ask the user to confirm before merging. If same person: delete the new one and update the existing. If different: keep both.
```

- [ ] **Step 2: Commit**

```bash
git add system-prompt-act.md
git commit -m "docs: add person disambiguation instructions to ACT system prompt"
```

---

### Task 6: Update system-prompt-claude-code.md

**Files:**
- Modify: `system-prompt-claude-code.md:19-23` ("When to save" section)

- [ ] **Step 1: Add person disambiguation instructions**

After the line `- **People mentioned in context**: Collaborators, clients, stakeholders → person node (or update existing)` (line 20), add:

```
- **Person disambiguation**: Always include distinguishing context (role, relationship, how they connect to the user) — not just the name. If the brain flags a potential duplicate (near_match in response), ask the user to confirm before merging.
```

- [ ] **Step 2: Commit**

```bash
git add system-prompt-claude-code.md
git commit -m "docs: add person disambiguation instructions to Claude Code system prompt"
```

---

### Task 7: Update ~/.claude/CLAUDE.md

**Files:**
- Modify: `~/.claude/CLAUDE.md` (Saving section, around line 66)

- [ ] **Step 1: Add person disambiguation instructions**

After the line `- People mentioned with context → "person" node (or update existing)` (line 66), add:

```
- When creating a person: always include distinguishing context (role, relationship, how they know the user) — not just the name. If the brain flags a potential duplicate (near_match), ask the user to confirm before merging.
```

- [ ] **Step 2: Commit**

```bash
git add ~/.claude/CLAUDE.md
git commit -m "docs: add person disambiguation instructions to user CLAUDE.md"
```

---

### Task 8: Deploy and verify

**Files:** None (deployment step)

- [ ] **Step 1: Run typecheck**

Run: `pnpm run typecheck`
Expected: PASS

- [ ] **Step 2: Deploy**

Run: `pnpm run deploy`
Expected: Successful deployment

- [ ] **Step 3: Test happy path — different person, enough context**

From claude.ai or Claude Code, create a person that shares a name with an existing one but with different context. The LLM should detect they're different and create a new node without `near_match`.

- [ ] **Step 4: Test disambiguation path — same name, no context**

Create a person with just a name that matches an existing one. The response should include `near_match` and the agent should ask the user to disambiguate.

- [ ] **Step 5: Test same-person path — matching context**

Create a person with the same name AND similar context to an existing one. The LLM should match them and merge.

- [ ] **Step 6: Commit any fixes if needed**

```bash
git add -A
git commit -m "fix: address issues found during person dedup testing"
```
