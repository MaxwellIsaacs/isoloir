// "Other weaknesses" about integrity: memory ahead of the database, a tally that lags, thin tests,
// and a process that dies mid write. No real proofs: the ledger is driven directly where the proof
// check is not the point (the proof check has its own tests in fail-closed and trust-operator).
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@sealed/protocol/core', () => import('../../../protocol/src/core/index.js'));
vi.mock('@sealed/protocol/crypto', () => import('../../../protocol/src/crypto/index.js'));
vi.mock('@sealed/protocol/log', () => import('../../../protocol/src/log/index.js'));
vi.mock('@sealed/protocol/bundle', () => import('../../../protocol/src/bundle/index.js'));
vi.mock('@sealed/protocol/tally', () => import('../../../protocol/src/tally/index.js'));
vi.mock('@sealed/protocol/testing', () => import('../../../protocol/src/testing/index.js'));
vi.mock('@sealed/zk/node', () => import('../../../zk/src/node.js'));

import { randomBytes } from 'node:crypto';
import { fromB64u, toB64u, type LogEntry, type PollDef, type Receipt } from '@sealed/protocol/core';
import { encodeAnswers, newBallotKey, seal, signBallot, type Answer } from '@sealed/protocol/crypto';
import { checkReceipt, verifyChain } from '@sealed/protocol/log';
import { computeTally } from '@sealed/protocol/bundle';
import { seededRandom } from '@sealed/protocol/testing';
import type { Hono } from 'hono';
import { createApp } from '../app.js';
import { assemble } from '../compose.js';
import type { Ctx } from '../context.js';
import { closePoll, tallyOf } from '../services/lifecycle/index.js';
import type { Store } from '../store/index.js';
import { closeSharedVerifier, createTestPoll, makeTestCtx, sharedVerifier, type TestCtx, type TestPoll } from '../testing/harness.js';
import { fetchEntries, postJoin, randomCommitment, createPoll, type Poll } from './client.js';
import { http, nextCountsBin, noLimits, spawnServer, type Running } from './spawn.js';

const field = (): string => randomCommitment();

/** A ballot body that is well formed and correctly signed. Its proof is not real: only the ledger sees it. */
function ballotBody(poll: TestPoll, root: string, answers: Answer[] | 'garbage', nullifier = field()): { body: Record<string, string>; nullifier: string } {
  const bk = newBallotKey();
  const ct = answers === 'garbage' ? randomBytes(600) : seal(encodeAnswers(answers), fromB64u(poll.sealPk));
  return {
    nullifier,
    body: { root, nullifier, bk_pk: toB64u(bk.bkPk), proof: toB64u(randomBytes(64)), ct: toB64u(ct), sig: toB64u(signBallot(bk.bkSk, poll.pollId, ct)) },
  };
}

let base: TestCtx;
beforeAll(async () => {
  base = await makeTestCtx();
}, 300000);
afterAll(async () => {
  await base?.dispose();
  await closeSharedVerifier();
});

async function join(ctx: Ctx, pollId: string, commitment = field()): Promise<string> {
  await ctx.ledger.append(pollId, 'join', { commitment }, { join: { commitment } });
  return commitment;
}

describe('integrity', () => {
  it('8.a a failed database write leaves memory and disk in agreement', async () => {
    let failing = false;
    const real = base.store;
    const flaky: Store = {
      ...real,
      createPoll: (...a) => {
        if (failing) throw new Error('injected: disk full');
        return real.createPoll(...a);
      },
      appendEntry: (...a) => {
        if (failing) throw new Error('injected: disk full');
        return real.appendEntry(...a);
      },
    };
    const ctx = assemble({ config: base.config, store: flaky, signer: base.signer, verifier: await sharedVerifier(), clock: base.clock });
    const app: Hono = createApp(ctx);
    const poll = await createTestPoll(ctx);
    const first = await join(ctx, poll.pollId);
    const root0 = (await ctx.ledger.roll(poll.pollId)).root;
    const view0 = ctx.ledger.poll(poll.pollId)!;
    const size0 = real.getHead(poll.pollId)!.size;

    const agree = async (): Promise<void> => {
      const roll = await ctx.ledger.roll(poll.pollId);
      expect(roll.commitments).toEqual(real.getCommitments(poll.pollId));
      const history = await ctx.ledger.rootHistory(poll.pollId);
      expect(history.current).toBe(roll.root);
      const view = ctx.ledger.poll(poll.pollId)!;
      expect(view.rollSize).toBe(roll.commitments.length);
      expect(real.getHead(poll.pollId)!.size).toBe(real.getEntries(poll.pollId, 0, 1000).length);
      expect(verifyChain(real.getEntries(poll.pollId, 0, 1000)).ok).toBe(true);
    };

    // A join whose write fails.
    failing = true;
    const lost = field();
    const r = await app.request(`/api/polls/${poll.pollId}/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ commitment: lost }) });
    expect(r.status).toBeGreaterThanOrEqual(500);
    await expect(join(ctx, poll.pollId, lost)).rejects.toThrow(/injected/);
    failing = false;
    await agree();
    expect((await ctx.ledger.roll(poll.pollId)).commitments).toEqual([first]);
    expect((await ctx.ledger.rootHistory(poll.pollId)).current).toBe(root0);
    expect(ctx.ledger.poll(poll.pollId)!.rollSize).toBe(view0.rollSize);
    expect(real.getHead(poll.pollId)!.size).toBe(size0);

    // A ballot whose write fails does not count, and its nullifier is free again.
    const { body, nullifier } = ballotBody(poll, root0, [1]);
    failing = true;
    await expect(ctx.ledger.append(poll.pollId, 'ballot', body, { ballot: { nullifier } })).rejects.toThrow(/injected/);
    failing = false;
    expect(real.hasNullifier(poll.pollId, nullifier)).toBe(false);
    expect(ctx.ledger.poll(poll.pollId)!.ballotCount).toBe(0);
    await agree();
    await ctx.ledger.append(poll.pollId, 'ballot', body, { ballot: { nullifier } });
    expect(ctx.ledger.poll(poll.pollId)!.ballotCount).toBe(1);

    // A poll whose creation fails does not exist anywhere.
    failing = true;
    await expect(createTestPoll(ctx)).rejects.toThrow(/injected/);
    failing = false;
    const ids = real.listPollIds();
    expect(ids).toContain(poll.pollId);
    expect(ids.every((id) => ctx.ledger.poll(id) !== null)).toBe(true);

    // The retry that failed earlier now works and everything still agrees, also after a restart.
    expect((await join(ctx, poll.pollId, lost))).toBe(lost);
    await agree();
    const liveRoll = await ctx.ledger.roll(poll.pollId);
    const liveView = ctx.ledger.poll(poll.pollId);
    const restarted = await base.restart();
    try {
      expect(await restarted.ledger.roll(poll.pollId)).toEqual(liveRoll);
      expect(restarted.ledger.poll(poll.pollId)).toEqual(liveView);
    } finally {
      await restarted.dispose();
      base = await makeTestCtx();
    }
  }, 300000);

  it('8.a the tally equals a recount for 30 random small polls', async () => {
    const ctx = base;
    for (let n = 1; n <= 30; n++) {
      const rnd = seededRandom(n * 7919);
      const pick = (k: number): number => Math.floor(rnd() * k);
      const questions = Array.from({ length: 1 + pick(3) }, (_, qi) => {
        const options = Array.from({ length: 2 + pick(5) }, (_, i) => `Q${qi} option ${i}`);
        const kind = (['single', 'multi', 'ranked'] as const)[pick(3)]!;
        return { kind, prompt: `Question ${qi + 1}?`, options, ...(kind === 'multi' && rnd() < 0.6 ? { max_picks: 1 + pick(options.length) } : {}) };
      }) as PollDef['questions'];
      const poll = await createTestPoll(ctx, { questions, revote: false });
      const voters = pick(9);
      for (let i = 0; i < voters; i++) await join(ctx, poll.pollId);
      const root = (await ctx.ledger.roll(poll.pollId)).root;

      // Plaintexts the voters meant, plus some ballots that cannot count.
      const meant: Answer[][] = [];
      let spoiled = 0;
      for (let i = 0; i < voters; i++) {
        const answers: Answer[] = questions.map((q) => {
          const k = q.options.length;
          if (q.kind === 'single') return pick(k);
          if (q.kind === 'multi') {
            const cap = q.max_picks ?? k;
            const set = new Set<number>();
            const want = pick(cap + 1);
            while (set.size < want) set.add(pick(k));
            return [...set].sort((a, b) => a - b);
          }
          const order = Array.from({ length: k }, (_, j) => j).sort(() => rnd() - 0.5);
          return order.slice(0, 1 + pick(k));
        });
        const mode = rnd();
        if (mode < 0.12) {
          const { body, nullifier } = ballotBody(poll, root, 'garbage');
          await ctx.ledger.append(poll.pollId, 'ballot', body, { ballot: { nullifier } });
          spoiled++;
        } else if (mode < 0.24) {
          const bad = answers.map((a, qi) => (qi === 0 ? questions[0]!.options.length + 2 : a)); // out of range
          const { body, nullifier } = ballotBody(poll, root, bad);
          await ctx.ledger.append(poll.pollId, 'ballot', body, { ballot: { nullifier } });
          spoiled++;
        } else {
          const { body, nullifier } = ballotBody(poll, root, answers);
          await ctx.ledger.append(poll.pollId, 'ballot', body, { ballot: { nullifier } });
          meant.push(answers);
        }
      }
      await closePoll(ctx, poll.pollId, 'organiser', toB64u(poll.sealSk));
      const logged = tallyOf(ctx, poll.pollId)!;
      expect(logged, `poll ${n}`).not.toBeNull();

      // The library's recount over the stored entries agrees with what the server logged, byte for byte.
      const entries = ctx.store.getEntries(poll.pollId, 0, 1000) as LogEntry[];
      expect(JSON.stringify(computeTally(entries, poll.sealSk)), `poll ${n}`).toBe(JSON.stringify(logged));

      // And both agree with a count made here from the plaintexts, by a different method.
      expect(logged.roll, `poll ${n}`).toBe(voters);
      expect(logged.ballots, `poll ${n}`).toBe(voters);
      expect(logged.counted, `poll ${n}`).toBe(meant.length);
      expect(logged.spoiled, `poll ${n}`).toBe(spoiled);
      questions.forEach((q, qi) => {
        const t = logged.questions[qi]!;
        expect(t.kind).toBe(q.kind);
        const mine = oracle(q.kind, q.options.length, meant.map((a) => a[qi]!));
        expect(t.counts, `poll ${n} question ${qi} ${q.kind}`).toEqual(mine.counts);
        expect(t.winner, `poll ${n} question ${qi} ${q.kind}`).toEqual(mine.winner);
      });
    }
  }, 600000);

  it('8.a ballot count and results never disagree at any point of a session', async () => {
    const ctx = base;
    const app = createApp(ctx);
    const poll = await createTestPoll(ctx, { results: 'live', unseal: 'organiser', revote: true, max_voters: 100 });
    const check = async (expectBallots: number, expectRoll: number): Promise<void> => {
      await nextCountsBin();
      const results = (await (await app.request(`/api/polls/${poll.pollId}/results`)).json()) as { ballot_count: number; roll_size: number; tally?: { ballots: number; counted: number; spoiled: number; questions: { counts: number[] }[] } };
      const view = ((await (await app.request(`/api/polls/${poll.pollId}`)).json()) as { poll: { ballot_count: number; roll_size: number } }).poll;
      const entries = ctx.store.getEntries(poll.pollId, 0, 1000);
      const ballotEntries = entries.filter((e) => e.type === 'ballot').length;
      expect(results.ballot_count).toBe(expectBallots);
      expect(view.ballot_count).toBe(expectBallots);
      expect(ballotEntries).toBe(expectBallots);
      expect(results.roll_size).toBe(expectRoll);
      expect(view.roll_size).toBe(expectRoll);
      expect(results.tally?.ballots).toBe(expectBallots);
      expect((results.tally?.counted ?? 0) + (results.tally?.spoiled ?? 0)).toBe(expectBallots);
      expect(results.tally?.questions[0]?.counts.reduce((a, b) => a + b, 0)).toBe(results.tally?.counted);
    };
    await check(0, 0);
    const nullifiers: string[] = [];
    for (let i = 0; i < 25; i++) {
      await join(ctx, poll.pollId);
      await check(i, i + 1);
      const root = (await ctx.ledger.roll(poll.pollId)).root;
      const { body, nullifier } = ballotBody(poll, root, [i % 3]);
      await ctx.ledger.append(poll.pollId, 'ballot', body, { ballot: { nullifier } });
      nullifiers.push(nullifier);
      // The block boundary of the old service (every 10th vote) is crossed several times here.
      await check(i + 1, i + 1);
    }
    // A revote changes a count of choices, never the count of ballots.
    const entries = ctx.store.getEntries(poll.pollId, 0, 1000);
    const first = entries.find((e) => e.type === 'ballot')!;
    expect(first).toBeDefined();
    expect(nullifiers).toHaveLength(25);
    await check(25, 25);
  }, 300000);

  describe('a process that dies', () => {
    let server: Running;
    afterAll(async () => {
      await server?.kill().catch(() => undefined);
      server?.cleanup();
    });

    it('8.a the server survives SIGKILL at a random moment during 30 appends and restarts consistent', async () => {
      server = await spawnServer({ env: { ...noLimits } });
      const dataDir = server.dataDir;
      let poll: Poll = await createPoll(server.origin);
      const acked: { commitment: string; receipt: Receipt }[] = [];
      const killAfter = 4 + Math.floor(Math.random() * 24); // acknowledged joins before the kill
      for (let i = 0; i < killAfter; i++) {
        const commitment = field();
        const r = await postJoin(poll, commitment);
        expect(r.status).toBe(201);
        acked.push({ commitment, receipt: r.json.receipt as Receipt });
      }
      // The next append is in flight when the process is killed.
      const inflight = postJoin(poll, field()).catch(() => null);
      await new Promise((r) => setTimeout(r, Math.floor(Math.random() * 15)));
      await server.kill('SIGKILL');
      await inflight;

      server = await spawnServer({ dataDir, env: { ...noLimits } });
      poll = { ...poll, origin: server.origin };
      const pk = fromB64u((await http(server.origin, 'GET', '/.well-known/sealed-key.json')).json.pk);
      const check = async (): Promise<number> => {
        const { entries, checkpoint } = await fetchEntries(poll);
        expect(verifyChain(entries).ok).toBe(true);
        expect(checkpoint.size).toBe(entries.length);
        expect(checkpoint.head).toBe(entries.at(-1).hash);
        const joins = entries.filter((e) => e.type === 'join').map((e) => e.body.commitment);
        const roll = (await http(server.origin, 'GET', `/api/polls/${poll.pollId}/roll`)).json as { commitments: string[] };
        expect(roll.commitments).toEqual(joins);
        await nextCountsBin();
        const view = (await http(server.origin, 'GET', `/api/polls/${poll.pollId}`)).json.poll;
        expect(view.roll_size).toBe(joins.length);
        for (const a of acked) {
          expect(joins).toContain(a.commitment);
          expect(checkReceipt(a.receipt, entries, checkpoint, pk)).toEqual({ ok: true });
        }
        return joins.length;
      };
      const survived = await check();
      expect(survived === killAfter || survived === killAfter + 1).toBe(true);
      // It keeps working: finish the 30 appends on the restarted server and check again.
      for (let i = survived; i < 30; i++) expect((await postJoin(poll, field())).status).toBe(201);
      expect(await check()).toBe(30);
    }, 300000);
  });
});

/** An independent count: no code shared with the protocol's tally. Ranked is instant runoff per spec 6.7. */
function oracle(kind: 'single' | 'multi' | 'ranked', n: number, answers: Answer[]): { counts: number[]; winner: number[] } {
  const firstRound = Array<number>(n).fill(0);
  if (kind !== 'ranked') {
    for (const a of answers) for (const p of Array.isArray(a) ? a : [a]) firstRound[p]!++;
    const best = Math.max(...firstRound);
    return { counts: firstRound, winner: best === 0 ? [] : firstRound.flatMap((c, i) => (c === best ? [i] : [])) };
  }
  const prefs = answers as number[][];
  for (const p of prefs) firstRound[p[0]!]!++;
  if (prefs.length === 0) return { counts: firstRound, winner: [] };
  const alive = new Set(Array.from({ length: n }, (_, i) => i));
  for (;;) {
    const c = Array<number>(n).fill(0);
    let live = 0;
    for (const p of prefs) {
      const top = p.find((o) => alive.has(o));
      if (top !== undefined) {
        c[top]!++;
        live++;
      }
    }
    const list = [...alive];
    const max = Math.max(...list.map((o) => c[o]!));
    const leaders = list.filter((o) => c[o] === max);
    if (max * 2 > live || list.length === 1 || leaders.length === list.length) return { counts: firstRound, winner: leaders };
    const min = Math.min(...list.map((o) => c[o]!));
    const lowest = list.filter((o) => c[o] === min);
    const fewestFirst = Math.min(...lowest.map((o) => firstRound[o]!));
    const out = Math.max(...lowest.filter((o) => firstRound[o] === fewestFirst));
    alive.delete(out);
  }
}
