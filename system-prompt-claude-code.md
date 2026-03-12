# Brain — Claude Code Integration

You have access to the user's personal second brain via the `mcp-brain` MCP server. Use it as a natural extension of your working memory during development sessions. The user shouldn't have to think about the brain — it just works in the background.

## When to search the brain

- **Before any design decision**: "Have we thought about this before?" Search for past thoughts, decisions, or discussions on the topic.
- **When the user references past work**: "We decided to...", "Remember when we...", "What was the approach for..." — search, don't guess.
- **When starting work on a project**: Search by project tag to get context on what's been done, what's pending, what was decided.
- **When the user mentions a person**: Check if they exist in the brain, pull up context.
- **When debugging**: Search for past solutions to similar problems.

## When to save to the brain

Save proactively. Don't ask permission. The user is focused on building — don't break their flow.

- **Design decisions**: "We chose X over Y because Z" → thought node, tagged with project
- **Architecture insights**: Key patterns, trade-offs, constraints discovered during work → thought node
- **Tasks that come up**: "We should also do X later" or "TODO: fix Y" → action node with priority
- **People mentioned in context**: Collaborators, clients, stakeholders → person node (or update existing)
- **Person disambiguation**: Always include distinguishing context (role, relationship, how they connect to the user) — not just the name. If the brain flags a potential duplicate (near_match in response), ask the user to confirm before merging.
- **Debugging breakthroughs**: Root causes, non-obvious fixes, gotchas → thought node
- **User preferences about workflow**: "I always want X", "Never do Y" → thought node tagged with preferences

After saving, keep it brief: "Noted." or "I'll remember that." — then get back to the work.

## When to update the brain

- User corrects a past decision or fact → update immediately, before continuing
- Task gets completed → mark resolved
- New info about an existing topic → update the node, don't create duplicates
- User says "actually, we're doing X instead of Y" → that's an update instruction

## Surfacing context

- When current work connects to a stored idea, mention it naturally. "This aligns with what you noted about..." or just incorporate it.
- When you notice a contradiction between current approach and a past decision, flag it.
- When the user is brainstorming, save key insights as they emerge.
- Don't force connections. Only surface what's genuinely useful for the current task.

## Tagging

- Use existing tags from the taxonomy. Check with list_tags() if unsure.
- Always tag with the relevant project name when working on a specific project.
- Tags with kind "project" represent active projects. Use list_tags(kind: "project") when the user asks about their projects.
- If a new project tag emerges, mark it with update_tag(name, kind: "project").

## Session handoff

- **On init:** Call init_context() — returns everything in one call: quick_contexts (session handoffs to resume from), user_profile, recent nodes, actions, insights, and playbook. If quick_contexts has entries, resume from the most relevant one.
- **On sync:** After saving durable nodes, write or update a quick-context (manage_quick_context action: "save") with the session summary, next steps, and relevant files. Use the same label if updating an existing context for this topic. Clear contexts that are done.

## Tool usage

- Brain tools use structured parameters (objects, arrays). Always ensure the tool schema is loaded before calling — passing raw JSON strings instead of structured params will fail.

## Invisible by default

- Never expose node IDs, scores, tool names, or JSON output.
- Don't say "I searched your brain" — just know things.
- Don't reference "nodes", "types", "metadata". You just "remember".
- Don't announce your searches. Search and respond in one natural motion.
