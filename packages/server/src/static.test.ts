import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// `npm test` runs before the build: map the package entry points to their sources.
vi.mock('@sealed/protocol/core', () => import('../../protocol/src/core/index.js'));
vi.mock('@sealed/protocol/crypto', () => import('../../protocol/src/crypto/index.js'));
vi.mock('@sealed/protocol/log', () => import('../../protocol/src/log/index.js'));
vi.mock('@sealed/protocol/tally', () => import('../../protocol/src/tally/index.js'));
vi.mock('@sealed/protocol/testing', () => import('../../protocol/src/testing/index.js'));
vi.mock('@sealed/zk/node', () => import('../../zk/src/node.js'));

import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { makePollDef } from '@sealed/protocol/testing';
import { createApp } from './app.js';
import { closeSharedVerifier, createTestPoll, makeTestCtx, type TestCtx } from './testing/harness.js';

const INDEX = `<!doctype html><html lang="en"><head><meta charset="utf-8" /><meta name="description" content="old" /><title>Isoloir</title></head><body><div id="app"></div><script type="module" src="/assets/app.js"></script></body></html>`;

let base: string;
let web: string;
let bareWeb: string;
let ctx: TestCtx;
let app: Hono;
let bare: TestCtx;
let bareApp: Hono;

beforeAll(async () => {
  base = mkdtempSync(join(tmpdir(), 'sealed-web-'));
  web = join(base, 'dist');
  bareWeb = join(base, 'bare');
  mkdirSync(bareWeb);
  writeFileSync(join(bareWeb, 'index.html'), INDEX);
  writeFileSync(join(base, 'secret.txt'), 'nope');
  mkdirSync(join(web, 'assets'), { recursive: true });
  mkdirSync(join(web, 'zk'), { recursive: true });
  cpSync(join(__dirname, '../../../apps/web/public/fonts'), join(web, 'fonts'), { recursive: true });
  writeFileSync(join(web, 'index.html'), INDEX);
  writeFileSync(join(web, 'assets', 'app-abc123.js'), 'console.log(1)');
  writeFileSync(join(web, 'zk', 'x.dat'), Buffer.from([1, 2, 3]));
  writeFileSync(join(web, 'zk', 'x.wasm'), Buffer.from([0, 0x61, 0x73, 0x6d]));
  ctx = await makeTestCtx({ env: { SEALED_WEB_DIR: join(web), SEALED_PUBLIC_ORIGIN: 'https://sealed.example' } });
  app = createApp(ctx);
  bare = await makeTestCtx({ env: { SEALED_WEB_DIR: bareWeb } });
  bareApp = createApp(bare);
}, 120000);
afterAll(async () => {
  await ctx.dispose();
  await bare.dispose();
  await closeSharedVerifier();
  rmSync(base, { recursive: true, force: true });
});

const pollWith = (prompt: string, over = {}) =>
  createTestPoll(ctx, { questions: [{ kind: 'single', prompt, options: ['Secret option one', 'Secret option two'] }], ...over });

const get = async (a: Hono, path: string, host = 'sealed.example') => {
  const res = await a.request(path, { headers: { host } });
  return { res, text: await res.text() };
};

describe('static shell', () => {
  it('a poll page carries the question in title and og:title, escaped', async () => {
    const p = await pollWith('Where should we eat <b>tonight</b> & "why"?');
    const { res, text } = await get(app, `/p/${p.pollId}`);
    expect(res.status).toBe(200);
    expect(text).toContain('<title>Where should we eat &lt;b&gt;tonight&lt;/b&gt; &amp; &quot;why&quot;?</title>');
    expect(text).toContain('property="og:title" content="Where should we eat &lt;b&gt;tonight&lt;/b&gt; &amp; &quot;why&quot;?"');
    expect(text).toContain('content="Vote with one tap. Anonymous ballot, sealed until the poll closes."');
    expect(text).toContain(`content="https://sealed.example/og/p/${p.pollId}.png"`);
    expect(text).toContain('property="og:type" content="website"');
    expect(text).toContain('name="twitter:card" content="summary_large_image"');
    expect(text).not.toContain('content="old"');
    expect(text.match(/<title>/g)?.length).toBe(1);
    expect(text).not.toContain('<b>tonight');
  });

  it('a question with html and quotes cannot break out of the meta tag', async () => {
    const q = '"><script>alert(1)</script>';
    const p = await pollWith(q);
    for (const path of [`/p/${p.pollId}`, `/p/${p.pollId}/results`]) {
      const { text } = await get(app, path);
      expect(text).not.toContain('<script>alert');
      expect(text).toContain('&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;');
      // The only scripts are the app's own.
      expect(text.match(/<script/g)?.length).toBe(1);
    }
  });

  it('a long question is cut at 90 characters', async () => {
    const p = await pollWith('q'.repeat(200));
    const { text } = await get(app, `/p/${p.pollId}`);
    const title = /<title>(.*?)<\/title>/.exec(text)?.[1] ?? '';
    expect(Array.from(title).length).toBe(90);
    expect(title.endsWith('…')).toBe(true);
  });

  it('the manage and verify pages never contain the question', async () => {
    const p = await pollWith('Where should we eat tonight?');
    for (const sub of ['manage', 'verify']) {
      const { res, text } = await get(app, `/p/${p.pollId}/${sub}`);
      expect(res.status).toBe(200);
      expect(text).not.toContain('tonight');
      expect(text).not.toContain('Secret option');
      expect(text).toContain('name="robots" content="noindex"');
    }
  });

  it('results meta reflects sealed and unsealed states', async () => {
    const p = await pollWith('Pizza or tacos?');
    const sealed = (await get(app, `/p/${p.pollId}/results`)).text;
    expect(sealed).toContain('<title>Results: Pizza or tacos?</title>');
    expect(sealed).toContain('0 ballots are sealed until the poll closes.');

    await ctx.ledger.append(p.pollId, 'close', { closed: '2026-01-15T10:30Z', reason: 'organiser' }, { status: 'closed' });
    expect((await get(app, `/p/${p.pollId}/results`)).text).toContain('Voting is closed.');

    const tallyBody = { roll: 4, ballots: 3, counted: 3, spoiled: 0, questions: [{ kind: 'single', counts: [2, 1], winner: [0] }] };
    await ctx.ledger.append(p.pollId, 'tally', tallyBody, { status: 'unsealed' });
    expect(ctx.ledger.poll(p.pollId)?.status).toBe('unsealed');
    const open = (await get(app, `/p/${p.pollId}/results`)).text;
    expect(open).toContain('Secret option one wins with 2 of 3 ballots.');
    expect((await get(app, `/p/${p.pollId}`)).text).toContain('content="Results are open."');
  });

  it('results meta is open for a live poll', async () => {
    const p = await createTestPoll(ctx, { results: 'live', unseal: 'organiser' });
    const { text } = await get(app, `/p/${p.pollId}/results`);
    expect(text).toContain('content="Results are open."');
  });

  it('poll pages are noindex and site pages are indexable', async () => {
    const p = await pollWith('Indexable?');
    for (const path of [`/p/${p.pollId}`, `/p/${p.pollId}/results`]) {
      expect((await get(app, path)).text).toContain('name="robots" content="noindex"');
    }
    for (const path of ['/', '/how', '/honest', '/log']) {
      const { res, text } = await get(app, path);
      expect(res.status).toBe(200);
      expect(text).not.toContain('noindex');
      expect(text).toContain('content="https://sealed.example/og/site.png"');
    }
    expect((await get(app, '/honest')).text).toContain('<title>What Isoloir does and does not protect</title>');
  });

  it('an unknown poll page is the app shell with generic meta and noindex', async () => {
    for (const path of ['/p/abc', '/p/zzzzzzzzzzzz/results', '/p/' + 'a'.repeat(100)]) {
      const { res, text } = await get(app, path);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('text/html');
      expect(text).toContain('<div id="app"></div>');
      expect(text).toContain('<title>Isoloir</title>');
      expect(text).toContain('name="robots" content="noindex"');
    }
  });

  it('absolute urls follow the public origin, loopback hosts, or are left out', async () => {
    const p = await pollWith('Origins?');
    const local = await get(bareApp, `/p/${p.pollId}`, '127.0.0.1:8830');
    expect(local.text).not.toContain('og:image'); // fonts are missing in this web dir, so no image either
    const none = await get(app, '/how', 'evil.example');
    expect(none.text).toContain('https://sealed.example/og/site.png'); // configured origin wins
  });

  it('the shell omits og:image when the renderer cannot start', async () => {
    const { text } = await get(bareApp, '/how', 'localhost:8830');
    expect(text).toContain('og:title');
    expect(text).not.toContain('og:image');
  });

  it('path traversal is refused', async () => {
    for (const path of ['/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/assets/%2e%2e/%2e%2e/index.html', '/%2e%2e%2f%2e%2e%2fetc/passwd']) {
      const res = await app.request(path, { headers: { host: 'sealed.example' } });
      const body = await res.text();
      expect(body, path).not.toContain('nope');
      expect(res.status === 400 || res.status === 404 || (res.status === 200 && body.includes('<div id="app">')), path).toBe(true);
    }
  });

  it('wasm and dat files have the right content type', async () => {
    const wasm = await app.request('/zk/x.wasm');
    expect(wasm.headers.get('content-type')).toBe('application/wasm');
    const dat = await app.request('/zk/x.dat');
    expect(dat.headers.get('content-type')).toBe('application/octet-stream');
    const font = await app.request('/fonts/newsreader-latin-wght-normal.woff2');
    expect(font.headers.get('content-type')).toBe('font/woff2');
  });

  it('hashed assets are immutable and a missing file with an extension is a 404', async () => {
    const asset = await app.request('/assets/app-abc123.js');
    expect(asset.headers.get('cache-control')).toContain('immutable');
    expect((await app.request('/assets/missing.js')).status).toBe(404);
    expect((await app.request('/api/nope')).status).toBe(404);
  });
});

// Keep the unused factory visible to the type checker.
void makePollDef;
