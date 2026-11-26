import type { Context } from 'hono';
import type { Checkpoint, LogEntry } from '@sealed/protocol/core';
import type { Ctx } from '../../context.js';
import { HttpError } from '../../middleware/errors.js';

export const DEFAULT_LIMIT = 100;
export const MAX_LIMIT = 500;

function intParam(raw: string | undefined, name: string, dflt: number, min: number, max: number, clamp: boolean): number {
  if (raw === undefined) return dflt;
  if (!/^\d{1,9}$/.test(raw)) throw new HttpError(400, 'bad_request', `${name} must be a whole number.`);
  const n = Number(raw);
  if (n < min) throw new HttpError(400, 'bad_request', `${name} is out of range.`);
  if (n > max) {
    if (clamp) return max;
    throw new HttpError(400, 'bad_request', `${name} is out of range.`);
  }
  return n;
}

export function parsePaging(c: Context): { from: number; limit: number } {
  return {
    from: intParam(c.req.query('from'), 'from', 0, 0, 999_999_999, false),
    limit: intParam(c.req.query('limit'), 'limit', DEFAULT_LIMIT, 1, MAX_LIMIT, true),
  };
}

function matches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  if (header.trim() === '*') return true;
  return header.split(',').some((t) => t.trim().replace(/^W\//, '') === etag);
}

/** One page of a log with the latest checkpoint. Throws not_found when the log has no head. */
export function logPage(c: Context, ctx: Ctx, logId: string): Response {
  const { from, limit } = parsePaging(c);
  const head = ctx.store.getHead(logId);
  if (!head) throw new HttpError(404, 'not_found', 'No such log.');
  const etag = `"${head.head}"`;
  const headers = { ETag: etag, 'Cache-Control': 'no-cache' };
  if (matches(c.req.header('if-none-match'), etag)) return new Response(null, { status: 304, headers });
  const entries: LogEntry[] = ctx.store.getEntries(logId, from, limit);
  const checkpoint: Checkpoint = head.checkpoint;
  return c.json({ entries, checkpoint }, 200, headers);
}
