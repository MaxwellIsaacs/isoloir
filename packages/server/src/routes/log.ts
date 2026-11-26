import type { Hono } from 'hono';
import { SERVER_LOG_ID } from '@sealed/protocol/log';
import type { Ctx } from '../context.js';
import { logPage } from '../services/log/page.js';

export function register(app: Hono, ctx: Ctx): void {
  app.get('/api/log', (c) => logPage(c, ctx, SERVER_LOG_ID));
}
