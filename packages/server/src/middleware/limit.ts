import type { MiddlewareHandler } from 'hono';
import { clientKey } from './client-key.js';
import { loadLimits, type Limits } from './limits.js';
import { createLimiter, type Limiter } from './rate-limit.js';

export type BucketName = 'create' | 'join' | 'ballot' | 'read' | 'admin';

const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;
const WINDOWS: Record<BucketName, number> = { create: HOUR, join: HOUR, ballot: HOUR, read: MINUTE, admin: HOUR };

export interface LimitOptions {
  limiter?: Limiter;
  limits?: Limits;
}

const sharedLimiter = createLimiter();

export function refusal(retryAfterSeconds: number): Response {
  return new Response(JSON.stringify({ error: { code: 'rate_limited', message: 'Too many requests. Try again later.' } }), {
    status: 429,
    headers: { 'content-type': 'application/json; charset=UTF-8', 'retry-after': String(retryAfterSeconds) },
  });
}

/** Rate limit middleware for a bucket: `app.post('/api/polls', limit('create'), handler)`. */
export function limit(bucket: BucketName, opts: LimitOptions = {}): MiddlewareHandler {
  const limiter = opts.limiter ?? sharedLimiter;
  return async (c, next) => {
    const limits = opts.limits ?? loadLimits(process.env);
    const result = limiter.check(bucket, clientKey(c), limits[bucket], WINDOWS[bucket]);
    if (!result.ok) return refusal(result.retryAfterSeconds);
    await next();
  };
}

/** Applies the global bucket, then the per-poll bucket `<bucket>:<poll id>` using the `:id` param. */
export function limitByPoll(bucket: 'join', opts: LimitOptions = {}): MiddlewareHandler {
  const limiter = opts.limiter ?? sharedLimiter;
  const global = limit(bucket, { ...opts, limiter });
  return async (c, next) =>
    global(c, async () => {
      const limits = opts.limits ?? loadLimits(process.env);
      const pollId = (c.req.param('id') ?? '').slice(0, 64);
      const result = limiter.check(`${bucket}:${pollId}`, clientKey(c), limits.joinPerPoll, WINDOWS[bucket]);
      if (!result.ok) {
        c.res = refusal(result.retryAfterSeconds);
        return;
      }
      await next();
    });
}
