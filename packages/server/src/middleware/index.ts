import type { Hono } from 'hono';
import type { Ctx } from '../context.js';
import { bodyGuard } from './body.js';
import { installErrorHandler } from './errors.js';
import { securityHeaders } from './headers.js';
import { limit } from './limit.js';
import { loadLimits } from './limits.js';

export { HttpError } from './errors.js';
export { readJson } from './body.js';
export { limit, limitByPoll } from './limit.js';
export { loadLimits } from './limits.js';

/** Order matters: headers wrap everything, then the body guard, then the read limit. */
export function applyMiddleware(app: Hono, _ctx: Ctx): void {
  loadLimits(process.env); // fail at startup on a bad SEALED_LIMIT_* value
  installErrorHandler(app);
  app.use('*', securityHeaders());
  app.use('*', bodyGuard());
  app.get('/api/*', limit('read'));
}
