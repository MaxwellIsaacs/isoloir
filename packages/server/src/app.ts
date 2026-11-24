// AGGREGATOR: written once by task 1.a. Nobody edits this file after 1.a (only 7.a may).
// Each route module under routes/ exports register(app, ctx) and optionally start(ctx) and stop().
// Tasks fill in their own route module and never touch this list.
import { Hono } from 'hono';
import type { Ctx } from './context.js';
import { applyMiddleware } from './middleware/index.js';
import * as health from './routes/health.js';
import * as wellknown from './routes/wellknown.js';
import * as polls from './routes/polls.js';
import * as roll from './routes/roll.js';
import * as ballots from './routes/ballots.js';
import * as lifecycle from './routes/lifecycle.js';
import * as results from './routes/results.js';
import * as events from './routes/events.js';
import * as entries from './routes/entries.js';
import * as logRoutes from './routes/log.js';
import * as og from './routes/og.js';
import { mountStatic } from './static.js';

export interface RouteModule {
  register(app: Hono, ctx: Ctx): void;
  start?(ctx: Ctx): void | Promise<void>;
  stop?(): void | Promise<void>;
}

export const routeModules: RouteModule[] = [health, wellknown, polls, roll, ballots, lifecycle, results, events, entries, logRoutes, og];

export function createApp(ctx: Ctx): Hono {
  const app = new Hono();
  applyMiddleware(app, ctx);
  for (const mod of routeModules) mod.register(app, ctx);
  app.all('/api/*', (c) => c.json({ error: { code: 'not_found', message: 'No such API path.' } }, 404));
  mountStatic(app, ctx);
  return app;
}
