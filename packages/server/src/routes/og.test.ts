import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@sealed/protocol/core', () => import('../../../protocol/src/core/index.js'));
vi.mock('@sealed/protocol/crypto', () => import('../../../protocol/src/crypto/index.js'));
vi.mock('@sealed/protocol/log', () => import('../../../protocol/src/log/index.js'));
vi.mock('@sealed/protocol/tally', () => import('../../../protocol/src/tally/index.js'));
vi.mock('@sealed/protocol/testing', () => import('../../../protocol/src/testing/index.js'));
vi.mock('@sealed/zk/node', () => import('../../../zk/src/node.js'));

import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Hono } from 'hono';
import { createApp } from '../app.js';
import { rendererFor } from '../og/render.js';
import { closeSharedVerifier, createTestPoll, makeTestCtx, type TestCtx } from '../testing/harness.js';

let web: string;
let ctx: TestCtx;
let app: Hono;
const svgs: string[] = [];

beforeAll(async () => {
  process.env.SEALED_LIMIT_READ = '1000000';
  web = mkdtempSync(join(tmpdir(), 'sealed-og-'));
  cpSync(join(__dirname, '../../../../apps/web/public/fonts'), join(web, 'fonts'), { recursive: true });
  writeFileSync(join(web, 'index.html'), '<html><head></head><body></body></html>');
  ctx = await makeTestCtx({ env: { SEALED_WEB_DIR: web } });
  rendererFor(ctx, { onSvg: (s) => svgs.push(s) });
  app = createApp(ctx);
}, 120000);
afterAll(async () => {
  delete process.env.SEALED_LIMIT_READ;
  await ctx.dispose();
  await closeSharedVerifier();
  rmSync(web, { recursive: true, force: true });
});

const make = (prompt: string) =>
  createTestPoll(ctx, { questions: [{ kind: 'single', prompt, options: ['Hidden option alpha', 'Hidden option beta'] }] });

function ihdr(png: Uint8Array): { sig: number[]; w: number; h: number } {
  const b = Buffer.from(png);
  return { sig: [...b.subarray(0, 8)], w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
}

describe('og routes', () => {
  it('og image is a 1200 by 630 png', async () => {
    const p = await make('Where should we eat tonight?');
    const res = await app.request(`/og/p/${p.pollId}.png`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('cache-control')).toBe('public, max-age=300');
    const png = new Uint8Array(await res.arrayBuffer());
    expect(ihdr(png)).toEqual({ sig: [137, 80, 78, 71, 13, 10, 26, 10], w: 1200, h: 630 });
    const site = await app.request('/og/site.png');
    expect(site.status).toBe(200);
    expect(ihdr(new Uint8Array(await site.arrayBuffer())).w).toBe(1200);
  });

  it('og image for a 280 character question renders without overflow', async () => {
    const q = Array.from({ length: 40 }, (_, i) => `longword${i}`).join(' ').slice(0, 280);
    expect(q.length).toBe(280);
    const p = await make(q);
    const renderer = rendererFor(ctx);
    const res = await app.request(`/og/p/${p.pollId}.png`);
    expect(res.status).toBe(200);
    expect(ihdr(new Uint8Array(await res.arrayBuffer())).h).toBe(630);
    const lines = renderer.lines(q);
    expect(lines.length).toBeLessThanOrEqual(4);
    expect(lines[lines.length - 1]?.endsWith('…')).toBe(true);
    for (const l of lines) expect(renderer.measure(l)).toBeLessThanOrEqual(1040);
  });

  it('og image contains no option text', async () => {
    const p = await make('Pick one');
    svgs.length = 0;
    await app.request(`/og/p/${p.pollId}.png`);
    expect(svgs.length).toBe(1);
    expect(svgs[0]).toContain('Pick one');
    expect(svgs[0]).not.toContain('Hidden option');
    expect(svgs[0]).toContain('SEALED POLL');
  });

  it('og images are cached and carry an etag', async () => {
    const p = await make('Cache me');
    const renderer = rendererFor(ctx);
    const a = await app.request(`/og/p/${p.pollId}.png`);
    const etag = a.headers.get('etag');
    expect(etag).toMatch(/^"[A-Za-z0-9_-]{22}"$/);
    const before = renderer.renders;
    const b = await app.request(`/og/p/${p.pollId}.png`);
    expect(b.headers.get('etag')).toBe(etag);
    expect(renderer.renders).toBe(before);
    const c = await app.request(`/og/p/${p.pollId}.png`, { headers: { 'if-none-match': etag as string } });
    expect(c.status).toBe(304);
  });

  it('an unknown poll has no image', async () => {
    expect((await app.request('/og/p/abc.png')).status).toBe(404);
    expect((await app.request('/og/p/notapng')).status).toBe(404);
  });

  it('the route answers 503 when fonts cannot be loaded', async () => {
    const broken = await makeTestCtx({ env: { SEALED_WEB_DIR: join(web, 'nowhere') } });
    try {
      const res = await createApp(broken).request('/og/site.png');
      expect(res.status).toBe(503);
    } finally {
      await broken.dispose();
    }
  });
});

void mkdirSync;
