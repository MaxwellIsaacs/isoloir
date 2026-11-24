export type LimitResult = { ok: true } | { ok: false; retryAfterSeconds: number };

export interface Limiter {
  check(bucket: string, key: string, limit: number, windowMs: number): LimitResult;
  /** Serialisable copy of the internal state, for tests. */
  snapshot(): Array<[string, number[]]>;
  size(): number;
}

export const MAX_KEYS = 50_000;

/** Sliding-window log limiter, in memory only. Oldest key is evicted past MAX_KEYS. */
export function createLimiter(opts: { now?: () => number; maxKeys?: number } = {}): Limiter {
  const now = opts.now ?? Date.now;
  const maxKeys = opts.maxKeys ?? MAX_KEYS;
  const hits = new Map<string, number[]>();

  return {
    check(bucket, key, limit, windowMs) {
      const t = now();
      const id = `${bucket}\u0000${key}`;
      const prior = hits.get(id);
      const live = prior ? prior.filter((h) => h > t - windowMs) : [];
      if (live.length >= limit) {
        // Refused requests are not recorded.
        if (prior) {
          hits.delete(id);
          hits.set(id, live);
        }
        const oldest = live[0] ?? t;
        return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil((oldest + windowMs - t) / 1000)) };
      }
      live.push(t);
      hits.delete(id);
      hits.set(id, live);
      while (hits.size > maxKeys) {
        const oldestKey = hits.keys().next().value;
        if (oldestKey === undefined) break;
        hits.delete(oldestKey);
      }
      return { ok: true };
    },
    snapshot: () => [...hits.entries()].map(([k, v]) => [k, [...v]]),
    size: () => hits.size,
  };
}
