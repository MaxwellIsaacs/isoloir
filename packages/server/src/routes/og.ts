import type { Hono } from 'hono';
import { SealedError } from '@sealed/protocol/core';
import type { Ctx } from '../context.js';
import { HttpError, limit } from '../middleware/index.js';
import { rendererFor, type OgImage } from '../og/render.js';
import { SITE_IMAGE_LINE } from '../og/site-meta.js';
import { pollImage } from '../og/state.js';
import { requirePoll } from '../services/polls/index.js';

function respond(c: { req: { header(n: string): string | undefined } }, image: OgImage): Response {
  const headers = {
    'Content-Type': 'image/png',
    'Cache-Control': 'public, max-age=300',
    ETag: image.etag,
  };
  const inm = c.req.header('if-none-match');
  if (inm && inm.split(',').some((t) => t.trim() === image.etag || t.trim() === `W/${image.etag}`)) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(new Uint8Array(image.png), { status: 200, headers });
}

const unavailable = (): never => {
  throw new HttpError(503, 'image_unavailable', 'The share image is not available right now.');
};

export function register(app: Hono, ctx: Ctx): void {
  const renderer = rendererFor(ctx);

  app.get('/og/site.png', limit('read'), async (c) => {
    const image = await renderer.render({ key: 'site', question: SITE_IMAGE_LINE, label: 'SEALED POLL' });
    return image ? respond(c, image) : unavailable();
  });

  app.get('/og/p/:file', limit('read'), async (c) => {
    const m = /^([^/]+)\.png$/.exec(c.req.param('file'));
    if (!m) throw new SealedError('not_found', 'No such image.');
    const view = requirePoll(ctx, m[1] as string);
    const input = pollImage(view);
    const image = await renderer.render({ ...input, key: `${view.pollId}|${view.status}|${input.label}` });
    return image ? respond(c, image) : unavailable();
  });
}
