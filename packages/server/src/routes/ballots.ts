import type { Hono } from 'hono';
import { Ballot, Revote } from '@sealed/protocol/core';
import type { Ctx } from '../context.js';
import { limit, readJson } from '../middleware/index.js';
import { acceptBallot, acceptRevote } from '../services/ballots/index.js';

export function register(app: Hono, ctx: Ctx): void {
  app.post('/api/polls/:id/ballots', limit('ballot'), async (c) => {
    const body = await readJson(c, Ballot);
    const receipt = await acceptBallot(ctx, c.req.param('id'), body);
    return c.json({ receipt }, 201);
  });
  app.post('/api/polls/:id/revotes', limit('ballot'), async (c) => {
    const body = await readJson(c, Revote);
    const receipt = await acceptRevote(ctx, c.req.param('id'), body);
    return c.json({ receipt }, 201);
  });
}
