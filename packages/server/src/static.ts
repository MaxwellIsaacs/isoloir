import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import type { Hono } from 'hono';
import { isPollId } from '@sealed/protocol/core';
// Types only: the tally module is loaded on demand (see resultsSentence), so a server that never
// renders an unsealed results page never loads it.
import type { Question, Tally, TallyQuestion } from '@sealed/protocol/tally';
import type { Ctx, PollView } from './context.js';
import { COMPRESSIBLE, CompressedCache, compress, pickEncoding } from './compress.js';
import { rewriteHead, truncate, type HeadMeta } from './og/head.js';
import { VOTE_ENTRY, closureOf, manifestReader, withPreloads } from './preload.js';
import { rendererFor } from './og/render.js';
import { GENERIC_META, POLL_DESCRIPTION_OPEN, POLL_DESCRIPTION_SEALED, SITE_META } from './og/site-meta.js';
import { resultsOpen } from './og/state.js';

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

async function readIfFile(path: string): Promise<{ body: Buffer; version: string } | null> {
  try {
    const s = await stat(path);
    if (!s.isFile()) return null;
    return { body: await readFile(path), version: `${s.mtimeMs}:${s.size}` };
  } catch {
    return null;
  }
}

/** The vote page is /p/:id with nothing after the id. */
const isVotePath = (pathname: string): boolean => /^\/p\/[^/]+\/?$/.test(pathname);

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** The configured origin, else the request's own origin if it is a loopback host, else null. */
export function originFor(ctx: Ctx, host: string | undefined): string | null {
  if (ctx.config.publicOrigin) return ctx.config.publicOrigin;
  if (!host) return null;
  try {
    const u = new URL(`http://${host}`);
    if (u.username || u.password || u.pathname !== '/' || !LOOPBACK.has(u.hostname)) return null;
    return u.origin;
  } catch {
    return null;
  }
}

function sealedSentence(view: PollView): string {
  const n = view.ballotCount;
  return `${n} ${n === 1 ? 'ballot is' : 'ballots are'} sealed until the poll closes.`;
}

/** The sentence about question 1 from the logged tally, or the plain line when there is none. */
async function resultsSentence(ctx: Ctx, view: PollView): Promise<string> {
  if (view.status === 'unsealed') {
    const head = ctx.store.getHead(view.pollId);
    const q = view.def.questions[0];
    if (head && q) {
      const tail = ctx.store.getEntries(view.pollId, Math.max(0, head.size - 3), 3);
      for (const e of tail.reverse()) {
        if (e.type !== 'tally') continue;
        const tq = (e.body as unknown as Tally).questions?.[0] as TallyQuestion | undefined;
        if (tq) {
          const { describeResult } = await import('@sealed/protocol/tally');
          return describeResult(q as Question, tq).sentence;
        }
      }
    }
    return POLL_DESCRIPTION_OPEN;
  }
  if (view.def.results === 'live') return POLL_DESCRIPTION_OPEN;
  if (view.status === 'closed') return 'Voting is closed. The count opens when the organiser unseals the poll.';
  return sealedSentence(view);
}

type Page = { meta: Omit<HeadMeta, 'image'>; image: 'poll' | 'site' | null; pollId?: string };

async function pageFor(ctx: Ctx, pathname: string): Promise<Page> {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  const site = SITE_META[path];
  if (site) return { meta: { ...site, noindex: false }, image: 'site' };
  const m = /^\/p\/([^/]+)(?:\/(results|manage|verify))?$/.exec(path);
  if (!m) return { meta: { ...GENERIC_META, noindex: true }, image: 'site' };
  const id = m[1] as string;
  const sub = m[2];
  if (sub === 'manage') {
    return { meta: { title: 'Manage an Isoloir poll', description: 'A private page for the person who made the poll.', noindex: true }, image: 'site' };
  }
  if (sub === 'verify') {
    return { meta: { title: 'Check an Isoloir receipt', description: 'Check that a ballot is in the log, or recount the poll.', noindex: true }, image: 'site' };
  }
  const view = isPollId(id) ? ctx.ledger.poll(id) : null;
  if (!view) return { meta: { ...GENERIC_META, noindex: true }, image: 'site' };
  const question = truncate(view.def.questions[0]?.prompt ?? '', 90);
  if (sub === 'results') {
    return { meta: { title: truncate(`Results: ${question}`, 90), description: await resultsSentence(ctx, view), noindex: true }, image: 'poll', pollId: id };
  }
  return {
    meta: { title: question || 'Isoloir poll', description: resultsOpen(view) ? POLL_DESCRIPTION_OPEN : POLL_DESCRIPTION_SEALED, noindex: true },
    image: 'poll',
    pollId: id,
  };
}

/** Serves the built web app with an SPA fallback to index.html. Mount it last. */
export function mountStatic(app: Hono, ctx: Ctx): void {
  const root = normalize(ctx.config.webDir);
  const renderer = rendererFor(ctx);
  const manifest = manifestReader(root);
  const compressed = new CompressedCache();
  let template: { mtimeMs: number; html: string } | null = null;

  /** The built index.html, read once and again only if the file changes. */
  async function shell(): Promise<string | null> {
    const path = join(root, 'index.html');
    try {
      const st = await stat(path);
      if (!st.isFile()) return null;
      if (!template || template.mtimeMs !== st.mtimeMs) template = { mtimeMs: st.mtimeMs, html: await readFile(path, 'utf8') };
      return template.html;
    } catch {
      return null;
    }
  }

  async function page(pathname: string, host: string | undefined): Promise<string | null> {
    const html = await shell();
    if (html === null) return null;
    const p = await pageFor(ctx, pathname);
    const origin = originFor(ctx, host);
    let image: string | undefined;
    if (origin && p.image && (await renderer.available())) {
      image = p.image === 'poll' ? `${origin}/og/p/${p.pollId}.png` : `${origin}/og/site.png`;
    }
    let out = rewriteHead(html, { ...p.meta, image });
    if (isVotePath(pathname)) {
      const m = await manifest();
      if (m) out = withPreloads(out, closureOf(m, VOTE_ENTRY));
    }
    return out;
  }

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
    const found = pathname.endsWith('/') ? null : await readIfFile(file);
    let body: Uint8Array | null = found?.body ?? null;
    let version = found?.version ?? '';
    let served = file;
    if (!body) {
      // A path that names a file (has an extension) but does not exist is a real 404.
      if (extname(pathname) !== '') return c.json({ error: { code: 'not_found', message: 'Not found.' } }, 404);
      served = join(root, 'index.html');
      const html = await page(pathname, c.req.header('host'));
      if (html === null) return c.json({ error: { code: 'not_found', message: 'The web app is not built.' } }, 404);
      body = Buffer.from(html, 'utf8');
      version = '';
    }
    const ext = extname(served);
    const hashed = pathname.startsWith('/assets/') && served === file;
    const headers: Record<string, string> = {
      'Content-Type': TYPES[ext] ?? 'application/octet-stream',
      'Cache-Control': hashed ? 'public, max-age=31536000, immutable' : ext === '.html' ? 'no-cache' : 'public, max-age=3600',
    };
    if (COMPRESSIBLE.has(ext)) {
      headers['Vary'] = 'Accept-Encoding';
      const encoding = pickEncoding(c.req.header('accept-encoding'));
      if (encoding && body.byteLength > 256) {
        const raw = body;
        // Files are compressed once per version and kept; the per-request HTML is compressed as it goes.
        body = version ? await compressed.get(served, version, encoding, () => raw) : await compress(raw, encoding);
        headers['Content-Encoding'] = encoding;
      }
    }
    headers['Content-Length'] = String(body.byteLength);
    return new Response(method === 'HEAD' ? null : new Uint8Array(body), { status: 200, headers });
  });
}
