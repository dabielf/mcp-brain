# consolidate_node — Design Doc

## Goal

Enrich a node's metadata by extracting facts from its linked nodes. A person node like `{ name: "Olivia" }` with 12 linked thoughts mentioning her age, location, profession, etc. becomes `{ name: "Olivia", age: 28, location: "Minneapolis", profession: "neurodivergent therapy", relationship: "partner" }`.

Works on any node type — persons, books, actions, anything with linked nodes that contain relevant facts.

## Flow

1. Fetch the target node (type, metadata)
2. Fetch all linked node IDs from `mb_node_links` (both directions)
3. Fetch those nodes' metadata + types
4. Build summaries of linked nodes using `buildEmbedText` (type + primary field + other fields)
5. LLM call: extract factual key-value pairs about the target node from linked content
6. Merge LLM output into existing metadata (add new fields, update existing, never touch primary field)
7. Re-embed with `buildEmbedText` using enriched metadata
8. Return before/after diff

## LLM Prompt

Model: `@cf/qwen/qwq-32b`

System prompt:
```
You extract factual attributes about a node in a personal knowledge graph.
Given a target node and its linked nodes, extract key-value pairs that describe the target.

Rules:
- Only include facts explicitly stated in the linked nodes
- Do not infer or speculate
- Do not modify the primary field ({primary_field})
- Use simple types: strings, numbers, booleans
- Use snake_case keys
- Return JSON only: {"attributes": {"key": "value", ...}}
- If nothing new to extract, return {"attributes": {}}
- Write values in the same language as the source
```

User prompt:
```
TARGET ({type}): {current metadata as JSON}

LINKED NODES:
[1] {buildEmbedText for linked node 1}
[2] {buildEmbedText for linked node 2}
...
```

## MCP Tool

```
consolidate_node(node_id: string)
```

Description: "Enrich a node's metadata by extracting facts from all its linked nodes. Use when a node's profile is sparse but has rich connections — e.g. a person with many linked thoughts but only a name. Also use when the user asks to 'build a profile' or 'consolidate' info about something."

## Return Value

```json
{
  "id": "...",
  "type": "person",
  "metadata_before": { "name": "Olivia", "source": "backfill" },
  "metadata_after": { "name": "Olivia", "age": 28, "location": "Minneapolis", ... },
  "fields_added": ["age", "location", "profession", "relationship"],
  "fields_updated": [],
  "linked_nodes_read": 12
}
```

## Implementation

Single task — add `consolidateNode` function to `nodes.ts` and register the MCP tool in `mcp.ts`. No schema changes needed.
