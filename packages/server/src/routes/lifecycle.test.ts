import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// `npm test` runs before the build, so the package entry points (which point at dist) do not
// exist yet. The code under test gets the sources of the same modules instead.
vi.mock('@sealed/protocol/core', () => import('../../../protocol/src/core/index.js'));
vi.mock('@sealed/protocol/crypto', () => import('../../../protocol/src/crypto/index.js'));
vi.mock('@sealed/protocol/log', () => import('../../../protocol/src/log/index.js'));
vi.mock('@sealed/protocol/tally', () => import('../../../protocol/src/tally/index.js'));
vi.mock('@sealed/protocol/bundle', () => import('../../../protocol/src/bundle/index.js'));
vi.mock('@sealed/protocol/testing', () => import('../../../protocol/src/testing/index.js'));
vi.mock('@sealed/zk/node', () => import('../../../zk/src/node.js'));

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { toB64u } from '@sealed/protocol/core';
import type { Tally } from '@sealed/protocol/core';
import { verifyBundle, type Engine } from '@sealed/protocol/bundle';
import { MerkleTree } from '@sealed/zk/node';
import { createApp } from '../app.js';
import { closeSharedVerifier, createTestPoll, makeTestCtx, type TestCtx } from '../testing/harness.js';
import { bearer, cast, entryTypes } from '../services/lifecycle/support.js';
import { closePoll, start, tick } from '../services/lifecycle/index.js';

let ctx: TestCtx;
beforeAll(async () => {
  ctx = await makeTestCtx();
}, 120000);
afterAll(async () => {
  await ctx.dispose();
  await closeSharedVerifier();
});

const post = (path: string, token: string | undefined, body?: unknown) =>
  createApp(ctx).request(path, {
    method: 'POST',
    headers: token === undefined ? { 'content-type': 'application/json' } : bearer(token),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const results = async (id: string) => (await createApp(ctx).request(`/api/polls/${id}/results`)).json() as Promise<Record<string, unknown>>;

describe('close, unseal and tally', () => {
  it('organiser mode: the server holds no seal key before close and cannot produce a tally', async () => {
    const p = await createTestPoll(ctx);
    await cast(ctx, p.pollId, [0]);
    const needle = Buffer.from(p.sealSk);
    const needleText = toB64u(p.sealSk);
    for (const f of readdirSync(ctx.dir)) {
      if (!f.startsWith('sealed.db')) continue;
      const bytes = readFileSync(join(ctx.dir, f));
      expect(bytes.includes(needle)).toBe(false);
      expect(bytes.includes(Buffer.from(needleText))).toBe(false);
    }
    expect(ctx.ledger.poll(p.pollId)?.sealSk).toBeUndefined();
    expect(await results(p.pollId)).not.toHaveProperty('tally');
    expect(entryTypes(ctx, p.pollId)).not.toContain('tally');
  });

  it('organiser close with the key appends close, unseal and tally in order', async () => {
    const p = await createTestPoll(ctx);
    await cast(ctx, p.pollId, [1]);
    await cast(ctx, p.pollId, [1]);
    await cast(ctx, p.pollId, [2]);
    const res = await post(`/api/polls/${p.pollId}/close`, p.adminToken, { seal_sk: toB64u(p.sealSk) });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; checkpoint: { size: number } };
    expect(body.status).toBe('unsealed');
    expect(entryTypes(ctx, p.pollId).slice(-3)).toEqual(['close', 'unseal', 'tally']);
    expect(body.checkpoint.size).toBe(entryTypes(ctx, p.pollId).length);
    const r = (await results(p.pollId)) as { tally: Tally };
    expect(r.tally.counted).toBe(3);
    expect(r.tally.questions[0]).toMatchObject({ counts: [0, 2, 1], winner: [1] });
  });

  it('the tally entry equals an independent verifyBundle recount of the downloaded bundle', async () => {
    const p = await createTestPoll(ctx);
    await cast(ctx, p.pollId, [0], { real: true });
    await cast(ctx, p.pollId, [2], { real: true });
    await post(`/api/polls/${p.pollId}/close`, p.adminToken, { seal_sk: toB64u(p.sealSk) });
    const res = await createApp(ctx).request(`/api/polls/${p.pollId}/bundle`);
    expect(res.headers.get('content-disposition')).toBe(`attachment; filename="sealed-${p.pollId}.json"`);
    const bundle = (await res.json()) as { entries: { type: string; body: unknown }[] };
    const engine: Engine = {
      verifyProof: (proof, pub) => ctx.zk.verify(proof, pub as never),
      rootsOf: async (c) => (await MerkleTree.fromLeaves(ctx.zk, c as never)).roots,
      circuit: ctx.verifier.circuit,
    };
    const report = await verifyBundle(bundle, engine);
    expect(report.ok).toBe(true);
    expect(report.steps.find((s) => s.id === 'tally')?.ok).toBe(true);
    const entry = bundle.entries.find((e) => e.type === 'tally')!;
    expect(entry.body).toEqual(report.tally);
  }, 120000);

  it('a wrong seal key is refused and nothing is appended', async () => {
    const p = await createTestPoll(ctx);
    const other = await createTestPoll(ctx);
    await cast(ctx, p.pollId, [0]);
    const before = entryTypes(ctx, p.pollId).length;
    const wrong = { seal_sk: toB64u(other.sealSk) };
    const refused = async (path: string, body: unknown) => {
      const res = await post(`/api/polls/${p.pollId}/${path}`, p.adminToken, body);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('bad_request');
    };
    await refused('close', wrong);
    await refused('close', { seal_sk: 'not a key' });
    expect(entryTypes(ctx, p.pollId).length).toBe(before);
    expect(ctx.ledger.poll(p.pollId)?.status).toBe('open');
    await post(`/api/polls/${p.pollId}/close`, p.adminToken);
    const closedSize = entryTypes(ctx, p.pollId).length;
    await refused('unseal', wrong);
    expect(entryTypes(ctx, p.pollId).length).toBe(closedSize);
    expect(ctx.ledger.poll(p.pollId)?.status).toBe('closed');
  });

  it('close without a key leaves the poll closed and sealed, unseal later completes it', async () => {
    const p = await createTestPoll(ctx);
    await cast(ctx, p.pollId, [2]);
    const early = await post(`/api/polls/${p.pollId}/unseal`, p.adminToken, { seal_sk: toB64u(p.sealSk) });
    expect(early.status).toBe(409);
    expect(((await early.json()) as { error: { code: string } }).error.code).toBe('not_closed');
    const closed = await post(`/api/polls/${p.pollId}/close`, p.adminToken);
    expect(closed.status).toBe(200);
    expect(((await closed.json()) as { status: string }).status).toBe('closed');
    expect(entryTypes(ctx, p.pollId).slice(-1)).toEqual(['close']);
    expect(await results(p.pollId)).not.toHaveProperty('tally');
    const done = await post(`/api/polls/${p.pollId}/unseal`, p.adminToken, { seal_sk: toB64u(p.sealSk) });
    expect(((await done.json()) as { status: string }).status).toBe('unsealed');
    expect(entryTypes(ctx, p.pollId).slice(-3)).toEqual(['close', 'unseal', 'tally']);
    // Unsealing again changes nothing.
    await post(`/api/polls/${p.pollId}/unseal`, p.adminToken, { seal_sk: toB64u(p.sealSk) });
    expect(entryTypes(ctx, p.pollId).slice(-3)).toEqual(['close', 'unseal', 'tally']);
  });

  it('automatic mode closes, unseals and tallies at the deadline tick', async () => {
    const p = await createTestPoll(ctx, { unseal: 'auto', closes: '2026-01-15T11:00Z' });
    await cast(ctx, p.pollId, [1]);
    await tick(ctx);
    expect(ctx.ledger.poll(p.pollId)?.status).toBe('open');
    ctx.testClock.set('2026-01-15T11:00:30Z');
    await tick(ctx);
    expect(entryTypes(ctx, p.pollId).slice(-3)).toEqual(['close', 'unseal', 'tally']);
    const close = ctx.store.getEntries(p.pollId, 0, 1000).find((e) => e.type === 'close')!;
    expect(close.body).toEqual({ closed: '2026-01-15T11:00Z', reason: 'deadline' });
    expect(((await results(p.pollId)) as { tally: Tally }).tally.counted).toBe(1);
    ctx.testClock.set('2026-01-15T10:30:00Z');
  });

  it('deadline in organiser mode closes but stays sealed', async () => {
    ctx.testClock.set('2026-01-15T10:30:00Z');
    const p = await createTestPoll(ctx, { closes: '2026-01-15T10:45Z' });
    await cast(ctx, p.pollId, [1]);
    ctx.testClock.set('2026-01-15T10:46:00Z');
    await tick(ctx);
    expect(ctx.ledger.poll(p.pollId)?.status).toBe('closed');
    expect(entryTypes(ctx, p.pollId).slice(-1)).toEqual(['close']);
    expect(await results(p.pollId)).not.toHaveProperty('tally');
    ctx.testClock.set('2026-01-15T10:30:00Z');
  });

  it('closing twice appends once', async () => {
    const p = await createTestPoll(ctx);
    await cast(ctx, p.pollId, [0]);
    const [a, b] = await Promise.all([post(`/api/polls/${p.pollId}/close`, p.adminToken), post(`/api/polls/${p.pollId}/close`, p.adminToken)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    await closePoll(ctx, p.pollId, 'organiser');
    expect(entryTypes(ctx, p.pollId).filter((t) => t === 'close')).toHaveLength(1);
  });

  it('live poll results are available while open and update after each ballot', async () => {
    const p = await createTestPoll(ctx, { results: 'live' });
    const first = (await results(p.pollId)) as { status: string; tally: Tally };
    expect(first.status).toBe('open');
    expect(first.tally.counted).toBe(0);
    await cast(ctx, p.pollId, [0]);
    expect(((await results(p.pollId)) as { tally: Tally }).tally.questions[0]).toMatchObject({ counts: [1, 0, 0] });
    await cast(ctx, p.pollId, [0]);
    await cast(ctx, p.pollId, [1]);
    const r = (await results(p.pollId)) as { tally: Tally; ballot_count: number };
    expect(r.ballot_count).toBe(3);
    expect(r.tally.questions[0]).toMatchObject({ counts: [2, 1, 0] });
    // Closing a live poll writes the tally the page already showed.
    await post(`/api/polls/${p.pollId}/close`, p.adminToken);
    expect(entryTypes(ctx, p.pollId).slice(-2)).toEqual(['close', 'tally']);
    expect(ctx.ledger.poll(p.pollId)?.status).toBe('unsealed');
  });

  it('a crash between unseal and tally is repaired on start', async () => {
    const p = await createTestPoll(ctx);
    await cast(ctx, p.pollId, [2]);
    await ctx.ledger.append(p.pollId, 'close', { closed: '2026-01-15T10:30Z', reason: 'organiser' }, { status: 'closed' });
    const key = toB64u(p.sealSk);
    await ctx.ledger.append(p.pollId, 'unseal', { seal_sk: key }, { status: 'unsealed', revealSealSk: key });
    expect(entryTypes(ctx, p.pollId).slice(-1)).toEqual(['unseal']);
    const again = await ctx.restart();
    try {
      const stop = await start(again);
      stop();
      expect(entryTypes(again, p.pollId).slice(-2)).toEqual(['unseal', 'tally']);
      ctx = again;
    } finally {
      ctx = again;
    }
    // A request for results also completes a tally that is missing.
    const q = await createTestPoll(ctx);
    await cast(ctx, q.pollId, [0]);
    await ctx.ledger.append(q.pollId, 'close', { closed: '2026-01-15T10:30Z', reason: 'organiser' }, { status: 'closed' });
    await ctx.ledger.append(q.pollId, 'unseal', { seal_sk: toB64u(q.sealSk) }, { status: 'unsealed', revealSealSk: toB64u(q.sealSk) });
    expect(((await results(q.pollId)) as { tally: Tally }).tally.counted).toBe(1);
  });

  it('close and unseal need the admin token', async () => {
    const p = await createTestPoll(ctx);
    const other = await createTestPoll(ctx);
    const body = { seal_sk: toB64u(p.sealSk) };
    for (const path of ['close', 'unseal']) {
      for (const token of [undefined, 'AAAA', other.adminToken]) {
        const res = await post(`/api/polls/${p.pollId}/${path}`, token, body);
        expect(res.status).toBe(401);
        expect(((await res.json()) as { error: { code: string } }).error.code).toBe('unauthorized');
      }
    }
    expect(ctx.ledger.poll(p.pollId)?.status).toBe('open');
  });
});
