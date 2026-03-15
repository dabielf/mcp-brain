import { invalidateQueries } from "./store";

const BASE = "/api";

class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

// --- Cache layer: memory + localStorage with stale-while-revalidate ---

type CacheEntry = { data: unknown; ts: number };
const mem = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<unknown>>();
const DEFAULT_TTL = 30_000; // 30s — fresh threshold
const STALE_TTL = 300_000; // 5min — max age for stale-while-revalidate from localStorage
const LS_PREFIX = "ob:";

// localStorage helpers — never throw
function lsRead(key: string): CacheEntry | null {
  try {
    const raw = localStorage.getItem(LS_PREFIX + key);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}

function lsWrite(key: string, entry: CacheEntry) {
  try {
    localStorage.setItem(LS_PREFIX + key, JSON.stringify(entry));
  } catch {
    // quota exceeded — evict oldest entries
    lsPrune(20);
    try { localStorage.setItem(LS_PREFIX + key, JSON.stringify(entry)); } catch {}
  }
}

function lsRemove(key: string) {
  try { localStorage.removeItem(LS_PREFIX + key); } catch {}
}

function lsPrune(keep: number) {
  try {
    const entries: [string, number][] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k?.startsWith(LS_PREFIX)) continue;
      const raw = localStorage.getItem(k);
      if (!raw) continue;
      try {
        const { ts } = JSON.parse(raw);
        entries.push([k, ts]);
      } catch { localStorage.removeItem(k); }
    }
    // sort oldest first, remove all but `keep` newest
    entries.sort((a, b) => a[1] - b[1]);
    const toRemove = entries.slice(0, Math.max(0, entries.length - keep));
    for (const [k] of toRemove) localStorage.removeItem(k);
  } catch {}
}

function cacheSet(key: string, data: unknown) {
  const entry: CacheEntry = { data, ts: Date.now() };
  mem.set(key, entry);
  lsWrite(key, entry);
}

function seed(key: string, data: unknown, _ttl = DEFAULT_TTL) {
  cacheSet(key, data);
}

function invalidate(pattern?: string) {
  // Propagate to global reactive store
  invalidateQueries(pattern);

  if (!pattern) {
    mem.clear();
    // clear all ob: keys from localStorage
    try {
      const keys: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k?.startsWith(LS_PREFIX)) keys.push(k);
      }
      for (const k of keys) localStorage.removeItem(k);
    } catch {}
    return;
  }
  for (const key of mem.keys()) {
    if (key.startsWith(pattern) || key.includes(pattern)) {
      mem.delete(key);
      lsRemove(key);
    }
  }
  // also scan localStorage for keys not in memory (e.g. after page reload)
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k?.startsWith(LS_PREFIX)) continue;
      const apiPath = k.slice(LS_PREFIX.length);
      if (apiPath.startsWith(pattern) || apiPath.includes(pattern)) keys.push(k);
    }
    for (const k of keys) localStorage.removeItem(k);
  } catch {}
}

// Seed individual node caches from list results
function seedNodesFromList(nodes: Node[]) {
  for (const n of nodes) {
    const detail: NodeDetail = {
      id: n.id, type: n.type, metadata: n.metadata, tags: n.tags,
      created_at: n.created_at, access_count: n.access_count,
      last_accessed: n.last_accessed, importance: n.importance,
      links: [],
    };
    seed(`/nodes/${n.id}`, detail);
  }
}

// --- Request helpers ---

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

// Fetch from network, store in both caches
function fetchAndStore<T>(path: string): Promise<T> {
  const pending = inflight.get(path);
  if (pending) return pending as Promise<T>;

  const p = request<T>(path)
    .then((data) => {
      cacheSet(path, data);
      inflight.delete(path);
      return data;
    })
    .catch((err) => {
      inflight.delete(path);
      throw err;
    });

  inflight.set(path, p);
  return p;
}

// Cached GET with stale-while-revalidate from localStorage
function cachedGet<T>(path: string, ttl = DEFAULT_TTL): Promise<T> {
  // 1. Memory cache — fresh hit
  const memHit = mem.get(path);
  if (memHit && Date.now() - memHit.ts < ttl) {
    return Promise.resolve(memHit.data as T);
  }

  // 2. In-flight dedup
  const pending = inflight.get(path);
  if (pending) return pending as Promise<T>;

  // 3. localStorage — stale-while-revalidate
  const stored = memHit || lsRead(path); // memHit might exist but be past TTL
  if (stored && Date.now() - stored.ts < STALE_TTL) {
    // Serve stale data now, refresh in background
    mem.set(path, stored);
    fetchAndStore<T>(path); // fire-and-forget revalidate
    return Promise.resolve(stored.data as T);
  }

  // 4. Cold fetch
  return fetchAndStore<T>(path);
}

// Mutating request — invalidates related caches in both layers
async function mutate<T>(
  path: string,
  options: RequestInit,
  invalidatePatterns: string[],
): Promise<T> {
  const result = await request<T>(path, options);
  for (const p of invalidatePatterns) invalidate(p);
  return result;
}

// --- Public API ---

export const api = {
  auth: {
    login: (apiKey: string) =>
      request<{ ok: boolean }>("/auth/login", {
        method: "POST",
        body: JSON.stringify({ api_key: apiKey }),
      }),
    logout: () => {
      invalidate(); // clear everything on logout
      return request<{ ok: boolean }>("/auth/logout", { method: "POST" });
    },
  },
  nodes: {
    search: (params: Record<string, string>) =>
      cachedGet<{ results: Node[] }>(`/nodes?${new URLSearchParams(params)}`).then((res) => {
        seedNodesFromList(res.results);
        return res;
      }),
    get: (id: string) => cachedGet<NodeDetail>(`/nodes/${id}`, 60_000),
    create: (data: { type: string; metadata: Record<string, unknown>; tags?: string[] }) =>
      mutate<Node>("/nodes", { method: "POST", body: JSON.stringify(data) }, ["/nodes"]),
    update: (id: string, data: { metadata?: Record<string, unknown>; tags?: string[] }) =>
      mutate<{ ok: true; id: string; metadata: Record<string, unknown>; tags: string[] }>(
        `/nodes/${id}`,
        { method: "PATCH", body: JSON.stringify(data) },
        [`/nodes/${id}`, "/nodes?", "/connections/", "/projects/stats"],
      ),
    delete: (id: string) =>
      mutate<{ ok: boolean }>(
        `/nodes/${id}`,
        { method: "DELETE" },
        [`/nodes/${id}`, "/nodes?", "/connections/", "/stats", "/projects/stats"],
      ),
    batch: (data: { node_ids: string[]; add_tags?: string[]; remove_tags?: string[] }) =>
      mutate<unknown>("/nodes/batch", { method: "POST", body: JSON.stringify(data) }, ["/nodes"]),
  },
  graph: {
    connections: (id: string, limit = 20) =>
      cachedGet<{ node_id: string; connections: Connection[] }>(`/connections/${id}?limit=${limit}`),
    data: (id: string, depth = 2, limit = 50) =>
      cachedGet<GraphData>(`/graph/${id}?depth=${depth}&limit=${limit}`),
  },
  types: {
    list: () => cachedGet<NodeType[]>("/types", 120_000),
  },
  tags: {
    list: (kind?: string) =>
      cachedGet<{ tags: Tag[] }>(`/tags${kind ? `?kind=${kind}` : ""}`, 60_000),
  },
  stats: () => cachedGet<Stats>("/stats", 60_000),
  forgotten: (limit = 10) =>
    cachedGet<{ results: ForgottenNode[] }>(`/forgotten?limit=${limit}`).then((res) => {
      // Seed individual node caches from forgotten results
      for (const n of res.results) {
        seed(`/nodes/${n.id}`, {
          id: n.id, type: n.type, metadata: n.metadata, tags: n.tags,
          created_at: n.created_at, access_count: n.access_count,
          last_accessed: n.last_accessed, importance: null, links: [],
        } satisfies NodeDetail, 60_000);
      }
      return res;
    }),
  pipeline: {
    trigger: () =>
      mutate<unknown>("/consolidation/trigger", { method: "POST" }, ["/stats", "/pipeline/history", "/forgotten"]),
    history: () => cachedGet<{ runs: PipelineRun[] }>("/pipeline/history"),
  },
  projects: {
    stats: () => cachedGet<{ projects: ProjectStats[] }>("/projects/stats", 60_000),
  },
  settings: {
    get: () => cachedGet<Settings>("/settings", 120_000),
    set: (key: string, value: unknown) =>
      mutate<{ ok: boolean }>(
        "/settings",
        { method: "PATCH", body: JSON.stringify({ key, value }) },
        ["/settings"],
      ),
  },
  playbooks: {
    list: () => cachedGet<{ playbooks: PlaybookSummary[] }>("/playbooks", 60_000),
    get: (name: string) => cachedGet<Playbook>(`/playbooks/${encodeURIComponent(name)}`, 60_000),
    create: (data: { name: string; description: string; content: string }) =>
      mutate<{ ok: true; name: string }>("/playbooks", { method: "POST", body: JSON.stringify(data) }, ["/playbooks"]),
    update: (name: string, data: { description?: string; content?: string }) =>
      mutate<{ ok: true; name: string }>(
        `/playbooks/${encodeURIComponent(name)}`,
        { method: "PATCH", body: JSON.stringify(data) },
        ["/playbooks", `/playbooks/${encodeURIComponent(name)}`],
      ),
    delete: (name: string) =>
      mutate<{ ok: true }>(
        `/playbooks/${encodeURIComponent(name)}`,
        { method: "DELETE" },
        ["/playbooks"],
      ),
  },
  contexts: {
    list: () => cachedGet<ContextSummary[]>("/contexts", 60_000),
    get: (name: string) => cachedGet<ContextDetail>(`/contexts/${encodeURIComponent(name)}`, 60_000),
    create: (data: { name: string; contextType?: string; content: string; metadata?: Record<string, unknown>; pinned?: boolean }) =>
      mutate<{ name: string; created: boolean }>("/contexts", { method: "POST", body: JSON.stringify(data) }, ["/contexts"]),
    update: (name: string, data: { content?: string; metadata?: Record<string, unknown>; pinned?: boolean; pendingUpdates?: unknown[] | null }) =>
      mutate<{ name: string; updated: boolean }>(
        `/contexts/${encodeURIComponent(name)}`,
        { method: "PATCH", body: JSON.stringify(data) },
        ["/contexts", `/contexts/${encodeURIComponent(name)}`],
      ),
    delete: (name: string) =>
      mutate<{ name: string; deleted: boolean }>(
        `/contexts/${encodeURIComponent(name)}`,
        { method: "DELETE" },
        ["/contexts"],
      ),
  },
  cache: { invalidate },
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

export type PlaybookSummary = {
  name: string;
  description: string;
  updated_at: string;
};

export type Playbook = {
  name: string;
  content: string;
};

export type ContextSummary = {
  name: string;
  contextType: string;
  content: string;
  metadata: Record<string, unknown>;
  pinned: boolean;
  lastTouched: string;
  createdAt: string;
};

export type ContextDetail = {
  name: string;
  contextType: string;
  content: string;
  metadata: Record<string, unknown>;
  pinned: boolean;
  pendingUpdates: unknown[] | null;
  lastTouched: string;
  createdAt: string;
  updatedAt: string;
};

export { ApiError };
