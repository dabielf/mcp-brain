import { useState, useEffect } from "react";

// Global reactive store — data survives component unmounts / route changes
const snapshots = new Map<string, unknown>();
const subs = new Map<string, Set<() => void>>();

function subscribe(key: string, cb: () => void): () => void {
  if (!subs.has(key)) subs.set(key, new Set());
  subs.get(key)!.add(cb);
  return () => { subs.get(key)?.delete(cb); };
}

export function setQueryData<T>(key: string, data: T) {
  snapshots.set(key, data);
  subs.get(key)?.forEach((fn) => fn());
}

export function getQueryData<T>(key: string): T | undefined {
  return snapshots.get(key) as T | undefined;
}

export function invalidateQueries(pattern?: string) {
  if (!pattern) {
    snapshots.clear();
    for (const listeners of subs.values()) listeners.forEach((fn) => fn());
    return;
  }
  // Normalize: api cache uses paths like "/nodes?...", store uses "nodes:action"
  const normalized = pattern.replace(/^\//, "").split(/[?/]/)[0];
  for (const key of [...snapshots.keys()]) {
    if (key.startsWith(normalized) || key.includes(normalized)) {
      snapshots.delete(key);
      subs.get(key)?.forEach((fn) => fn());
    }
  }
}

/**
 * useQuery — global cached data fetching hook.
 *
 * On first mount: fetches data, stores globally.
 * On re-mount (navigation back): initializes from global store → zero loading flash.
 * When key is invalidated: auto-refetches.
 */
export function useQuery<T>(
  key: string,
  fetcher: () => Promise<T>,
): { data: T | null; loading: boolean; refetch: () => void } {
  const [data, setData] = useState<T | null>(
    () => (snapshots.get(key) as T) ?? null,
  );
  const [loading, setLoading] = useState(!snapshots.has(key));

  useEffect(() => {
    // Sync from store on key change (might already have data)
    const existing = snapshots.get(key) as T | undefined;
    if (existing !== undefined) {
      setData(existing);
      setLoading(false);
    } else {
      setLoading(true);
    }

    // Subscribe — handles invalidation + updates from other components
    const unsub = subscribe(key, () => {
      const val = snapshots.get(key) as T | undefined;
      if (val !== undefined) {
        setData(val);
        setLoading(false);
      } else {
        // Key was invalidated — refetch in background, keep stale data visible
        fetcher()
          .then((d) => setQueryData(key, d))
          .catch(() => {});
      }
    });

    // Fetch (goes through cache layer — instant if cached)
    fetcher()
      .then((d) => setQueryData(key, d))
      .catch(() => setLoading(false));

    return unsub;
  }, [key]);

  const refetch = () => {
    fetcher()
      .then((d) => setQueryData(key, d))
      .catch(() => {});
  };

  return { data, loading, refetch };
}
