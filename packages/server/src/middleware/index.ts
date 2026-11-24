import type { Hono } from 'hono';
import type { Ctx } from '../context.js';

// Stub from task 1.a. Task 2.f owns this directory and adds CSP, rate limits and the rest.
export function applyMiddleware(app: Hono, _ctx: Ctx): void {
  app.use('*', async (c, next) => {
    await next();
    c.header('Cross-Origin-Opener-Policy', 'same-origin');
    c.header('Cross-Origin-Embedder-Policy', 'require-corp');
    c.header('Cross-Origin-Resource-Policy', 'same-origin');
  });
}
