import type { Hono } from 'hono';
import type { Ctx } from '../context.js';
import { readRoll } from '../services/polls/index.js';

/** The whole roll, always. No parameter picks a subset, so asking cannot reveal a voter's slot. */
export function register(app: Hono, ctx: Ctx): void {
  app.get('/api/polls/:id/roll', async (c) => {
    const roll = await readRoll(ctx, c.req.param('id'));
    c.header('Cache-Control', 'no-store');
    return c.json(roll);
  });
}
