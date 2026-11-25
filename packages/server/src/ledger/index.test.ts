import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// `npm test` runs before the build, so the package entry points (which point at dist) do not
// exist yet. The code under test gets the sources of the same modules instead.
vi.mock('@sealed/protocol/core', () => import('../../../protocol/src/core/index.js'));
vi.mock('@sealed/protocol/crypto', () => import('../../../protocol/src/crypto/index.js'));
vi.mock('@sealed/protocol/log', () => import('../../../protocol/src/log/index.js'));
vi.mock('@sealed/protocol/testing', () => import('../../../protocol/src/testing/index.js'));
vi.mock('@sealed/zk/node', () => import('../../../zk/src/node.js'));

import { SealedError, pollIdDigest, toB64u } from '@sealed/protocol/core';
import type { LogEntry } from '@sealed/protocol/core';
import { SERVER_LOG_ID, verifyChain, verifyCheckpoint } from '@sealed/protocol/log';
import { makeTally } from '@sealed/protocol/testing';
import { createLedger } from './index.js';
import { closeSharedVerifier, createTestPoll, makeTestCtx, makeVoter, type TestCtx } from '../testing/harness.js';

let ctx: TestCtx;
beforeAll(async () => {
  ctx = await makeTestCtx();
}, 120000);
afterAll(async () => {
  await ctx.dispose();
  await closeSharedVerifier();
});

const hex = (n: number): string => `0x${n.toString(16).padStart(64, '0')}`;
const revote = (i: number) => ({ nullifier: hex(i + 1), ct: 'AAAA', sig: 'AAAA' });

async function join(c: TestCtx, pollId: string): Promise<string> {
  const v = await makeVoter(c, pollId);
  await c.ledger.append(pollId, 'join', { commitment: v.commitment }, { join: { commitment: v.commitment } });
  return v.commitment;
}

describe('ledger', () => {
  it('append assigns consecutive seqs under 50 concurrent appends to one poll', async () => {
    const { pollId } = await createTestPoll(ctx);
    const results = await Promise.all(Array.from({ length: 50 }, (_, i) => ctx.ledger.append(pollId, 'revote', revote(i))));
    expect(results.map((r) => r.entry.seq)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
    const entries = ctx.store.getEntries(pollId, 0, 100);
    expect(entries).toHaveLength(51);
    expect(verifyChain(entries)).toMatchObject({ ok: true, size: 51 });
    const head = ctx.store.getHead(pollId)!;
    expect(head.size).toBe(51);
    expect(verifyCheckpoint(head.checkpoint, ctx.signer.pk)).toBe(true);
    for (const r of results) expect(r.receipt.seq).toBe(r.entry.seq);
  });

  it('appends to two polls do not block each other', async () => {
    const a = await createTestPoll(ctx);
    const b = await createTestPoll(ctx);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let hold = false;
    const gated = createLedger({
      store: ctx.store,
      signer: ctx.signer,
      verifier: ctx.verifier,
      hasher: {
        pedersen: async (inputs) => {
          if (hold) await gate;
          return ctx.zk.pedersen(inputs);
        },
      },
      clock: ctx.clock,
      bus: ctx.bus,
    });
    const ca = await ctx.zk.commitment(hex(11));
    const cb = await ctx.zk.commitment(hex(12));
    hold = true;
    const order: string[] = [];
    const first = gated.append(a.pollId, 'join', { commitment: ca }, { join: { commitment: ca } }).then(() => order.push('a'));
    const queued = gated.append(a.pollId, 'revote', revote(1)).then(() => order.push('a2'));
    await new Promise((r) => setTimeout(r, 50));
    hold = false;
    await gated.append(b.pollId, 'join', { commitment: cb }, { join: { commitment: cb } }).then(() => order.push('b'));
    expect(order).toEqual(['b']);
    release();
    await Promise.all([first, queued]);
    expect(order).toEqual(['b', 'a', 'a2']);
  });

  it('memory state changes only after the database write succeeds', async () => {
    const { pollId } = await createTestPoll(ctx);
    let failing = false;
    const flaky = {
      ...ctx.store,
      appendEntry: (...args: Parameters<typeof ctx.store.appendEntry>) => {
        if (failing) throw new Error('disk full');
        return ctx.store.appendEntry(...args);
      },
    };
    const ledger = createLedger({ store: flaky, signer: ctx.signer, verifier: ctx.verifier, hasher: ctx.zk, clock: ctx.clock, bus: ctx.bus });
    const c1 = await ctx.zk.commitment(hex(21));
    const c2 = await ctx.zk.commitment(hex(22));
    await ledger.append(pollId, 'join', { commitment: c1 }, { join: { commitment: c1 } });
    const before = await ledger.rootHistory(pollId);
    const { roots } = await ctx.verifier.pedersenTree([c1, c2]);
    let events = 0;
    const off = ctx.bus.on(pollId, () => events++);
    failing = true;
    await expect(ledger.append(pollId, 'join', { commitment: c2 }, { join: { commitment: c2 } })).rejects.toThrow('disk full');
    off();
    expect(events).toBe(0);
    const after = await ledger.rootHistory(pollId);
    expect(after.current).toBe(before.current);
    expect(after.has(roots[1]!)).toBe(false);
    expect((await ledger.roll(pollId)).commitments).toEqual([c1]);
    expect(ledger.poll(pollId)!.rollSize).toBe(1);
    failing = false;
    await ledger.append(pollId, 'join', { commitment: c2 }, { join: { commitment: c2 } });
    const healed = await ledger.rootHistory(pollId);
    expect(healed.has(roots[1]!)).toBe(true);
    expect(healed.current).toBe(roots[1]);
  });

  it('root history accepts the root after every join and rejects an unknown root', async () => {
    const { pollId } = await createTestPoll(ctx);
    const empty = await ctx.ledger.rootHistory(pollId);
    const commitments: string[] = [];
    for (let i = 0; i < 4; i++) commitments.push(await join(ctx, pollId));
    const roll = await ctx.ledger.roll(pollId);
    const real = await ctx.verifier.pedersenTree(roll.commitments);
    expect(roll.commitments).toHaveLength(4);
    expect(roll.root).toBe(real.root);
    const history = await ctx.ledger.rootHistory(pollId);
    expect(real.roots).toHaveLength(4);
    for (const r of real.roots) expect(history.has(r)).toBe(true);
    expect(history.current).toBe(real.root);
    expect(history.has(empty.current)).toBe(false);
    expect(history.has(hex(12345))).toBe(false);
    expect(commitments).toHaveLength(4);
  });

  it('the server log gets a head entry for poll, close and tally and never contains a poll id', async () => {
    const before = ctx.store.getHead(SERVER_LOG_ID)?.size ?? 0;
    const p = await createTestPoll(ctx);
    expect(ctx.store.getHead(SERVER_LOG_ID)!.size).toBe(before + 1);
    await join(ctx, p.pollId);
    await ctx.ledger.append(p.pollId, 'revote', revote(1));
    expect(ctx.store.getHead(SERVER_LOG_ID)!.size).toBe(before + 1);
    const closed = await ctx.ledger.append(p.pollId, 'close', { closed: '2026-01-15T10:30Z', reason: 'organiser' }, { status: 'closed' });
    expect(ctx.store.getHead(SERVER_LOG_ID)!.size).toBe(before + 2);
    await ctx.ledger.append(p.pollId, 'unseal', { seal_sk: toB64u(p.sealSk) }, { revealSealSk: toB64u(p.sealSk) });
    expect(ctx.store.getHead(SERVER_LOG_ID)!.size).toBe(before + 2);
    const tally = await ctx.ledger.append(p.pollId, 'tally', makeTally(p.def, [[0, 0, 0]]), { status: 'unsealed' });
    const serverHead = ctx.store.getHead(SERVER_LOG_ID)!;
    expect(serverHead.size).toBe(before + 3);
    expect(verifyCheckpoint(serverHead.checkpoint, ctx.signer.pk)).toBe(true);
    expect(serverHead.checkpoint.poll_id).toBe(SERVER_LOG_ID);

    const entries = ctx.store.getEntries(SERVER_LOG_ID, 0, 1000);
    expect(verifyChain(entries)).toMatchObject({ ok: true });
    const mine = entries.slice(before) as unknown as { type: string; body: { poll: string; size: number; head: string } }[];
    expect(mine.map((e) => e.type)).toEqual(['head', 'head', 'head']);
    expect(mine.every((e) => e.body.poll === pollIdDigest(p.pollId))).toBe(true);
    expect(mine[1]!.body).toMatchObject({ size: closed.checkpoint.size, head: closed.entry.hash });
    expect(mine[2]!.body).toMatchObject({ size: tally.checkpoint.size, head: tally.entry.hash });
    expect(JSON.stringify(entries)).not.toContain(p.pollId);
    expect(JSON.stringify(ctx.store.getHead(SERVER_LOG_ID))).not.toContain(p.pollId);
  });

  it('a live poll gets its unseal entry right after the poll entry and keeps voting open', async () => {
    const p = await createTestPoll(ctx, { results: 'live' });
    const entries = ctx.store.getEntries(p.pollId, 0, 10);
    expect(entries.map((e: LogEntry) => e.type)).toEqual(['poll', 'unseal']);
    const view = ctx.ledger.poll(p.pollId)!;
    expect(view.status).toBe('open');
    expect(view.sealSk).toBe(toB64u(p.sealSk));
  });

  it('store conflicts become the error codes of the spec', async () => {
    const p = await createTestPoll(ctx);
    await expect(ctx.ledger.createPoll({ pollId: p.pollId, def: p.def, sealPk: p.sealPk, adminHash: p.adminHash })).rejects.toMatchObject({ code: 'poll_exists' });
    const c = await join(ctx, p.pollId);
    const err = await ctx.ledger.append(p.pollId, 'join', { commitment: c }, { join: { commitment: c } }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SealedError);
    expect(err).toMatchObject({ code: 'duplicate_commitment', status: 409 });
    await expect(ctx.ledger.append('0000000000000000', 'revote', revote(1))).rejects.toMatchObject({ code: 'not_found' });
  });

  it('isAdmin accepts the right token and rejects others', async () => {
    const p = await createTestPoll(ctx);
    const other = await createTestPoll(ctx);
    expect(ctx.ledger.isAdmin(p.pollId, p.adminToken)).toBe(true);
    expect(ctx.ledger.isAdmin(p.pollId, other.adminToken)).toBe(false);
    expect(ctx.ledger.isAdmin(p.pollId, undefined)).toBe(false);
    expect(ctx.ledger.isAdmin(p.pollId, '')).toBe(false);
    expect(ctx.ledger.isAdmin(p.pollId, 'not base64 !!')).toBe(false);
    expect(ctx.ledger.isAdmin(p.pollId, p.adminHash)).toBe(false);
    expect(ctx.ledger.isAdmin('0000000000000000', p.adminToken)).toBe(false);
  });

  it('ledger state is rebuilt identically after restart', async () => {
    const own = await makeTestCtx();
    try {
      const p = await createTestPoll(own);
      for (let i = 0; i < 3; i++) await join(own, p.pollId);
      const rollBefore = await own.ledger.roll(p.pollId);
      const rootsBefore = await own.verifier.pedersenTree(rollBefore.commitments);
      const viewBefore = own.ledger.poll(p.pollId);
      const entriesBefore = own.store.getEntries(p.pollId, 0, 100);
      const headBefore = own.store.getHead(p.pollId);
      const next = await own.restart();
      const rollAfter = await next.ledger.roll(p.pollId);
      expect(rollAfter).toEqual(rollBefore);
      const history = await next.ledger.rootHistory(p.pollId);
      for (const r of rootsBefore.roots) expect(history.has(r)).toBe(true);
      expect(history.current).toBe(rollBefore.root);
      expect(next.ledger.poll(p.pollId)).toEqual(viewBefore);
      expect(next.store.getEntries(p.pollId, 0, 100)).toEqual(entriesBefore);
      expect(next.store.getHead(p.pollId)).toEqual(headBefore);
      expect(next.signer.keyId).toBe(own.signer.keyId);
      const more = await join(next, p.pollId);
      expect((await next.ledger.roll(p.pollId)).commitments.at(-1)).toBe(more);
      await next.dispose();
    } finally {
      await own.dispose();
    }
  });
});
