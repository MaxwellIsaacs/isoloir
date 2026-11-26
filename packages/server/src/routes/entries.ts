import type { Hono } from 'hono';
import type { Ctx } from '../context.js';
import { HttpError } from '../middleware/errors.js';
import { logPage } from '../services/log/page.js';

export function register(app: Hono, ctx: Ctx): void {
  app.get('/api/polls/:id/entries', (c) => {
    const id = c.req.param('id');
    if (!ctx.store.getPoll(id)) throw new HttpError(404, 'not_found', 'No such poll.');
    return logPage(c, ctx, id);
  });
}
