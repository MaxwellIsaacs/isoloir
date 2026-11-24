import type { Hono } from 'hono';
import { log } from '../logger.js';

/** Throw this from a handler to answer with a JSON error body. */
export class HttpError extends Error {
  readonly code: string;
  readonly status: 400 | 401 | 403 | 404 | 405 | 409 | 410 | 413 | 415 | 422 | 429 | 500 | 503;
  constructor(status: HttpError['status'], code: string, message: string) {
    super(message);
    this.name = 'HttpError';
    this.code = code;
    this.status = status;
  }
}

function isCoded(err: unknown): err is { code: string; status: HttpError['status']; message: string } {
  if (typeof err !== 'object' || err === null) return false;
  const e = err as Record<string, unknown>;
  return typeof e.code === 'string' && typeof e.status === 'number' && e.status >= 400 && e.status < 600;
}

export function installErrorHandler(app: Hono): void {
  app.onError((err, c) => {
    if (isCoded(err)) {
      return c.json({ error: { code: err.code, message: String(err.message) } }, err.status);
    }
    log.error('unhandled error', { name: err instanceof Error ? err.name : 'unknown' });
    return c.json({ error: { code: 'internal', message: 'Something went wrong.' } }, 500);
  });
}
