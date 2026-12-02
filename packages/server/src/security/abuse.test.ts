// "Other weaknesses" of legacy/REVIEW.md that an attacker can reach over http: weak invites, no rate
// limiting, one slow verification stalling everyone, and hostile request bodies. No real proofs are
// needed here (a forged ballot with a valid signature reaches the verifier and is refused there).
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@sealed/protocol/core', () => import('../../../protocol/src/core/index.js'));
vi.mock('@sealed/protocol/crypto', () => import('../../../protocol/src/crypto/index.js'));
vi.mock('@sealed/protocol/log', () => import('../../../protocol/src/log/index.js'));
vi.mock('@sealed/protocol/testing', () => import('../../../protocol/src/testing/index.js'));
vi.mock('@sealed/zk/node', () => import('../../../zk/src/node.js'));

import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fromB64u, toB64u } from '@sealed/protocol/core';
import { newInviteToken } from '@sealed/protocol/crypto';
import { createPoll, expectedProofLength, forgedBallot, getRoll, postBallot, postJoin, randomCommitment, tryCreatePoll } from './client.js';
import { http, nextCountsBin, spawnServer, tmpDir, type Running } from './spawn.js';

const PROOF_LEN = expectedProofLength((p) => readFileSync(p, 'utf8'));
let server: Running;
let webDir: string;
let n = 0;
/** Each test is a different client for the limiter: the server trusts X-Forwarded-For in this suite only. */
const client = (): Record<string, string> => ({ 'x-forwarded-for': `198.51.100.${++n}` });

beforeAll(async () => {
  webDir = tmpDir('sealed-web-');
  mkdirSync(webDir, { recursive: true });
  writeFileSync(join(webDir, 'index.html'), '<!doctype html><html><head><title>Isoloir</title></head><body><div id="app"></div></body></html>');
  // Default limits on purpose: these tests are about the limits.
  server = await spawnServer({ env: { SEALED_TRUST_PROXY: '1', SEALED_WEB_DIR: webDir } });
}, 120000);
afterAll(async () => {
  await server?.kill().catch(() => undefined);
  server?.cleanup();
});

describe('abuse and limits', () => {
  it('8.a an invite token has 128 bits and 5000 wrong guesses do not join and trip the rate limit', async () => {
    // 128 bits: sixteen random bytes, never repeated, and the log holds only their hashes.
    const tokens = Array.from({ length: 1000 }, () => newInviteToken());
    for (const t of tokens) expect(t.token.length).toBe(16);
    expect(new Set(tokens.map((t) => toB64u(t.token))).size).toBe(1000);

    const owner = client();
    const { poll, res } = await tryCreatePoll(server.origin, { headers: owner, def: { eligibility: 'invite', max_voters: 5 } });
    expect(res.status).toBe(201);
    expect(poll.invites).toHaveLength(5);
    for (const t of poll.invites) expect(fromB64u(t).length).toBe(16);
    const entries = await http(server.origin, 'GET', `/api/polls/${poll.pollId}/entries?from=0&limit=500`);
    for (const t of poll.invites) expect(entries.text).not.toContain(t);

    const attacker = client();
    const statuses = new Map<number, number>();
    let retryAfter: string | null = null;
    for (let i = 0; i < 5000; i += 100) {
      const batch = await Promise.all(
        Array.from({ length: 100 }, () => postJoin(poll, randomCommitment(), toB64u(randomBytes(16)), attacker)),
      );
      for (const r of batch) {
        statuses.set(r.status, (statuses.get(r.status) ?? 0) + 1);
        if (r.status === 429) retryAfter ??= r.headers.get('retry-after');
      }
    }
    expect(statuses.get(201) ?? 0).toBe(0);
    expect(statuses.get(429) ?? 0).toBeGreaterThanOrEqual(4980);
    expect([...statuses.keys()].every((s) => s === 403 || s === 429)).toBe(true);
    expect(Number(retryAfter)).toBeGreaterThan(0);
    await nextCountsBin();
    const view = await http(server.origin, 'GET', `/api/polls/${poll.pollId}`);
    expect(view.json.poll.roll_size).toBe(0);
    // A holder of a real invite, from another client, is not locked out.
    expect((await postJoin(poll, randomCommitment(), poll.invites[0]!, client())).status).toBe(201);
    await nextCountsBin();
    expect((await http(server.origin, 'GET', `/api/polls/${poll.pollId}`)).json.poll.roll_size).toBe(1);
  }, 300000);

  it('8.a one client cannot fill a link poll: the per poll join limit stops it', async () => {
    const poll = await createPoll(server.origin, { headers: client(), def: { max_voters: 40 } });
    const flooder = client();
    const out: number[] = [];
    for (let i = 0; i < 15; i++) out.push((await postJoin(poll, randomCommitment(), undefined, flooder)).status);
    expect(out.slice(0, 10)).toEqual(Array(10).fill(201));
    expect(out.slice(10)).toEqual(Array(5).fill(429));
    const refused = await postJoin(poll, randomCommitment(), undefined, flooder);
    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toMatch(/^\d+$/);
    expect(refused.json.error.code).toBe('rate_limited');
    expect((await getRoll(poll)).commitments).toHaveLength(10);
    // Another client still gets in: the poll is not full, the flooder is just stopped.
    expect((await postJoin(poll, randomCommitment(), undefined, client())).status).toBe(201);
  }, 120000);

  it('8.a poll creation is rate limited per client', async () => {
    const creator = client();
    const out: number[] = [];
    for (let i = 0; i < 12; i++) out.push((await tryCreatePoll(server.origin, { headers: creator })).res.status);
    expect(out.slice(0, 10)).toEqual(Array(10).fill(201));
    expect(out.slice(10)).toEqual([429, 429]);
    expect((await tryCreatePoll(server.origin, { headers: client() })).res.status).toBe(201);
  }, 120000);

  it('8.a verification of 20 concurrent ballots does not block reads on other polls', async () => {
    const reader = client();
    const busy = await createPoll(server.origin, { headers: client() });
    await postJoin(busy, randomCommitment(), undefined, client());
    const other = await createPoll(server.origin, { headers: client() });
    const root = (await getRoll(busy)).root;
    const idle = await http(server.origin, 'GET', `/api/polls/${other.pollId}`, undefined, reader);
    expect(idle.status).toBe(200);

    // Twenty ballots that each pass every check up to the proof, so each one reaches the verifier.
    const sender = client();
    const started = Date.now();
    const ballots = Array.from({ length: 20 }, () => postBallot(busy, forgedBallot(busy, root, randomBytes(PROOF_LEN)), sender));
    const latencies: number[] = [];
    let done = false;
    void Promise.allSettled(ballots).then(() => (done = true));
    while (!done) {
      const t = Date.now();
      const r = await http(server.origin, 'GET', `/api/polls/${other.pollId}`, undefined, reader);
      latencies.push(Date.now() - t);
      expect(r.status).toBe(200);
      await new Promise((r2) => setTimeout(r2, 150));
    }
    const results = await Promise.all(ballots);
    expect(results.filter((r) => r.status === 201)).toEqual([]);
    expect(results.every((r) => r.status === 400 || r.status === 503)).toBe(true);
    const verifying = Date.now() - started;
    // The verifier did real work for a while (it is not skipped), and reads stayed quick throughout.
    expect(verifying).toBeGreaterThan(300);
    expect(latencies.length).toBeGreaterThan(3);
    expect(Math.max(...latencies)).toBeLessThan(1000);
    // Writes to the other poll are not queued behind the verifier either.
    const t = Date.now();
    expect((await postJoin(other, randomCommitment(), undefined, client())).status).toBe(201);
    expect(Date.now() - t).toBeLessThan(5000);
  }, 300000);

  it('8.a headers: csp, coop, coep, no referrer on html and api responses', async () => {
    const poll = await createPoll(server.origin, { headers: client() });
    const probes: { path: string; method?: string; body?: unknown }[] = [
      { path: '/' },
      { path: `/p/${poll.pollId}` },
      { path: '/some/spa/route' },
      { path: '/api/health' },
      { path: `/api/polls/${poll.pollId}` },
      { path: '/api/polls/0000000000000000' },
      { path: '/api/nothing-here' },
      { path: '/.well-known/sealed-key.json' },
      { path: '/api/polls', method: 'POST', body: { nonsense: true } },
    ];
    const kinds = new Set<string>();
    for (const p of probes) {
      const r = await http(server.origin, p.method ?? 'GET', p.path, p.body, client());
      const type = r.headers.get('content-type') ?? '';
      kinds.add(type.split(';')[0]!);
      const csp = r.headers.get('content-security-policy') ?? '';
      expect(csp, p.path).toContain("default-src 'self'");
      expect(csp, p.path).toContain("script-src 'self' 'wasm-unsafe-eval'");
      expect(csp, p.path).not.toMatch(/unsafe-inline|unsafe-eval(?!')|https?:|\*/);
      expect(csp, p.path).toContain("object-src 'none'");
      expect(r.headers.get('cross-origin-opener-policy'), p.path).toBe('same-origin');
      expect(r.headers.get('cross-origin-embedder-policy'), p.path).toBe('require-corp');
      expect(r.headers.get('referrer-policy'), p.path).toBe('no-referrer');
      expect(r.headers.get('x-content-type-options'), p.path).toBe('nosniff');
      expect(r.headers.get('permissions-policy'), p.path).toContain('camera=()');
    }
    expect(kinds.has('text/html')).toBe(true);
    expect(kinds.has('application/json')).toBe(true);
  }, 120000);

  it('8.a oversized bodies, deep json and wrong content types are refused cheaply', async () => {
    const poll = await createPoll(server.origin, { headers: client() });
    const timed = async (fn: () => Promise<{ status: number; json: any }>) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      const t = Date.now();
      const r = await fn();
      return { r, ms: Date.now() - t };
    };
    const from = client();
    // too large: just over the limit, and enormous
    for (const size of [64 * 1024 + 1, 5 * 1024 * 1024]) {
      const { r, ms } = await timed(() => http(server.origin, 'POST', '/api/polls', JSON.stringify({ pad: 'x'.repeat(size) }), { 'content-type': 'application/json', ...from }));
      expect(r.status).toBe(413);
      expect(r.json.error.code).toBe('too_large');
      expect(ms).toBeLessThan(2000);
    }
    // a big body on a ballot route too
    const big = await timed(() => postBallot(poll, JSON.stringify({ proof: 'A'.repeat(200_000) }), { 'content-type': 'application/json', ...from }));
    expect(big.r.status).toBe(413);

    // deep json under the size limit
    for (const depth of [1000, 30_000]) {
      const body = '['.repeat(depth) + ']'.repeat(depth);
      const { r, ms } = await timed(() => postBallot(poll, body, { 'content-type': 'application/json', ...from }));
      expect(r.status).toBe(400);
      expect(ms).toBeLessThan(2000);
    }
    const deepObject = '{"a":'.repeat(10_000) + '1' + '}'.repeat(10_000);
    expect((await timed(() => http(server.origin, 'POST', '/api/polls', deepObject, { 'content-type': 'application/json', ...from }))).r.status).toBe(400);

    // wrong content types, with a perfectly good body
    const good = JSON.stringify({ commitment: randomCommitment() });
    for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', 'application/xml', 'text/html']) {
      const { r, ms } = await timed(() => http(server.origin, 'POST', `/api/polls/${poll.pollId}/join`, good, { 'content-type': type, ...from }));
      expect(r.status, type).toBe(415);
      expect(ms).toBeLessThan(2000);
    }
    expect((await http(server.origin, 'POST', `/api/polls/${poll.pollId}/join`, good, from)).status).toBe(415);
    // not utf-8
    const bad = await fetch(`${server.origin}/api/polls/${poll.pollId}/join`, { method: 'POST', headers: { 'content-type': 'application/json', ...from }, body: new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]) });
    expect(bad.status).toBe(400);
    // the server is still fine, and nothing was written by all of that
    expect((await http(server.origin, 'GET', '/api/health')).status).toBe(200);
    expect((await getRoll(poll)).commitments).toHaveLength(0);
  }, 120000);
});
