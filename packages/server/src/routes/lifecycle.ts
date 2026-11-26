import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { SealedError } from '@sealed/protocol/core';
import type { Ctx } from '../context.js';
import { limit, readJson } from '../middleware/index.js';
import { closePoll, start as startScheduler, unsealPoll } from '../services/lifecycle/index.js';

const CloseBody = z.strictObject({ seal_sk: z.string().min(1).max(100).optional() });
const UnsealBody = z.strictObject({ seal_sk: z.string().min(1).max(100) });

function bearer(c: Context): string | undefined {
  const h = c.req.header('authorization') ?? '';
  const m = /^Bearer (\S+)$/.exec(h);
  return m?.[1];
}

function requireAdmin(ctx: Ctx, c: Context): string {
  const id = c.req.param('id') ?? '';
  if (!ctx.ledger.isAdmin(id, bearer(c))) throw new SealedError('unauthorized', 'The admin token is missing or wrong.');
  return id;
}

function answer(ctx: Ctx, c: Context, pollId: string, status: string) {
  const head = ctx.store.getHead(pollId);
  return c.json({ status, checkpoint: head?.checkpoint ?? null });
}

export function register(app: Hono, ctx: Ctx): void {
  app.post('/api/polls/:id/close', limit('admin'), async (c) => {
    const id = requireAdmin(ctx, c);
    const text = await c.req.raw.clone().text();
    const body = text.trim() === '' ? {} : await readJson(c, CloseBody);
    const view = await closePoll(ctx, id, 'organiser', body.seal_sk);
    return answer(ctx, c, id, view.status);
  });

  app.post('/api/polls/:id/unseal', limit('admin'), async (c) => {
    const id = requireAdmin(ctx, c);
    const body = await readJson(c, UnsealBody);
    const view = await unsealPoll(ctx, id, body.seal_sk);
    return answer(ctx, c, id, view.status);
  });
}

let stops: (() => void)[] = [];

export async function start(ctx: Ctx): Promise<void> {
  stops.push(await startScheduler(ctx));
}

export function stop(): void {
  const all = stops;
  stops = [];
  for (const s of all) s();
}
