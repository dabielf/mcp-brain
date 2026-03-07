# Skills Management Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add portable AI skills (markdown instruction sets) to OpenBrain via a new `mb_skills` table and 3 MCP tools.

**Architecture:** New Drizzle table `mb_skills`, new `src/skills.ts` module with CRUD functions, 3 new tools registered in `src/mcp.ts`. No dedup, no auto-linking — skills are standalone entities. First skill `coaching-act` extracted from `system-prompt-act.md`.

**Tech Stack:** Drizzle ORM, pgvector, Zod, raw SQL for table creation (Supabase pooler doesn't support `drizzle-kit push`).

---

### Task 1: Create the `mb_skills` table in Supabase

**Files:**
- Modify: `src/schema.ts`

**Step 1: Add Drizzle schema definition**

Add to `src/schema.ts` after the `settings` table:

```typescript
export const skills = pgTable(
  "mb_skills",
  {
    name: text("name").primaryKey(),
    description: text("description").notNull(),
    content: text("content").notNull(),
    embedding: vector("embedding", { dimensions: 1024 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("mb_skills_embedding_idx").using("hnsw", table.embedding.op("vector_cosine_ops")),
  ]
);
```

**Step 2: Run raw SQL to create the table in Supabase**

Since `drizzle-kit push` doesn't work with Supabase pooler, run this SQL directly in the Supabase SQL editor:

```sql
CREATE TABLE IF NOT EXISTS mb_skills (
  name TEXT PRIMARY KEY,
  description TEXT NOT NULL,
  content TEXT NOT NULL,
  embedding vector(1024),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS mb_skills_embedding_idx
  ON mb_skills USING hnsw (embedding vector_cosine_ops);
```

**Step 3: Verify typecheck passes**

Run: `pnpm run typecheck`
Expected: No errors

**Step 4: Commit**

```bash
git add src/schema.ts
git commit -m "feat: add mb_skills table schema for skills management"
```

---

### Task 2: Create `src/skills.ts` with CRUD functions

**Files:**
- Create: `src/skills.ts`

**Step 1: Create the skills module**

```typescript
import { eq } from "drizzle-orm";
import type { Env } from "./env.js";
import { embed } from "./ai.js";
import { skills } from "./schema.js";
import type { Database } from "./database.js";

export async function listSkills(
  db: Database
): Promise<{ skills: { name: string; description: string; updated_at: string }[] }> {
  const rows = await db
    .select({
      name: skills.name,
      description: skills.description,
      updatedAt: skills.updatedAt,
    })
    .from(skills)
    .orderBy(skills.name);

  return {
    skills: rows.map(r => ({
      name: r.name,
      description: r.description,
      updated_at: r.updatedAt.toISOString(),
    })),
  };
}

export async function loadSkill(
  name: string,
  db: Database
): Promise<{ name: string; content: string }> {
  const [row] = await db
    .select({ name: skills.name, content: skills.content })
    .from(skills)
    .where(eq(skills.name, name));
  if (!row) throw new Error(`Skill "${name}" not found`);
  return { name: row.name, content: row.content };
}

export async function manageSkill(
  action: "create" | "update" | "delete",
  name: string,
  description: string | null,
  content: string | null,
  db: Database,
  env: Env
): Promise<{ ok: true; action: string; name: string }> {
  if (action === "create") {
    if (!description) throw new Error("description is required for create");
    if (!content) throw new Error("content is required for create");

    const vector = await embed(`${name}: ${description}`, env);
    const now = new Date();
    await db.insert(skills).values({
      name,
      description,
      content,
      embedding: vector,
      createdAt: now,
      updatedAt: now,
    });
    return { ok: true, action, name };
  }

  if (action === "update") {
    const [existing] = await db
      .select({ name: skills.name, description: skills.description })
      .from(skills)
      .where(eq(skills.name, name));
    if (!existing) throw new Error(`Skill "${name}" not found`);

    const newDesc = description ?? existing.description;
    const vector = await embed(`${name}: ${newDesc}`, env);

    await db.update(skills).set({
      ...(description ? { description } : {}),
      ...(content ? { content } : {}),
      embedding: vector,
      updatedAt: new Date(),
    }).where(eq(skills.name, name));
    return { ok: true, action, name };
  }

  if (action === "delete") {
    const [existing] = await db
      .select({ name: skills.name })
      .from(skills)
      .where(eq(skills.name, name));
    if (!existing) throw new Error(`Skill "${name}" not found`);

    await db.delete(skills).where(eq(skills.name, name));
    return { ok: true, action, name };
  }

  throw new Error(`Unknown action: ${action}`);
}
```

**Step 2: Verify typecheck passes**

Run: `pnpm run typecheck`
Expected: No errors

**Step 3: Commit**

```bash
git add src/skills.ts
git commit -m "feat: add skills CRUD functions"
```

---

### Task 3: Register 3 MCP tools in `src/mcp.ts`

**Files:**
- Modify: `src/mcp.ts`

**Step 1: Add import**

Add to the imports at the top of `src/mcp.ts`:

```typescript
import { listSkills, loadSkill, manageSkill } from "./skills.js";
```

**Step 2: Register `list_skills` tool**

Add before `return server;` (after the last `server.registerTool` block):

```typescript
  server.registerTool(
    "list_skills",
    {
      description: "List all available skills with their descriptions. Use when the user asks 'what skills do I have', 'show my skills', or when you need to know what skills exist before loading one.",
    },
    async () => {
      const result = await listSkills(db);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );
```

**Step 3: Register `load_skill` tool**

```typescript
  server.registerTool(
    "load_skill",
    {
      description: "Load a skill's full content by name. Use when the user asks to use a specific skill, or references a skill by name. Returns the raw markdown instructions to follow. Trigger phrases: 'use my X skill', 'load X', 'write with my ghostwriter style'.",
      inputSchema: {
        name: z.string().min(1).describe("The skill name to load (e.g. 'ghostwriter', 'coaching-act')"),
      },
    },
    async ({ name }) => {
      const result = await loadSkill(name, db);
      return { content: [{ type: "text", text: result.content }] };
    }
  );
```

**Step 4: Register `manage_skill` tool**

```typescript
  server.registerTool(
    "manage_skill",
    {
      description: "Create, update, or delete a skill. Use when the user wants to save a new skill, modify an existing one, or remove one they no longer need.",
      inputSchema: {
        action: z.enum(["create", "update", "delete"]).describe("The action to perform"),
        name: z.string().min(1).describe("Skill name (lowercase slug, e.g. 'ghostwriter', 'coaching-act')"),
        description: z.string().optional().describe("Short description of what the skill does (required for create)"),
        content: z.string().optional().describe("The full markdown content of the skill (required for create)"),
      },
    },
    async ({ action, name, description, content }) => {
      const result = await manageSkill(action, name, description ?? null, content ?? null, db, env);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] };
    }
  );
```

**Step 5: Verify typecheck passes**

Run: `pnpm run typecheck`
Expected: No errors

**Step 6: Commit**

```bash
git add src/mcp.ts
git commit -m "feat: register list_skills, load_skill, manage_skill MCP tools"
```

---

### Task 4: Update CLAUDE.md and system prompts

**Files:**
- Modify: `CLAUDE.md`

**Step 1: Update tool count and add skills section to CLAUDE.md**

Update the MCP Tools section — change "14" to "17" and add:

```markdown
Skills: list_skills, load_skill, manage_skill
```

Add to the Schema section:

```markdown
- `mb_skills` — name (PK), description, content, embedding
```

**Step 2: Commit**

```bash
git add CLAUDE.md
git commit -m "docs: update CLAUDE.md with skills management"
```

---

### Task 5: Create the first skill `coaching-act`

**Files:**
- No code changes — this is a data operation

**Step 1: Extract ACT + neuroaffirming content from `system-prompt-act.md`**

Extract the `<act_thinking_partner>` and `<neuroaffirming>` sections (lines 35-96 of `system-prompt-act.md`) into a clean markdown format.

**Step 2: Deploy and create the skill via MCP**

Run: `pnpm run deploy`

Then use `manage_skill` to create the skill:
- `action`: "create"
- `name`: "coaching-act"
- `description`: "ACT (Acceptance and Commitment Therapy) thinking partner with neuroaffirming approach. Focuses on workability over comfort, values-aligned action, and distinguishing can't from won't. Not therapy — a sharp, honest thinking partner."
- `content`: the extracted markdown

**Step 3: Verify with `list_skills` and `load_skill`**

Call `list_skills` — should show `coaching-act`.
Call `load_skill("coaching-act")` — should return the markdown content.

**Step 4: Commit** (nothing to commit — data only)

---

### Task 6: Update system prompts to reference skills

**Files:**
- Modify: `system-prompt-act.md`
- Modify: `system-prompt-base.md`

**Step 1: Add skills section to brain_usage in system prompts**

Add to the `<brain_usage>` section in both system prompts:

```xml
<skills>
Skills are portable instruction sets stored in the brain. When the user asks you to use a skill, or you recognize a context where a skill applies:
- Use list_skills to see available skills
- Use load_skill(name) to load the skill's instructions
- Follow the loaded instructions for the rest of the conversation
- Skills can be created, updated, or deleted with manage_skill
</skills>
```

**Step 2: Commit**

```bash
git add system-prompt-act.md system-prompt-base.md
git commit -m "docs: add skills usage instructions to system prompts"
```
