import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@sealed/protocol/core', () => import('../../../protocol/src/core/index.js'));
vi.mock('@sealed/protocol/crypto', () => import('../../../protocol/src/crypto/index.js'));
vi.mock('@sealed/protocol/log', () => import('../../../protocol/src/log/index.js'));
vi.mock('@sealed/protocol/testing', () => import('../../../protocol/src/testing/index.js'));
vi.mock('@sealed/zk/node', () => import('../../../zk/src/node.js'));

import type { Checkpoint, LogEntry, Receipt } from '@sealed/protocol/core';
import { ZERO_HASH, checkReceipt, entryHash, verifyChain, verifyCheckpoint } from '@sealed/protocol/log';
import { createApp } from '../app.js';
import { closeSharedVerifier, createTestPoll, makeTestCtx, makeVoter, type TestCtx } from '../testing/harness.js';

let ctx: TestCtx;
let app: ReturnType<typeof createApp>;
beforeAll(async () => {
  ctx = await makeTestCtx();
  app = createApp(ctx);
}, 120000);
afterAll(async () => {
  await ctx.dispose();
  await closeSharedVerifier();
});

const hex = (n: number): string => `0x${n.toString(16).padStart(64, '0')}`;
const revote = (i: number) => ({ nullifier: hex(i + 1), ct: 'AAAA', sig: 'AAAA' });
type Page = { entries: LogEntry[]; checkpoint: Checkpoint };

async function fill(n: number): Promise<string> {
  const { pollId } = await createTestPoll(ctx);
  for (let i = 0; i < n; i++) await ctx.ledger.append(pollId, 'revote', revote(i));
  return pollId;
}
async function page(pollId: string, qs = ''): Promise<Page> {
  const res = await app.request(`/api/polls/${pollId}/entries${qs}`);
  expect(res.status).toBe(200);
  return (await res.json()) as Page;
}

describe('entries route', () => {
  it('entries page through a log and every page chains onto the previous one', async () => {
    const pollId = await fill(12);
    const all: LogEntry[] = [];
    let from = 0;
    for (;;) {
      const p = await page(pollId, `?from=${from}&limit=5`);
      if (p.entries.length === 0) break;
      const first = p.entries[0]!;
      expect(first.seq).toBe(from);
      expect(first.prev).toBe(from === 0 ? ZERO_HASH : all[from - 1]!.hash);
      expect(verifyChain(p.entries, from === 0 ? undefined : { from: { seq: from - 1, hash: all[from - 1]!.hash } }).ok).toBe(true);
      all.push(...p.entries);
      from += p.entries.length;
    }
    expect(all).toHaveLength(13);
    expect(verifyChain(all).ok).toBe(true);
    for (const e of all) expect(entryHash(e)).toBe(e.hash);
  });

  it('the checkpoint returned with a page is the latest and verifies under the server key', async () => {
    const pollId = await fill(3);
    const p = await page(pollId, '?limit=2');
    expect(p.entries).toHaveLength(2);
    expect(p.checkpoint.size).toBe(4);
    expect(p.checkpoint.poll_id).toBe(pollId);
    expect(verifyCheckpoint(p.checkpoint, ctx.signer.pk)).toBe(true);
    const next = await ctx.ledger.append(pollId, 'revote', revote(99));
    const q = await page(pollId, '?limit=2');
    expect(q.checkpoint.size).toBe(5);
    expect(q.checkpoint.head).toBe(next.entry.hash);
  });

  it('limit is capped at 500 and bad parameters are refused', async () => {
    const pollId = await fill(2);
    const p = await page(pollId, '?limit=100000');
    expect(p.entries.length).toBeLessThanOrEqual(500);
    for (const qs of ['?limit=0', '?limit=-1', '?limit=abc', '?limit=1.5', '?from=-1', '?from=x', '?from=1e3', '?limit=']) {
      const res = await app.request(`/api/polls/${pollId}/entries${qs}`);
      expect(res.status, qs).toBe(400);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('bad_request');
    }
  });

  it('from beyond the end returns an empty page with the checkpoint', async () => {
    const pollId = await fill(2);
    const p = await page(pollId, '?from=1000');
    expect(p.entries).toEqual([]);
    expect(p.checkpoint.size).toBe(3);
    expect(verifyCheckpoint(p.checkpoint, ctx.signer.pk)).toBe(true);
  });

  it('a receipt from a join appended through the ledger can be checked against the entries with checkReceipt', async () => {
    const { pollId } = await createTestPoll(ctx);
    const v = await makeVoter(ctx, pollId);
    const { receipt } = await ctx.ledger.append(pollId, 'join', { commitment: v.commitment }, { join: { commitment: v.commitment } });
    await ctx.ledger.append(pollId, 'revote', revote(1));
    const p = await page(pollId);
    const r = checkReceipt(receipt as Receipt, p.entries, p.checkpoint, ctx.signer.pk);
    expect(r).toEqual({ ok: true });
    const tampered = p.entries.map((e) => (e.seq === receipt.seq ? { ...e, hash: ZERO_HASH } : e));
    expect(checkReceipt(receipt as Receipt, tampered, p.checkpoint, ctx.signer.pk).ok).toBe(false);
  });

  it('etag changes after an append and if none match returns 304', async () => {
    const pollId = await fill(1);
    const res = await app.request(`/api/polls/${pollId}/entries`);
    const etag = res.headers.get('etag');
    expect(etag).toBeTruthy();
    expect(res.headers.get('cache-control')).toBe('no-cache');
    const same = await app.request(`/api/polls/${pollId}/entries`, { headers: { 'If-None-Match': etag! } });
    expect(same.status).toBe(304);
    expect(await same.text()).toBe('');
    expect(same.headers.get('etag')).toBe(etag);
    await ctx.ledger.append(pollId, 'revote', revote(50));
    const after = await app.request(`/api/polls/${pollId}/entries`, { headers: { 'If-None-Match': etag! } });
    expect(after.status).toBe(200);
    expect(after.headers.get('etag')).not.toBe(etag);
  });

  it('unknown poll is 404', async () => {
    for (const id of ['0000000000000000', 'nope', '_server']) {
      const res = await app.request(`/api/polls/${id}/entries`);
      expect(res.status, id).toBe(404);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('not_found');
    }
  });
});
