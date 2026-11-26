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

import { toB64u } from '@sealed/protocol/core';
import { verifyBundle, type Engine } from '@sealed/protocol/bundle';
import { MerkleTree } from '@sealed/zk/node';
import { createApp } from '../app.js';
import { closeSharedVerifier, createTestPoll, makeTestCtx, type TestCtx } from '../testing/harness.js';
import { bearer, cast } from '../services/lifecycle/support.js';

let ctx: TestCtx;
beforeAll(async () => {
  ctx = await makeTestCtx();
}, 120000);
afterAll(async () => {
  await ctx.dispose();
  await closeSharedVerifier();
});

const get = (path: string) => createApp(ctx).request(path);

function hasKey(value: unknown, key: string): boolean {
  if (Array.isArray(value)) return value.some((v) => hasKey(v, key));
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value).some(([k, v]) => k === key || hasKey(v, key));
  }
  return false;
}

describe('results and bundle', () => {
  it('results before unsealing contain only status and counts', async () => {
    const p = await createTestPoll(ctx);
    await cast(ctx, p.pollId, [0]);
    await cast(ctx, p.pollId, [1]);
    const res = await get(`/api/polls/${p.pollId}/results`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'open', ballot_count: 2, roll_size: 2 });
    await createApp(ctx).request(`/api/polls/${p.pollId}/close`, { method: 'POST', headers: bearer(p.adminToken) });
    expect(await (await get(`/api/polls/${p.pollId}/results`)).json()).toEqual({ status: 'closed', ballot_count: 2, roll_size: 2 });
    expect((await get('/api/polls/nosuchpoll/results')).status).toBe(404);
  });

  it('no endpoint returns per option numbers before unsealing', async () => {
    const p = await createTestPoll(ctx);
    await cast(ctx, p.pollId, [2]);
    const id = p.pollId;
    const paths = [
      `/api/polls/${id}`,
      `/api/polls/${id}/roll`,
      `/api/polls/${id}/results`,
      `/api/polls/${id}/entries?from=0&limit=500`,
      `/api/polls/${id}/bundle`,
      `/api/polls/${id}/events`,
      '/api/log?from=0&limit=500',
      '/api/health',
      '/.well-known/sealed-key.json',
    ];
    for (const path of paths) {
      const res = await get(path);
      let text: string;
      if (path.endsWith('/events')) {
        const reader = res.body!.getReader();
        text = new TextDecoder().decode((await reader.read()).value);
        await reader.cancel();
      } else {
        text = await res.text();
      }
      expect(text, path).not.toMatch(/"counts"/);
      const jsonData = text.startsWith('event:') ? text.split('data: ')[1]!.split('\n')[0]! : text;
      let parsed: unknown;
      try {
        parsed = JSON.parse(jsonData);
      } catch {
        parsed = null;
      }
      expect(hasKey(parsed, 'counts'), path).toBe(false);
    }
  });

  it('the bundle of a tallied poll passes verifyBundle and its checkpoint is the latest', async () => {
    const p = await createTestPoll(ctx);
    await cast(ctx, p.pollId, [1], { real: true });
    await cast(ctx, p.pollId, [1], { real: true });
    await createApp(ctx).request(`/api/polls/${p.pollId}/close`, {
      method: 'POST',
      headers: bearer(p.adminToken),
      body: JSON.stringify({ seal_sk: toB64u(p.sealSk) }),
    });
    const res = await get(`/api/polls/${p.pollId}/bundle`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('application/json');
    const bundle = (await res.json()) as { poll_id: string; entries: unknown[]; checkpoint: { size: number; head: string }; server_key: { pk: string } };
    const head = ctx.store.getHead(p.pollId)!;
    expect(bundle.entries).toHaveLength(head.size);
    expect(bundle.checkpoint).toEqual(head.checkpoint);
    expect(bundle.checkpoint.size).toBe(bundle.entries.length);
    expect(bundle.server_key.pk).toBe(toB64u(ctx.signer.pk));
    const engine: Engine = {
      verifyProof: (proof, pub) => ctx.zk.verify(proof, pub as never),
      rootsOf: async (c) => (await MerkleTree.fromLeaves(ctx.zk, c as never)).roots,
      circuit: ctx.verifier.circuit,
    };
    const report = await verifyBundle(bundle, engine);
    expect(report.ok).toBe(true);
    expect(report.tally?.counted).toBe(2);
    expect((await get('/api/polls/nosuchpoll/bundle')).status).toBe(404);
  }, 120000);

  it('a bundle of more than one page streams every entry in order', async () => {
    const p = await createTestPoll(ctx);
    for (let i = 0; i < 3; i++) await cast(ctx, p.pollId, [0]);
    // 1 poll + 3 joins + 3 ballots; revotes pad the log past one page of 500.
    for (let i = 0; i < 600; i++) {
      await ctx.ledger.append(p.pollId, 'revote', { nullifier: `0x${(i + 1).toString(16).padStart(64, '0')}`, ct: 'AAAA', sig: 'AAAA' });
    }
    const bundle = (await (await get(`/api/polls/${p.pollId}/bundle`)).json()) as { entries: { seq: number }[] };
    expect(bundle.entries.map((e) => e.seq)).toEqual(Array.from({ length: 607 }, (_, i) => i));
  }, 120000);
});
