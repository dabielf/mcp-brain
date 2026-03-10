# Daily Focus — Design Spec

## Context

mcp-brain has a `goal` node type and a `daily-focus` playbook that guides agent behavior for daily accountability. The playbook is written but the data layer is missing one field (`pinned_date`) and the playbook needs two additions (smarter init + recap).

## Changes

### 1. Schema: add `pinned_date` to goal type

Add one optional field to the existing `goal` schema:

```
pinned_date: date, optional — "YYYY-MM-DD, date for which this goal is the focus"
```

Full schema after change:
- `content`: string, required, primary
- `horizon`: enum [daily, weekly, monthly, quarterly, yearly, open], required
- `status`: enum [active, paused, completed, abandoned], default "active", required
- `progress`: string, optional
- `target_date`: date, optional
- `pinned_date`: date, optional

Rules (enforced by playbook, not code):
- Max 3 goals with `pinned_date` = today and `status` != completed
- A goal can be re-pinned to a new date (carry over from yesterday)
- `pinned_date: null` = unpinned

Implementation: single `update_type("goal", schema: { ...existing + pinned_date })` call.

### 2. Playbook: update init section

Replace the "if no pinned goals" block in the "At conversation start" section:

```markdown
### If no pinned goals exist but focus is ON:
1. Search for active (non-completed) daily goals from previous days
2. If found → "T'as X goals pas finis, tu veux la liste ou t'as des idées pour aujourd'hui déjà ?"
3. If none → "Pas de goal pinné aujourd'hui. Tu veux en set un ou mode libre ?"
- If the user sets one → pin it, proceed with focus
- If the user declines → switch to focus off, no further mention
- Don't nag. Ask once, respect the answer.
```

### 3. Playbook: add Recap section

New section before "End of conversation":

```markdown
## Recap — Bilan sur demande

Quand l'utilisateur demande un bilan ("recap", "bilan", "qu'est-ce que j'ai fait cette semaine",
"résumé du mois") :

### Recherche
search_nodes(type: "goal", sort: "newest", since: "<début de période>")

### Présentation
- Grouper par jour (basé sur pinned_date)
- Par goal : nom + status (completed / abandoned / still active)
- Résumé en bas : X complétés, Y abandonnés, Z toujours actifs
- Ton léger, pas de jugement sur les abandonnés — c'est de l'info, pas un bulletin de notes

### Périodes
- "recap de la semaine" → since: lundi dernier
- "recap du mois" → since: 1er du mois
- "recap d'hier" → since: hier
- Sans précision → derniers 7 jours par défaut

### Insights (optionnel, si pattern évident)
- Goals qui reviennent plusieurs jours sans être complétés → flag gentiment
- Jours sans aucun goal pinné → pas de commentaire (c'était peut-être voulu)
- Ratio complétés/total si l'utilisateur demande des stats
```

### 4. Future work: goal querying at scale

Open an action for later. Two approaches to evaluate:

- **Metadata filter on search_nodes** — generic `metadata_filter` param that works on any node type, any field. Flexible, respects agent-first design (one param > one param per use case). But goals may not need the full node abstraction.
- **Dedicated goals table** — goals as a first-class entity with their own table, proper date indexes, direct SQL queries. More work, but goals are likely a non-negotiable foundation of the system (especially for SaaS). Avoids shoehorning a core feature into the generic node system.

Not blocking for initial daily-focus usage (max 3 active pinned goals, vector search + agent-side filtering is fine at this scale).

## Implementation

Zero code changes. Three MCP operations:

1. `update_type("goal", schema: { + pinned_date })` — add field to schema
2. `manage_playbook("daily-focus", content: "...")` — update playbook with new init + recap sections
3. `create_node(type: "action", ...)` — open action for future goal querying

## Design decisions

- **No `completed_date` field** — `status: "completed"` + `updated_at` + temporal search covers the use case. Avoids dual-field sync risk.
- **No goal-to-goal linking** — daily goals don't formally link to quarterly/yearly goals. Vector search connects them implicitly. Revisit after real usage.
- **Enforcement via playbook, not code** — the 3-goal limit, re-pinning behavior, and recap format are all in the playbook. The code stays generic.
- **Approach 1 (data-only) over code changes** — no new search params, no new tools. Ship and learn first.
