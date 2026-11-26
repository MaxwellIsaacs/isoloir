import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// `npm test` runs before the build, so the package entry points do not exist yet.
vi.mock('@sealed/protocol/core', () => import('../../../protocol/src/core/index.js'));
vi.mock('@sealed/protocol/crypto', () => import('../../../protocol/src/crypto/index.js'));
vi.mock('@sealed/protocol/log', () => import('../../../protocol/src/log/index.js'));
vi.mock('@sealed/protocol/testing', () => import('../../../protocol/src/testing/index.js'));
vi.mock('@sealed/zk/node', () => import('../../../zk/src/node.js'));

import { readFileSync } from 'node:fs';
import { fromB64u, minuteStamp, toB64u } from '@sealed/protocol/core';
import type { Ballot, LogEntry, Receipt } from '@sealed/protocol/core';
import { newBallotKey, signBallot } from '@sealed/protocol/crypto';
import { checkReceipt } from '@sealed/protocol/log';
import type { Hono } from 'hono';
import { createApp } from '../app.js';
import type { Ctx } from '../context.js';
import { closeSharedVerifier, createTestPoll, makeTestCtx, makeVoter, type Credential, type TestCtx, type TestVoter } from '../testing/harness.js';

const ANSWERS = [0];
const PROOF_LEN = fromB64u((JSON.parse(readFileSync(new URL('../../../zk/artifacts/selftest.json', import.meta.url), 'utf8')) as { proof_b64u: string }).proof_b64u).length;

let ctx: TestCtx;
let app: Hono;

beforeAll(async () => {
  ctx = await makeTestCtx();
  app = createApp(ctx);
}, 300000);
afterAll(async () => {
  await ctx.dispose();
  await closeSharedVerifier();
});

async function join(pollId: string, voter: TestVoter): Promise<void> {
  await ctx.ledger.append(pollId, 'join', { commitment: voter.commitment }, { join: { commitment: voter.commitment } });
}

async function post(path: string, body: unknown, a: Hono = app): Promise<{ status: number; json: { error: { code: string }; receipt: Receipt } }> {
  const res = await a.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, json: (await res.json()) as { error: { code: string }; receipt: Receipt } };
}

const ballotPath = (pollId: string) => `/api/polls/${pollId}/ballots`;
const count = (pollId: string) => ctx.ledger.poll(pollId)!.ballotCount;
const logSize = (pollId: string) => ctx.store.getHead(pollId)!.size;

function roll(pollId: string): Promise<{ commitments: string[]; root: string }> {
  return ctx.ledger.roll(pollId);
}

function garbage(n = PROOF_LEN): string {
  const b = new Uint8Array(n);
  for (let i = 0; i < n; i++) b[i] = (i * 31 + 7) & 255;
  return toB64u(b);
}

function wrap(verifyCredential: Ctx['verifier']['verifyCredential']): Hono {
  return createApp({ ...ctx, verifier: { ...ctx.verifier, verifyCredential } });
}

function withNullifier(n: string): string {
  return `0x${(BigInt(n) + 1n).toString(16).padStart(64, '0')}`;
}

// One poll with three voters on one roll; their credentials are made once and shared.
let main: { pollId: string; voters: TestVoter[]; creds: Credential[] };
let mainBallots: Ballot[];

describe('ballot intake', () => {
  beforeAll(async () => {
    const poll = await createTestPoll(ctx);
    const voters = [await makeVoter(ctx, poll.pollId), await makeVoter(ctx, poll.pollId), await makeVoter(ctx, poll.pollId)];
    for (const v of voters) await join(poll.pollId, v);
    const r = await roll(poll.pollId);
    const creds: Credential[] = [];
    for (const v of voters.slice(0, 3)) creds.push(await v.credential(r)); // 3 real proofs
    main = { pollId: poll.pollId, voters, creds };
    mainBallots = voters.map((v, i) => v.ballot(creds[i]!, ANSWERS));
  }, 300000);

  it('garbage proof bytes of the right length are refused with invalid_proof and nothing is written', async () => {
    const key = newBallotKey();
    const ct = fromB64u(mainBallots[0]!.ct);
    const body: Ballot = { ...mainBallots[0]!, bk_pk: toB64u(key.bkPk), sig: toB64u(signBallot(key.bkSk, main.pollId, ct)), proof: garbage() };
    const before = logSize(main.pollId);
    const res = await post(ballotPath(main.pollId), body);
    expect(res.status).toBe(400);
    expect(res.json.error.code).toBe('invalid_proof');
    expect(count(main.pollId)).toBe(0);
    expect(logSize(main.pollId)).toBe(before);
  });

  it('a valid proof presented with another ballot key is refused', async () => {
    const key = newBallotKey();
    const ct = fromB64u(mainBallots[0]!.ct);
    const body: Ballot = { ...mainBallots[0]!, bk_pk: toB64u(key.bkPk), sig: toB64u(signBallot(key.bkSk, main.pollId, ct)) };
    const res = await post(ballotPath(main.pollId), body);
    expect(res.json.error.code).toBe('invalid_proof');
    expect(count(main.pollId)).toBe(0);
  });

  it('a valid proof presented for another poll is refused', async () => {
    // A voter of another poll joins both polls, and the other poll gets the same members in the
    // same order, so both rolls share one root and only the scope differs.
    const other = await createTestPoll(ctx);
    const outsider = await makeVoter(ctx, other.pollId);
    await join(main.pollId, outsider);
    for (const v of [...main.voters, outsider]) await join(other.pollId, v);
    const otherRoll = await roll(other.pollId);
    expect(otherRoll.root).toBe((await roll(main.pollId)).root);
    const foreign = await outsider.credential(otherRoll); // a real proof, for the other poll's scope
    const base = outsider.ballot(foreign, ANSWERS);
    const sig = toB64u(signBallot(outsider.bkSk, main.pollId, fromB64u(base.ct)));
    const res = await post(ballotPath(main.pollId), { ...base, sig });
    expect(res.status).toBe(400);
    expect(res.json.error.code).toBe('invalid_proof');
    expect(count(main.pollId)).toBe(0);
  });

  it('a valid proof with a changed nullifier is refused', async () => {
    const res = await post(ballotPath(main.pollId), { ...mainBallots[0]!, nullifier: withNullifier(mainBallots[0]!.nullifier) });
    expect(res.json.error.code).toBe('invalid_proof');
    expect(count(main.pollId)).toBe(0);
  });

  it('a root that was never a root of this poll is refused with unknown_root', async () => {
    const res = await post(ballotPath(main.pollId), { ...mainBallots[0]!, root: withNullifier(mainBallots[0]!.root) });
    expect(res.status).toBe(400);
    expect(res.json.error.code).toBe('unknown_root');
  });

  it('a ballot with a bad signature is refused before the verifier is called', async () => {
    const spy = vi.fn(ctx.verifier.verifyCredential);
    const sig = fromB64u(mainBallots[0]!.sig).slice();
    sig[0] = sig[0]! ^ 1;
    const res = await post(ballotPath(main.pollId), { ...mainBallots[0]!, sig: toB64u(sig) }, wrap(spy));
    expect(res.json.error.code).toBe('invalid_signature');
    expect(spy).not.toHaveBeenCalled();
    expect(count(main.pollId)).toBe(0);
  });

  it('when the verifier throws the answer is 503 verifier_unavailable and the log is unchanged', async () => {
    const before = logSize(main.pollId);
    const res = await post(
      ballotPath(main.pollId),
      mainBallots[2],
      wrap(async () => {
        throw new Error('backend down');
      }),
    );
    expect(res.status).toBe(503);
    expect(res.json.error.code).toBe('verifier_unavailable');
    expect(logSize(main.pollId)).toBe(before);
    expect(count(main.pollId)).toBe(0);
  });

  it('a verifier that returns a truthy non boolean is not accepted', async () => {
    for (const value of [1, 'true']) {
      const res = await post(ballotPath(main.pollId), mainBallots[2], wrap((async () => value) as unknown as Ctx['verifier']['verifyCredential']));
      expect(res.status).toBe(400);
      expect(res.json.error.code).toBe('invalid_proof');
    }
    expect(count(main.pollId)).toBe(0);
  });

  it('a real ballot is accepted and its receipt verifies', async () => {
    const res = await post(ballotPath(main.pollId), mainBallots[0]);
    expect(res.status).toBe(201);
    expect(count(main.pollId)).toBe(1);
    const entries: LogEntry[] = ctx.store.getEntries(main.pollId, 0, 100);
    const latest = ctx.store.getHead(main.pollId)!.checkpoint;
    expect(checkReceipt(res.json.receipt, entries, latest, ctx.signer.pk)).toEqual({ ok: true });
    expect(entries[res.json.receipt.seq]!.type).toBe('ballot');
  });

  it('the same nullifier twice is refused with duplicate_nullifier', async () => {
    const res = await post(ballotPath(main.pollId), mainBallots[0]);
    expect(res.status).toBe(409);
    expect(res.json.error.code).toBe('duplicate_nullifier');
    expect(count(main.pollId)).toBe(1);
  });

  it('two identical valid ballots sent at once produce exactly one entry', async () => {
    const [a, b] = await Promise.all([post(ballotPath(main.pollId), mainBallots[1]), post(ballotPath(main.pollId), mainBallots[1])]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect([a, b].find((r) => r.status === 409)!.json.error.code).toBe('duplicate_nullifier');
    expect(count(main.pollId)).toBe(2);
    const ballots = ctx.store.getEntries(main.pollId, 0, 100).filter((e) => e.type === 'ballot' && (e.body as Ballot).nullifier === mainBallots[1]!.nullifier);
    expect(ballots).toHaveLength(1);
  });

  it('an old root from before later joins is still accepted', async () => {
    const poll = await createTestPoll(ctx);
    const first = await makeVoter(ctx, poll.pollId);
    await join(poll.pollId, first);
    const oldRoll = await roll(poll.pollId);
    const cred = await first.credential(oldRoll); // real proof
    for (let i = 0; i < 2; i++) await join(poll.pollId, await makeVoter(ctx, poll.pollId));
    expect((await roll(poll.pollId)).root).not.toBe(oldRoll.root);
    const res = await post(ballotPath(poll.pollId), first.ballot(cred, ANSWERS));
    expect(res.status).toBe(201);
    expect(count(poll.pollId)).toBe(1);
  });

  it('a ballot to a closed poll is refused with closed', async () => {
    const poll = await createTestPoll(ctx);
    const voter = await makeVoter(ctx, poll.pollId);
    await join(poll.pollId, voter);
    const r = await roll(poll.pollId);
    await ctx.ledger.append(poll.pollId, 'close', { closed: minuteStamp(ctx.clock()), reason: 'organiser' }, { status: 'closed' });
    const spy = vi.fn(ctx.verifier.verifyCredential);
    const body: Ballot = { ...mainBallots[0]!, root: r.root, proof: garbage() };
    const res = await post(ballotPath(poll.pollId), body, wrap(spy));
    expect(res.status).toBe(410);
    expect(res.json.error.code).toBe('closed');
    expect(spy).not.toHaveBeenCalled();
    expect((await post(ballotPath('0000000000000000'), body)).json.error.code).toBe('not_found');
  });

  it('a ballot after the closing minute is refused even before the close entry exists', async () => {
    const closes = minuteStamp(new Date(ctx.clock().getTime() + 5 * 60_000));
    const poll = await createTestPoll(ctx, { closes });
    const voter = await makeVoter(ctx, poll.pollId);
    await join(poll.pollId, voter);
    const r = await roll(poll.pollId);
    const key = newBallotKey();
    const sig = toB64u(signBallot(key.bkSk, poll.pollId, fromB64u(mainBallots[0]!.ct)));
    const body: Ballot = { ...mainBallots[0]!, root: r.root, bk_pk: toB64u(key.bkPk), sig, proof: garbage() };
    expect((await post(ballotPath(poll.pollId), body)).json.error.code).toBe('invalid_proof');
    ctx.testClock.advance(5 * 60_000);
    try {
      const res = await post(ballotPath(poll.pollId), body);
      expect(res.status).toBe(410);
      expect(res.json.error.code).toBe('closed');
      expect(ctx.ledger.poll(poll.pollId)!.status).toBe('open');
    } finally {
      ctx.testClock.advance(-5 * 60_000);
    }
  });

  it('oversized and malformed bodies are refused with bad_request without calling the verifier', async () => {
    const spy = vi.fn(ctx.verifier.verifyCredential);
    const w = wrap(spy);
    const good = mainBallots[2]!;
    const bad: unknown[] = [
      { ...good, proof: garbage(PROOF_LEN - 1) },
      { ...good, proof: garbage(PROOF_LEN + 1) },
      { ...good, bk_pk: toB64u(new Uint8Array(31)) },
      { ...good, sig: toB64u(new Uint8Array(63)) },
      { ...good, ct: toB64u(new Uint8Array(72 + 512 - 1)) },
      { ...good, ct: toB64u(new Uint8Array(72)) },
      { ...good, ct: toB64u(new Uint8Array(72 + 8192 + 512)) },
      { ...good, ct: toB64u(new Uint8Array(72 + 700)) },
      { ...good, root: `0x${'ff'.repeat(32)}` },
      { ...good, nullifier: `0x${'ff'.repeat(32)}` },
      { ...good, nullifier: 'nope' },
      { ...good, extra: 1 },
      { ...good, proof: undefined },
      { ...good, proof: '***' },
      [],
      'text',
    ];
    for (const body of bad) {
      const res = await post(ballotPath(main.pollId), body, w);
      expect(res.status, JSON.stringify(Object.keys(body as object))).toBe(400);
      expect(res.json.error.code).toBe('bad_request');
    }
    const notJson = await w.request(ballotPath(main.pollId), { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{' });
    expect(notJson.status).toBe(400);
    const huge = await post(ballotPath(main.pollId), { ...good, ct: 'A'.repeat(70_000) }, w);
    expect(huge.status).toBe(413);
    expect(spy).not.toHaveBeenCalled();
  });

  it('revote is accepted only when allowed and only under the original ballot key', async () => {
    const no = await createTestPoll(ctx, { revote: false });
    const noRes = await post(`/api/polls/${no.pollId}/revotes`, { nullifier: mainBallots[0]!.nullifier, ct: mainBallots[0]!.ct, sig: mainBallots[0]!.sig });
    expect(noRes.status).toBe(400);
    expect(noRes.json.error.code).toBe('bad_request');

    const poll = await createTestPoll(ctx, { revote: true });
    const voter = await makeVoter(ctx, poll.pollId);
    await join(poll.pollId, voter);
    const cred = await voter.credential(await roll(poll.pollId)); // real proof
    const url = `/api/polls/${poll.pollId}/revotes`;
    const unknown = await post(url, voter.revote(cred, [1]));
    expect(unknown.status).toBe(404);
    expect((await post(ballotPath(poll.pollId), voter.ballot(cred, ANSWERS))).status).toBe(201);

    const good = voter.revote(cred, [1]);
    const stranger = newBallotKey();
    const forged = { ...good, sig: toB64u(signBallot(stranger.bkSk, poll.pollId, fromB64u(good.ct))) };
    const refused = await post(url, forged);
    expect(refused.json.error.code).toBe('invalid_signature');
    const before = logSize(poll.pollId);
    expect(logSize(poll.pollId)).toBe(before);

    const ok = await post(url, good);
    expect(ok.status).toBe(201);
    expect(ctx.store.getEntries(poll.pollId, 0, 100).at(-1)!.type).toBe('revote');
    expect(count(poll.pollId)).toBe(1);
  });

  it('twenty valid ballots sent concurrently are all accepted and other polls stay responsive', async () => {
    const poll = await createTestPoll(ctx);
    const other = await createTestPoll(ctx);
    const voters: TestVoter[] = [];
    for (let i = 0; i < 20; i++) {
      const v = await makeVoter(ctx, poll.pollId);
      voters.push(v);
      await join(poll.pollId, v);
    }
    const r = await roll(poll.pollId);
    const bodies: Ballot[] = [];
    for (const v of voters) bodies.push(v.ballot(await v.credential(r), ANSWERS)); // 20 real proofs, one at a time
    const pending = Promise.all(bodies.map((b) => post(ballotPath(poll.pollId), b)));
    const times: number[] = [];
    for (let i = 0; i < 5; i++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const t0 = performance.now();
      const res = await app.request(`/api/polls/${other.pollId}`);
      times.push(performance.now() - t0);
      expect(res.status).toBeLessThan(500);
    }
    const results = await pending;
    expect(results.map((x) => x.status)).toEqual(Array(20).fill(201));
    expect(count(poll.pollId)).toBe(20);
    expect(Math.max(...times)).toBeLessThan(500);
  }, 600000);
});

