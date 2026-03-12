const BASE = "/api";

class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...options.headers,
    },
    credentials: "same-origin",
  });

  if (res.status === 401) {
    window.location.href = "/login";
    throw new ApiError(401, "Unauthorized");
  }

  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(res.status, (body as Record<string, string>).error || res.statusText);
  }

  return res.json();
}

export const api = {
  auth: {
    login: (apiKey: string) =>
      request<{ ok: boolean }>("/auth/login", {
        method: "POST",
        body: JSON.stringify({ api_key: apiKey }),
      }),
    logout: () => request<{ ok: boolean }>("/auth/logout", { method: "POST" }),
  },
  nodes: {
    search: (params: Record<string, string>) =>
      request<{ results: Node[] }>(`/nodes?${new URLSearchParams(params)}`),
    get: (id: string) => request<NodeDetail>(`/nodes/${id}`),
    create: (data: { type: string; metadata: Record<string, unknown>; tags?: string[] }) =>
      request<Node>("/nodes", { method: "POST", body: JSON.stringify(data) }),
    update: (id: string, data: { metadata?: Record<string, unknown>; tags?: string[] }) =>
      request<{ ok: true; id: string; metadata: Record<string, unknown>; tags: string[] }>(`/nodes/${id}`, {
        method: "PATCH",
        body: JSON.stringify(data),
      }),
    delete: (id: string) => request<{ ok: boolean }>(`/nodes/${id}`, { method: "DELETE" }),
    batch: (data: { node_ids: string[]; add_tags?: string[]; remove_tags?: string[] }) =>
      request<unknown>("/nodes/batch", { method: "POST", body: JSON.stringify(data) }),
  },
  graph: {
    connections: (id: string, limit = 20) =>
      request<{ node_id: string; connections: Connection[] }>(`/connections/${id}?limit=${limit}`),
    data: (id: string, depth = 2, limit = 50) =>
      request<GraphData>(`/graph/${id}?depth=${depth}&limit=${limit}`),
  },
  types: {
    list: () => request<NodeType[]>("/types"),
  },
  tags: {
    list: (kind?: string) =>
      request<{ tags: Tag[] }>(`/tags${kind ? `?kind=${kind}` : ""}`),
  },
  stats: () => request<Stats>("/stats"),
  forgotten: (limit = 10) => request<{ results: ForgottenNode[] }>(`/forgotten?limit=${limit}`),
  pipeline: {
    trigger: () => request<unknown>("/consolidation/trigger", { method: "POST" }),
    history: () => request<{ runs: PipelineRun[] }>("/pipeline/history"),
  },
  projects: {
    stats: () => request<{ projects: ProjectStats[] }>("/projects/stats"),
  },
  settings: {
    get: () => request<Settings>("/settings"),
    set: (key: string, value: unknown) =>
      request<{ ok: boolean }>("/settings", {
        method: "PATCH",
        body: JSON.stringify({ key, value }),
      }),
  },
};

// Types
export type Node = {
  id: string;
  type: string;
  metadata: Record<string, unknown>;
  tags: string[];
  created_at: string;
  score: number;
  access_count: number;
  last_accessed: string | null;
  importance: number | null;
  links: { id: string; type: string; label: string | null; summary: string; score: number }[];
};

export type NodeDetail = {
  id: string;
  type: string;
  metadata: Record<string, unknown>;
  tags: string[];
  created_at: string;
  access_count: number;
  last_accessed: string | null;
  importance: number | null;
  links: { node_id: string; label: string | null; metadata: Record<string, unknown> }[];
};

export type Connection = {
  id: string;
  type: string;
  label: string | null;
  summary: string;
  score: number;
};

export type GraphData = {
  nodes: { id: string; type: string; label: string; importance: number | null }[];
  edges: { source: string; target: string; score: number }[];
};

export type NodeType = {
  name: string;
  description: string;
  schema: Record<string, unknown>;
  created_at: string;
};

export type Tag = { name: string; kind: string; node_count: number };

export type Stats = {
  total_nodes: number;
  nodes_by_type: Record<string, number>;
  status_breakdown: Record<string, Record<string, number>>;
  total_links: number;
  total_tags: number;
};

export type ForgottenNode = {
  id: string;
  type: string;
  metadata: Record<string, unknown>;
  tags: string[];
  created_at: string;
  access_count: number;
  last_accessed: string | null;
};

export type PipelineRun = {
  timestamp: string;
  skipped: boolean;
  step1?: { scored: number };
  step2a?: { insights_created: number };
  step2b?: { anchors_consolidated: string[] };
  ms: number;
};

export type ProjectStats = {
  id: string;
  name: string;
  status: string;
  importance: number | null;
  node_count: number;
  pending_actions: number;
};

export type Settings = {
  timezone: string | null;
  ai_provider: string | null;
};

export { ApiError };
