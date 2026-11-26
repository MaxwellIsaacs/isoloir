// Finding 2 of legacy/REVIEW.md: "trust the operator". The roll, the proofs and the whole log are
// public, a voter holds a signed receipt, and any rewrite shows. Real proofs: three, built once.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@sealed/protocol/core', () => import('../../../protocol/src/core/index.js'));
vi.mock('@sealed/protocol/crypto', () => import('../../../protocol/src/crypto/index.js'));
vi.mock('@sealed/protocol/log', () => import('../../../protocol/src/log/index.js'));
vi.mock('@sealed/protocol/bundle', () => import('../../../protocol/src/bundle/index.js'));
vi.mock('@sealed/protocol/testing', () => import('../../../protocol/src/testing/index.js'));
vi.mock('@sealed/zk/node', () => import('../../../zk/src/node.js'));

import { cpSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fromB64u, scopeOf, type Bundle, type LogEntry, type Receipt } from '@sealed/protocol/core';
import { signalOf } from '@sealed/protocol/crypto';
import { checkReceipt, verifyChain } from '@sealed/protocol/log';
import { verifyBundle, type Engine } from '@sealed/protocol/bundle';
import { CIRCUIT, MerkleTree, createZk, type Zk } from '@sealed/zk/node';
import { closeAndUnseal, createPoll, fetchEntries, getRoll, postBallot, Voter, type Poll } from './client.js';
import { http, noLimits, spawnServer, tmpDir, type Running } from './spawn.js';

let zk: Zk; // the "outside" verifier: not the server's
let server: Running;
let poll: Poll;
const receipts: Receipt[] = [];
let dataCopy: string;
let serverPk: Uint8Array;
const dirs: string[] = [];
const running: Running[] = [];

function engineOf(z: Zk): Engine {
  return {
    circuit: CIRCUIT,
    verifyProof: (proof, pub) => z.verify(proof, pub as Parameters<Zk['verify']>[1]),
    async rootsOf(commitments) {
      const { roots } = await MerkleTree.fromLeaves(z, commitments);
      return roots;
    },
  };
}

async function downloadBundle(origin: string, pollId: string): Promise<Bundle> {
  const r = await http(origin, 'GET', `/api/polls/${pollId}/bundle`);
  expect(r.status).toBe(200);
  return r.json as Bundle;
}

async function serveCopy(dir: string): Promise<Running> {
  const s = await spawnServer({ dataDir: dir, env: { ...noLimits } });
  running.push(s);
  return s;
}

beforeAll(async () => {
  zk = await createZk({ threads: 2 });
  server = await spawnServer({ env: { ...noLimits } });
  running.push(server);
  poll = await createPoll(server.origin);
  const voters = await Promise.all([Voter.make(zk), Voter.make(zk), Voter.make(zk)]);
  for (const v of voters) await v.join(poll);
  for (const [i, v] of voters.entries()) {
    const cred = await v.credential(poll);
    const res = await postBallot(poll, v.ballot(poll, cred, [i % 3]));
    expect(res.status).toBe(201);
    receipts.push(res.json.receipt as Receipt);
  }
  serverPk = fromB64u((await http(server.origin, 'GET', '/.well-known/sealed-key.json')).json.pk);
  expect((await closeAndUnseal(poll)).status).toBe(200);
  await server.kill('SIGTERM');
  dataCopy = tmpDir('sealed-copy-');
  dirs.push(dataCopy);
  cpSync(server.dataDir, dataCopy, { recursive: true });
  // The server was stopped, so the copy is complete. Restart a server on the original for the honest reads.
  server = await spawnServer({ dataDir: server.dataDir, env: { ...noLimits } });
  running.push(server);
  poll = { ...poll, origin: server.origin };
}, 600000);

afterAll(async () => {
  for (const s of running) {
    await s.kill().catch(() => undefined);
    s.cleanup();
  }
  await zk?.destroy();
});

describe('finding 2: the operator is not trusted', () => {
  it('8.a every accepted ballot is downloadable with its proof and re-verifies outside the server', async () => {
    const bundle = await downloadBundle(server.origin, poll.pollId);
    const ballots = bundle.entries.filter((e): e is Extract<LogEntry, { type: 'ballot' }> => e.type === 'ballot');
    expect(ballots).toHaveLength(3);
    const scope = scopeOf(poll.pollId);
    for (const b of ballots) {
      expect(b.body.proof.length).toBeGreaterThan(1000);
      const ok = await zk.verify(fromB64u(b.body.proof), { root: b.body.root, scope, nullifier: b.body.nullifier, signal: signalOf(fromB64u(b.body.bk_pk)) });
      expect(ok).toBe(true);
    }
    // And the whole recount, with a verifier the server never touched, accepts it.
    const report = await verifyBundle(bundle, engineOf(zk));
    expect(report.steps.filter((s) => !s.ok)).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.ballots).toBe(3);
  }, 300000);

  it('8.a the roll is public and the bundle root history matches it', async () => {
    const roll = await getRoll(poll);
    const bundle = await downloadBundle(server.origin, poll.pollId);
    const joins = bundle.entries.filter((e): e is Extract<LogEntry, { type: 'join' }> => e.type === 'join').map((e) => e.body.commitment);
    expect(roll.commitments).toEqual(joins);
    expect(roll.commitments).toHaveLength(3);
    const history = await engineOf(zk).rootsOf(roll.commitments);
    expect(history.at(-1)).toBe(roll.root);
    // Every ballot's root is a root the public roll really had at that point of the log.
    let joined = 0;
    for (const e of bundle.entries) {
      if (e.type === 'join') joined++;
      if (e.type === 'ballot') expect(history.slice(0, joined)).toContain(e.body.root);
    }
    // The roll needs no credentials, and no path for one slot exists (the whole roll is the only answer).
    expect((await http(server.origin, 'GET', `/api/polls/${poll.pollId}/roll`)).status).toBe(200);
  });

  it('8.a a voter holds a signed receipt and a dropped ballot is detected by checkReceipt', async () => {
    const honest = await fetchEntries(poll);
    for (const r of receipts) expect(checkReceipt(r, honest.entries, honest.checkpoint, serverPk)).toEqual({ ok: true });

    // The operator removes the third voter's ballot directly in a copy of the database and restarts on it.
    const dir = tmpDir('sealed-drop-');
    dirs.push(dir);
    cpSync(dataCopy, dir, { recursive: true });
    const db = new DatabaseSync(join(dir, 'sealed.db'));
    const victim = receipts[2]!;
    expect(db.prepare('DELETE FROM entries WHERE poll_id = ? AND seq = ?').run(poll.pollId, victim.seq).changes).toBe(1);
    db.close();
    const s = await serveCopy(dir);
    const after = await fetchEntries({ ...poll, origin: s.origin });
    const verdict = checkReceipt(victim, after.entries, after.checkpoint, serverPk);
    expect(verdict.ok).toBe(false);
    // The voters whose ballots were kept still hold receipts that the changed log no longer satisfies.
    const kept = checkReceipt(receipts[0]!, after.entries, after.checkpoint, serverPk);
    expect(kept.ok).toBe(false);
  }, 300000);

  it('8.a a rewritten entry is detected by verifyChain and by the recount', async () => {
    const dir = tmpDir('sealed-rewrite-');
    dirs.push(dir);
    cpSync(dataCopy, dir, { recursive: true });
    const db = new DatabaseSync(join(dir, 'sealed.db'));
    const row = db.prepare("SELECT seq, body FROM entries WHERE poll_id = ? AND type = 'ballot' ORDER BY seq LIMIT 1").get(poll.pollId) as { seq: number; body: string };
    const body = JSON.parse(row.body) as { ct: string };
    const flipped = body.ct.startsWith('A') ? 'B' + body.ct.slice(1) : 'A' + body.ct.slice(1);
    db.prepare('UPDATE entries SET body = ? WHERE poll_id = ? AND seq = ?').run(JSON.stringify({ ...body, ct: flipped }), poll.pollId, row.seq);
    db.close();
    const s = await serveCopy(dir);
    const bundle = await downloadBundle(s.origin, poll.pollId);
    const chain = verifyChain(bundle.entries);
    expect(chain.ok).toBe(false);
    const report = await verifyBundle(bundle, engineOf(zk));
    expect(report.ok).toBe(false);
    expect(report.steps.find((st) => !st.ok)?.id).toBe('chain');
    // The same data from the honest server passes, so the failure comes from the rewrite alone.
    const honest = await verifyBundle(await downloadBundle(server.origin, poll.pollId), engineOf(zk));
    expect(honest.ok).toBe(true);
  }, 300000);
});
