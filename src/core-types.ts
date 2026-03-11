import type { TypeSchema } from "./validation.js";

export const CORE_TYPES: Record<string, { description: string; schema: TypeSchema }> = {
  action: {
    description: "Tasks, TODOs, commitments to act on",
    schema: {
      content: { type: "string", required: true, primary: true },
      priority: { type: "enum", values: ["low", "medium", "high"], default: "medium" },
      resolved: { type: "boolean", default: false },
      due_date: { type: "date" },
    },
  },
  goal: {
    description: "Objectives and intentions to work toward",
    schema: {
      content: { type: "string", required: true, primary: true },
      status: { type: "enum", values: ["active", "paused", "completed", "abandoned"], default: "active" },
      pinned_date: { type: "date" },
      target_date: { type: "date" },
    },
  },
  thought: {
    description: "Ideas, decisions, observations, insights",
    schema: {
      content: { type: "string", required: true, primary: true },
    },
  },
  person: {
    description: "People — contacts, collaborators, relationships",
    schema: {
      name: { type: "string", required: true, primary: true },
      role: { type: "string" },
      context: { type: "string" },
      is_user: { type: "boolean", default: false },
      identité: { type: "string" },
      préférences: { type: "string" },
      projets: { type: "string" },
      relations: { type: "string" },
    },
  },
  resource: {
    description: "Links, books, videos, articles — any external reference",
    schema: {
      title: { type: "string", required: true, primary: true },
      url: { type: "string" },
      resource_type: { type: "enum", values: ["link", "book", "video", "article", "podcast", "tool", "other"], default: "link" },
      author: { type: "string" },
    },
  },
  project: {
    description: "Active projects and workstreams",
    schema: {
      name: { type: "string", required: true, primary: true },
      status: { type: "enum", values: ["active", "paused", "completed", "archived"], default: "active" },
      description: { type: "string" },
    },
  },
};

export function isCoreType(name: string): boolean {
  return name in CORE_TYPES;
}
