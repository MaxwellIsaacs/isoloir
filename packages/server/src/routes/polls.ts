import type { Hono } from 'hono';
import { CreatePollRequest, JoinRequest } from '@sealed/protocol/core';
import type { Ctx } from '../context.js';
import { limit, limitByPoll, readJson } from '../middleware/index.js';
import { adminView, createPoll, joinPoll, readPoll } from '../services/polls/index.js';

function bearer(header: string | undefined): string | undefined {
  const m = /^Bearer ([^\s]+)$/i.exec(header ?? '');
  return m?.[1];
}

export function register(app: Hono, ctx: Ctx): void {
  app.post('/api/polls', limit('create'), async (c) => {
    const req = await readJson(c, CreatePollRequest);
    return c.json(await createPoll(ctx, req), 201);
  });

  app.get('/api/polls/:id', (c) => c.json(readPoll(ctx, c.req.param('id'))));

  app.post('/api/polls/:id/join', limitByPoll('join'), async (c) => {
    const id = c.req.param('id');
    const req = await readJson(c, JoinRequest);
    return c.json(await joinPoll(ctx, id, req), 201);
  });

  app.get('/api/polls/:id/admin', limit('admin'), (c) => {
    c.header('Cache-Control', 'no-store');
    return c.json(adminView(ctx, c.req.param('id'), bearer(c.req.header('authorization'))));
  });
}
