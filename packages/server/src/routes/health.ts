import type { Hono } from 'hono';
import type { Ctx } from '../context.js';

/** `verifier` is "ready" only because a composed context exists, and that needs a passed self-test. */
export function register(app: Hono, ctx: Ctx): void {
  app.get('/api/health', (c) => c.json({ ok: true, verifier: ctx.verifier.state(), circuit: ctx.verifier.circuit }));
}
