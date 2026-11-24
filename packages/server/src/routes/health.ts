import type { Hono } from 'hono';
import type { Ctx } from '../context.js';

// Stub from task 1.a. The e2e fixture waits on this route.
export function register(app: Hono, _ctx: Ctx): void {
  app.get('/api/health', (c) => c.json({ ok: true, verifier: 'stub' }));
}
