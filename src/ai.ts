import { getSetting } from "./settings.js";
import type { Env } from "./env.js";
import type { Database } from "./database.js";

type LLMMessage = { role: "system" | "user"; content: string };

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

export async function callLLM(
  messages: LLMMessage[],
  maxTokens: number,
  env: Env,
  db: Database
): Promise<string> {
  const provider = (await getSetting<string>("ai_provider", db, env)) ?? "workers-ai";
  if (provider === "gemini") {
    return callGemini(messages, maxTokens, env);
  }
  return callWorkersAI(messages, maxTokens, env);
}

async function callWorkersAI(messages: LLMMessage[], maxTokens: number, env: Env): Promise<string> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const response = await env.AI.run("@cf/qwen/qwq-32b" as any, {
    messages,
    max_tokens: maxTokens,
  });
  return extractAiText(response);
}

async function callGemini(messages: LLMMessage[], maxTokens: number, env: Env): Promise<string> {
  if (!env.GEMINI_API_KEY) {
    throw new Error("GEMINI_API_KEY not configured. Set it via `wrangler secret put GEMINI_API_KEY`.");
  }

  const systemInstruction = messages.find(m => m.role === "system");
  const contents = messages
    .filter(m => m.role !== "system")
    .map(m => ({ role: m.role === "user" ? "user" : "model", parts: [{ text: m.content }] }));

  const body: Record<string, unknown> = {
    contents,
    generationConfig: { maxOutputTokens: maxTokens },
  };
  if (systemInstruction) {
    body.systemInstruction = { parts: [{ text: systemInstruction.content }] };
  }

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite-preview:generateContent?key=${env.GEMINI_API_KEY}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }
  );

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Gemini API error ${res.status}: ${err}`);
  }

  const data = (await res.json()) as {
    candidates?: { content?: { parts?: { text?: string }[] } }[];
  };
  const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) throw new Error("Gemini returned no content");
  return text;
}

export async function callLLMForDedup(
  messages: LLMMessage[],
  maxTokens: number,
  env: Env,
  db: Database
): Promise<string> {
  const provider = (await getSetting<string>("ai_provider", db, env)) ?? "workers-ai";
  if (provider === "gemini") {
    return callGemini(messages, maxTokens, env);
  }
  // Workers AI: use GPT-OSS-20B for dedup (lighter than QWQ-32B)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const response = await env.AI.run("@cf/openai/gpt-oss-20b" as any, {
    messages,
    max_tokens: maxTokens,
  });
  return extractAiText(response);
}
