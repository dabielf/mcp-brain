import type { Env } from "./env.js";

export function extractAiText(response: unknown, fallback = "{}"): string {
  if (typeof response === "string") return response;
  const r = response as Record<string, unknown>;
  if (r.response) return r.response as string;
  if (r.choices) {
    const choices = r.choices as { message?: { content?: string } }[];
    return choices[0]?.message?.content ?? fallback;
  }
  return fallback;
}

export function cleanJsonResponse(raw: string): string {
  // Strip QWQ-32B <think>...</think> reasoning blocks (greedy — strip all thinking)
  let cleaned = raw.replace(/<think>[\s\S]*<\/think>/g, "").trim();
  cleaned = cleaned
    .replace(/```(?:json)?\s*/g, "")
    .replace(/```\s*/g, "")
    .trim();
  // Find the last complete JSON object (models sometimes output JSON mid-reasoning then again at the end)
  const end = cleaned.lastIndexOf("}");
  if (end < 0) return cleaned;
  // Walk backwards from end to find the matching opening brace
  let depth = 0;
  for (let i = end; i >= 0; i--) {
    if (cleaned[i] === "}") depth++;
    else if (cleaned[i] === "{") depth--;
    if (depth === 0) return cleaned.slice(i, end + 1);
  }
  return cleaned.slice(0, end + 1);
}

export async function embed(text: string, env: Env): Promise<number[]> {
  const response = await env.AI.run("@cf/baai/bge-m3", { text: [text] });
  const data = (response as { data?: number[][] }).data;
  if (!data?.[0]) throw new Error("Embedding returned no data");
  return data[0];
}

export async function synthesizeConnections(
  newText: string,
  relatedNodes: { id: string; name: string }[],
  env: Env
): Promise<Map<string, string>> {
  if (relatedNodes.length === 0) return new Map();

  try {
    const nodeList = relatedNodes
      .map((n, i) => `[${i + 1}] ${n.name}`)
      .join("\n");

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const response = await env.AI.run("@cf/qwen/qwq-32b" as any, {
      messages: [
        {
          role: "system",
          content: `You connect ideas in a personal knowledge base. Given a NEW node and EXISTING nodes, explain briefly how each existing node connects to the new one. Return JSON only.

Format: {"connections": [{"index": 1, "synthesis": "one sentence explaining the connection"}]}

Rules:
- One sentence per connection, max 30 words
- Focus on WHY they connect, not WHAT they say
- Skip weak or forced connections — only include meaningful ones
- Write in the same language as the nodes`,
        },
        {
          role: "user",
          content: `NEW: ${newText}\n\nEXISTING:\n${nodeList}`,
        },
      ],
      max_tokens: 2048,
    });

    const raw = extractAiText(response);
    const cleaned = cleanJsonResponse(raw);
    const parsed = JSON.parse(cleaned) as {
      connections?: { index: number; synthesis: string }[];
    };

    const result = new Map<string, string>();
    for (const conn of parsed.connections ?? []) {
      const node = relatedNodes[conn.index - 1];
      if (node) result.set(node.id, conn.synthesis);
    }
    return result;
  } catch (e) {
    console.error("synthesizeConnections failed:", e);
    return new Map();
  }
}
