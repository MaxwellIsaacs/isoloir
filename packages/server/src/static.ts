import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import type { Hono } from 'hono';
import type { Ctx } from './context.js';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.dat': 'application/octet-stream',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

async function readIfFile(path: string): Promise<Buffer | null> {
  try {
    const s = await stat(path);
    if (!s.isFile()) return null;
    return await readFile(path);
  } catch {
    return null;
  }
}

/** Serves the built web app with an SPA fallback to index.html. Mount it last. */
export function mountStatic(app: Hono, ctx: Ctx): void {
  const root = normalize(ctx.config.webDir);
  app.all('*', async (c) => {
    const method = c.req.method;
    if (method !== 'GET' && method !== 'HEAD') {
      return c.json({ error: { code: 'not_found', message: 'Not found.' } }, 404);
    }
    let pathname: string;
    try {
      pathname = decodeURIComponent(new URL(c.req.url).pathname);
    } catch {
      return c.json({ error: { code: 'bad_request', message: 'Bad path.' } }, 400);
    }
    if (pathname.startsWith('/api/') || pathname.startsWith('/.well-known/')) {
      return c.json({ error: { code: 'not_found', message: 'Not found.' } }, 404);
    }
    const file = normalize(join(root, pathname));
    if (file !== root && !file.startsWith(root + sep)) {
      return c.json({ error: { code: 'bad_request', message: 'Bad path.' } }, 400);
    }
    let body = pathname.endsWith('/') ? null : await readIfFile(file);
    let served = file;
    if (!body) {
      // A path that names a file (has an extension) but does not exist is a real 404.
      if (extname(pathname) !== '') return c.json({ error: { code: 'not_found', message: 'Not found.' } }, 404);
      served = join(root, 'index.html');
      body = await readIfFile(served);
      if (!body) return c.json({ error: { code: 'not_found', message: 'The web app is not built.' } }, 404);
    }
    const ext = extname(served);
    const hashed = pathname.startsWith('/assets/') && served === file;
    const headers: Record<string, string> = {
      'Content-Type': TYPES[ext] ?? 'application/octet-stream',
      'Cache-Control': hashed ? 'public, max-age=31536000, immutable' : ext === '.html' ? 'no-cache' : 'public, max-age=3600',
    };
    return new Response(method === 'HEAD' ? null : new Uint8Array(body), { status: 200, headers });
  });
}
