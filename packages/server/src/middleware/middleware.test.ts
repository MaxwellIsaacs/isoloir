import { afterEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import { z } from 'zod';
import type { Ctx } from '../context.js';
import { readJson } from './body.js';
import { clientKey } from './client-key.js';
import { limit, limitByPoll } from './limit.js';
import { DEFAULT_LIMITS } from './limits.js';
import { applyMiddleware } from './index.js';
import { createLimiter } from './rate-limit.js';

const ctx = { config: {} } as unknown as Ctx;
const env = (address: string) => ({ incoming: { socket: { remoteAddress: address } } });

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function post(app: Hono, path: string, address = '198.51.100.1', init: RequestInit = {}) {
  return app.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', ...init }, env(address));
}

describe('rate limiting', () => {
  it('eleventh create in an hour is refused with 429 and Retry-After', async () => {
    const app = new Hono();
    applyMiddleware(app, ctx);
    const limiter = createLimiter();
    app.post('/api/polls', limit('create', { limiter }), (c) => c.json({ ok: true }));
    for (let i = 0; i < 10; i++) expect((await post(app, '/api/polls')).status).toBe(200);
    const res = await post(app, '/api/polls');
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await res.json()).toMatchObject({ error: { code: 'rate_limited' } });
  });

  it('limits are per client key and per bucket', async () => {
    const app = new Hono();
    const limiter = createLimiter();
    const limits = { ...DEFAULT_LIMITS, create: 1, ballot: 1 };
    app.post('/api/polls', limit('create', { limiter, limits }), (c) => c.json({ ok: true }));
    app.post('/api/ballots', limit('ballot', { limiter, limits }), (c) => c.json({ ok: true }));
    expect((await post(app, '/api/polls', '198.51.100.1')).status).toBe(200);
    expect((await post(app, '/api/polls', '198.51.100.1')).status).toBe(429);
    expect((await post(app, '/api/polls', '198.51.100.2')).status).toBe(200);
    expect((await post(app, '/api/ballots', '198.51.100.1')).status).toBe(200);
  });

  it('per poll join limit applies on top of the global join limit', async () => {
    const app = new Hono();
    const limiter = createLimiter();
    const limits = { ...DEFAULT_LIMITS, join: 15, joinPerPoll: 3 };
    app.post('/api/polls/:id/join', limitByPoll('join', { limiter, limits }), (c) => c.json({ ok: true }));
    for (let i = 0; i < 3; i++) expect((await post(app, '/api/polls/a/join')).status).toBe(200);
    expect((await post(app, '/api/polls/a/join')).status).toBe(429);
    for (let i = 0; i < 3; i++) expect((await post(app, '/api/polls/b/join')).status).toBe(200);
    // The refused request above also used one global slot: 3 + 1 + 3 = 7 so far.
    for (let i = 0; i < 4; i++) expect((await post(app, `/api/polls/c${i}/join`)).status).toBe(200);
    for (let i = 4; i < 8; i++) expect((await post(app, `/api/polls/c${i}/join`)).status).toBe(200);
    expect((await post(app, '/api/polls/z/join')).status).toBe(429);
  });

  it('the window slides: requests are allowed again after it passes', () => {
    let t = 1_000_000;
    const limiter = createLimiter({ now: () => t });
    expect(limiter.check('create', 'k', 2, 60_000)).toEqual({ ok: true });
    t += 10_000;
    expect(limiter.check('create', 'k', 2, 60_000)).toEqual({ ok: true });
    t += 10_000;
    expect(limiter.check('create', 'k', 2, 60_000)).toEqual({ ok: false, retryAfterSeconds: 40 });
    t += 40_000;
    expect(limiter.check('create', 'k', 2, 60_000)).toEqual({ ok: true });
    expect(limiter.check('create', 'k', 2, 60_000)).toMatchObject({ ok: false });
    t += 10_000;
    expect(limiter.check('create', 'k', 2, 60_000)).toEqual({ ok: true });
  });

  it('X-Forwarded-For is ignored unless SEALED_TRUST_PROXY is 1', async () => {
    const app = new Hono();
    const limiter = createLimiter();
    const limits = { ...DEFAULT_LIMITS, create: 1 };
    app.post('/x', limit('create', { limiter, limits }), (c) => c.json({ ok: true }));
    const send = (xff: string) => post(app, '/x', '198.51.100.9', { headers: { 'content-type': 'application/json', 'x-forwarded-for': xff } });
    expect((await send('203.0.113.1')).status).toBe(200);
    expect((await send('203.0.113.2')).status).toBe(429);

    vi.stubEnv('SEALED_TRUST_PROXY', '1');
    const trusted = createLimiter();
    const app2 = new Hono();
    app2.post('/x', limit('create', { limiter: trusted, limits }), (c) => c.json({ ok: true }));
    const send2 = (xff: string) => post(app2, '/x', '198.51.100.9', { headers: { 'content-type': 'application/json', 'x-forwarded-for': xff } });
    expect((await send2('203.0.113.1, 10.0.0.1')).status).toBe(200);
    expect((await send2('203.0.113.2')).status).toBe(200);
    expect((await send2('203.0.113.1')).status).toBe(429);
  });

  it('the client key is an hmac and the raw address appears nowhere in limiter state', async () => {
    const address = '203.0.113.77';
    const app = new Hono();
    const limiter = createLimiter();
    app.post('/x', limit('create', { limiter }), (c) => c.json({ key: clientKey(c), keys: Object.keys(c.var) }));
    const body = (await (await post(app, '/x', address)).json()) as { key: string; keys: string[] };
    expect(body.key).toMatch(/^[0-9a-f]{64}$/);
    expect(body.key).not.toContain(address);
    expect(body.keys).toEqual([]);
    const state = JSON.stringify(limiter.snapshot());
    expect(limiter.size()).toBe(1);
    expect(state).not.toContain(address);
    expect(state).toContain(body.key);
  });

  it('limiter memory is bounded at 50000 keys', () => {
    const limiter = createLimiter({ now: () => 1 });
    for (let i = 0; i < 50_010; i++) limiter.check('read', `k${i}`, 5, 60_000);
    expect(limiter.size()).toBe(50_000);
    const keys = limiter.snapshot().map(([k]) => k);
    expect(keys).not.toContain('read\u0000k0');
    expect(keys).toContain('read\u0000k50009');
  });
});

describe('bodies', () => {
  const schema = z.object({ name: z.string(), n: z.number() });

  it('a 65 KB body is refused with 413 before parsing', async () => {
    const app = new Hono();
    applyMiddleware(app, ctx);
    const handler = vi.fn((c) => c.json({ ok: true }));
    app.post('/api/x', handler);
    const big = JSON.stringify({ pad: 'a'.repeat(65 * 1024) });
    const res = await app.request('/api/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: big });
    expect(res.status).toBe(413);
    expect(await res.json()).toMatchObject({ error: { code: 'too_large' } });
    const declared = await app.request('/api/x', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': String(65 * 1024) },
      body: '{}',
    });
    expect(declared.status).toBe(413);
    expect(handler).not.toHaveBeenCalled();
  });

  it('a POST with a body needs a JSON content type', async () => {
    const app = new Hono();
    applyMiddleware(app, ctx);
    app.post('/api/x', (c) => c.json({ ok: true }));
    const res = await app.request('/api/x', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'hi' });
    expect(res.status).toBe(415);
    expect((await app.request('/api/x', { method: 'POST' })).status).toBe(200);
  });

  it('readJson reports the failing path and never echoes the value', async () => {
    const app = new Hono();
    applyMiddleware(app, ctx);
    app.post('/api/x', async (c) => c.json(await readJson(c, schema)));
    const ok = await app.request('/api/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"name":"a","n":1}' });
    expect(await ok.json()).toEqual({ name: 'a', n: 1 });
    const res = await app.request('/api/x', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'a', n: 'SECRET-VALUE-123' }),
    });
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(text).toContain('bad_request');
    expect(text).toContain('n');
    expect(text).not.toContain('SECRET-VALUE-123');
    const bad = await app.request('/api/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{nope' });
    expect(bad.status).toBe(400);
  });
});

describe('headers and errors', () => {
  const app = new Hono();
  applyMiddleware(app, ctx);
  app.get('/api/ping', (c) => c.json({ ok: true }));
  app.get('/api/cached', (c) => {
    c.header('Cache-Control', 'public, max-age=60');
    return c.json({ ok: true });
  });
  app.get('/page', (c) => c.html('<p>hi</p>'));
  app.get('/api/boom', () => {
    throw new Error('stack-secret');
  });

  it('every response carries the full security header set', async () => {
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    for (const path of ['/api/ping', '/page', '/api/boom', '/missing']) {
      const res = await app.request(path);
      expect(res.headers.get('cross-origin-opener-policy')).toBe('same-origin');
      expect(res.headers.get('cross-origin-embedder-policy')).toBe('require-corp');
      expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
      expect(res.headers.get('referrer-policy')).toBe('no-referrer');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('permissions-policy')).toBe('camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()');
      expect(res.headers.get('content-security-policy')).toContain("default-src 'self'");
    }
    expect((await app.request('/api/ping')).headers.get('cache-control')).toBe('no-store');
    expect((await app.request('/api/cached')).headers.get('cache-control')).toBe('public, max-age=60');
    expect((await app.request('/page')).headers.get('cache-control')).toBeNull();
  });

  it('the content security policy allows no third party origin and no inline script', async () => {
    const csp = (await app.request('/page')).headers.get('content-security-policy') ?? '';
    expect(csp).toBe(
      "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    );
    expect(csp).not.toMatch(/https?:|\*/);
    expect(csp).not.toMatch(/(?<!wasm-)unsafe-eval/);
    expect(csp).not.toContain("'unsafe-inline'");
  });

  it('unknown errors become a 500 without a stack trace', async () => {
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const res = await app.request('/api/boom');
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: { code: 'internal', message: 'Something went wrong.' } });
    expect(text).not.toContain('stack-secret');
    expect(text).not.toContain('at ');
    const logged = String(spy.mock.calls[0]?.[0]);
    expect(logged).toContain('"name":"Error"');
    expect(logged).not.toContain('stack-secret');
  });

  it('nothing in middleware logs an address or a user agent', async () => {
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const headers = { 'x-forwarded-for': '192.0.2.222', 'user-agent': 'DistinctiveAgent/9.9', 'content-type': 'application/json' };
    vi.stubEnv('SEALED_TRUST_PROXY', '1');
    await app.request('/api/ping', { headers }, env('192.0.2.111'));
    await app.request('/api/boom', { headers }, env('192.0.2.111'));
    await app.request('/api/ping', { method: 'POST', headers, body: 'x'.repeat(70_000) }, env('192.0.2.111'));
    const all = [...spy.mock.calls, ...out.mock.calls].map((a) => String(a[0])).join('');
    for (const needle of ['192.0.2.222', '192.0.2.111', 'DistinctiveAgent']) expect(all).not.toContain(needle);
  });
});
