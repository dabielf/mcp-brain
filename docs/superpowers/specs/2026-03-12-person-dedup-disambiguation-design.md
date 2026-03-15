# Person Dedup Disambiguation

## Problem

The 3-tier dedup system silently merges person nodes that share the same name but represent different people.

**Current behavior for `create_node(type: "person", metadata: { name: "Olivia", context: "coworker" })`:**

1. **Tier 1** (exact match on primary field `name`): finds existing "Olivia" → auto-merges. The new metadata overwrites/extends the existing node. Two different Olivias become one corrupted record.
2. **Tier 2** (cosine >0.85): same problem — high similarity on name alone triggers auto-merge without confirmation.
3. **Tier 3** (LLM): only receives the label (name string), not full metadata. Given `"Olivia"` vs `"Olivia"`, the LLM has no context to distinguish them.

All three tiers fail for the same-name-different-person case. This is uniquely dangerous for `person` nodes because names are not unique identifiers — unlike action content, thought content, or resource titles where exact match genuinely implies the same entity.

## Solution

Two changes working together:

### 1. Backend: person-aware dedup in `resolveNode()`

For `person` type nodes only, change the dedup behavior:

- **Skip Tier 1 auto-merge.** An exact name match does NOT mean the same person. Instead, when Tier 1 finds a match, treat it like a Tier 3 candidate — send to LLM with full metadata.
- **Skip Tier 2 auto-merge.** High cosine similarity does NOT mean the same person. Same treatment — send to LLM.
- **Enrich Tier 3 LLM context.** Instead of just the label (name), send the full metadata of both the proposed node and the candidate(s). The LLM can then compare `role`, `context`, and other fields to make an informed decision.
- **New LLM response option: `"uncertain"`.** When the LLM can't confidently decide (e.g., same name, no distinguishing metadata provided), it returns `{"match": null, "uncertain": true}` instead of guessing.

When the LLM returns `uncertain`, `resolveNode()` creates the new node (safe default — no data corruption) BUT returns a `near_match` field in the response:

```typescript
{
  id: "new-uuid",
  type: "person",
  metadata: { name: "Olivia", context: "coworker" },
  created: true,
  near_match: {
    id: "existing-uuid",
    metadata: { name: "Olivia", role: "partner", context: "..." }
  }
}
```

This gives the calling agent enough information to ask the user: "I just saved a new Olivia (coworker). Is this the same person as the Olivia I already know (your partner)?"

### 2. Agent-side: handle `near_match` in tool descriptions & system prompts

- **`create_node` tool description**: add a note that for person nodes, the response may include `near_match` with a candidate that might be the same person. The agent should ask the user to confirm.
- **System prompts**: instruct the agent that when `near_match` is present, ask the user before proceeding. If the user confirms it's the same person, call `batch_update` to merge them. If different, no action needed (both nodes stay).
- **`create_node` tool description**: also instruct agents to include distinguishing context (`role`, `context`, relationship, etc.) when creating person nodes, to help dedup work better.

## Implementation Details

### `resolveNode()` changes (src/dedup.ts)

```typescript
// In resolveNode(), after determining primaryField:

const isPersonType = proposed.type === "person";

// Tier 1: exact match on primary field
if (primaryField && proposed.metadata[primaryField]) {
  const normalized = String(proposed.metadata[primaryField]).toLowerCase().trim();
  const existing = await db
    .select({ id: nodes.id, metadata: nodes.metadata })
    .from(nodes)
    .where(and(
      eq(nodes.type, proposed.type),
      sql`LOWER((${nodes.metadata}->>${primaryField})::text) = ${normalized}`
    ))
    .limit(1);

  if (existing[0]) {
    if (isPersonType) {
      // Don't auto-merge — send to LLM with full context
      // (falls through to Tier 3 logic below)
    } else {
      // Original behavior: auto-merge
      const merged = { ...existing[0].metadata, ...proposed.metadata };
      // ... update and return
    }
  }
}

// Tier 2: cosine > 0.85
if (bestMatch && bestMatch.score > DEDUP_AUTO_MERGE) {
  if (isPersonType) {
    // Don't auto-merge — treat as Tier 3 candidate
  } else {
    // Original behavior: auto-merge
  }
}

// Tier 3: LLM (enhanced for person type)
// For person: always reach here if Tier 1 or 2 found candidates
// LLM prompt includes full metadata, not just label
// LLM can return { match: null, uncertain: true }
```

### Return type change

```typescript
interface ResolveNodeResult {
  id: string;
  type: string;
  metadata: Record<string, unknown>;
  created: boolean;
  near_match?: {
    id: string;
    metadata: Record<string, unknown>;
  };
}
```

The `near_match` field propagates up through `create_node` in `mcp.ts` to the agent.

### LLM prompt for person disambiguation

```
You decide if a proposed person is the same as an existing one.
Compare ALL available context (name, role, relationship, context, etc.), not just the name.

If clearly the same person: {"match": "existing-id"}
If clearly different people: {"match": null}
If you can't tell (same name, insufficient context): {"match": null, "uncertain": true}
```

## UX Flow

**Happy path — enough context to auto-resolve:**
```
Agent: create_node(person, {name: "Olivia Martin", role: "coworker", context: "design team"})
Backend: LLM sees existing Olivia (partner) vs proposed Olivia Martin (coworker) → clearly different
Result: new node created, no near_match
```

**Disambiguation needed:**
```
Agent: create_node(person, {name: "Olivia"})
Backend: LLM sees existing Olivia (partner) vs new "Olivia" (no other context) → uncertain
Result: new node created WITH near_match

Agent to user: "I just noted a new Olivia. Is this the same as Olivia, your partner?"
User: "No, different person — she's a coworker from the design team"
Agent: update_node(new-id, {context: "coworker from the design team"})
```

**Same person, user confirms:**
```
Agent to user: "I just noted a new Olivia. Is this the same as Olivia, your partner?"
User: "Yeah same person"
Agent: delete_node(new-id) + update_node(existing-id, {new metadata fields})
```

## Out of Scope

- No changes to `resolveNodeType` or `resolveTag` — name collisions aren't a problem there
- No changes to the consolidation pipeline
- No UI/CLI — this is all agent-mediated
- No retroactive dedup of existing person nodes (could be a future tool)
- No changes for non-person node types — their current dedup behavior is correct

## Edge Cases

- **User's own person node** (`is_user: true`): should never create a duplicate. The `is_user` field in metadata gives the LLM a strong signal. If the proposed node has `is_user: true` and one already exists, the LLM should always match.
- **Agent provides zero context**: worst case, user gets a disambiguation question. Safe default — better than silent corruption.
- **Many people with the same name**: `resolveNode` already limits to top 3 candidates by cosine. The LLM prompt should list all candidates with their metadata.
