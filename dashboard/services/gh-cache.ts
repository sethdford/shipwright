/** A 30-second cache for `gh` lookups made by dashboard requests. */
export function createGhCache(): <T>(key: string, fn: () => T) => T {
  const cache = new Map<string, { data: unknown; ts: number }>();
  const ttlMs = 30_000;
  return <T>(key: string, fn: () => T): T => {
    const now = Date.now();
    const cached = cache.get(key);
    if (cached && now - cached.ts < ttlMs) return cached.data as T;
    if (cache.size > 50) {
      for (const [k, v] of cache) if (now - v.ts > ttlMs) cache.delete(k);
    }
    const data = fn();
    cache.set(key, { data, ts: now });
    return data;
  };
}
