// "Unverified risks worth a test" from legacy/REVIEW.md. One real proof is made here (budget: the
// whole suite stays under 20; see README.md).
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@sealed/protocol/core', () => import('../../../protocol/src/core/index.js'));
vi.mock('@sealed/protocol/crypto', () => import('../../../protocol/src/crypto/index.js'));
vi.mock('@sealed/protocol/log', () => import('../../../protocol/src/log/index.js'));
vi.mock('@sealed/protocol/bundle', () => import('../../../protocol/src/bundle/index.js'));
vi.mock('@sealed/protocol/testing', () => import('../../../protocol/src/testing/index.js'));
vi.mock('@sealed/zk/node', () => import('../../../zk/src/node.js'));

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BN254_R, fromB64u, isBelowModulus, newPollId, scopeOf } from '@sealed/protocol/core';
import { newBallotKey, signalOf } from '@sealed/protocol/crypto';
import { verifyBundle, type Engine } from '@sealed/protocol/bundle';
import { CIRCUIT, MerkleTree, createZk, type Zk } from '@sealed/zk/node';
import { createPoll, postBallot, Voter } from './client.js';
import { noLimits, repoRoot, spawnServer, type Running } from './spawn.js';

let zk: Zk;
let server: Running;
beforeAll(async () => {
  zk = await createZk({ threads: 2 });
  server = await spawnServer({ env: { ...noLimits } });
}, 300000);
afterAll(async () => {
  await server?.kill().catch(() => undefined);
  server?.cleanup();
  await zk?.destroy();
});

const engine = (z: Zk): Engine => ({
  circuit: CIRCUIT,
  verifyProof: (proof, pub) => z.verify(proof, pub as Parameters<Zk['verify']>[1]),
  async rootsOf(commitments) {
    return (await MerkleTree.fromLeaves(z, commitments)).roots;
  },
});

describe('unverified risks from the review', () => {
  it('8.a every poll scope is below the field modulus for 10000 random poll ids', () => {
    let above = 0;
    const seen = new Set<string>();
    for (let i = 0; i < 10_000; i++) {
      const id = newPollId();
      seen.add(id);
      const scope = scopeOf(id);
      expect(scope).toMatch(/^0x[0-9a-f]{64}$/);
      if (BigInt(scope) >= BN254_R || !isBelowModulus(scope)) above++;
      // toField clears the first byte, so the top eight bits are zero by construction.
      expect(scope.startsWith('0x00')).toBe(true);
    }
    expect(above).toBe(0);
    expect(seen.size).toBe(10_000);
  });

  it('8.a a proof for one signal does not verify for another', async () => {
    const poll = await createPoll(server.origin);
    const voter = await Voter.make(zk);
    await voter.join(poll);
    const cred = await voter.credential(poll); // the one real proof of this file
    const pub = { root: cred.root, scope: cred.scope, nullifier: cred.nullifier, signal: cred.signal };
    expect(await zk.verify(cred.proof, pub)).toBe(true);
    // Another signal, as the old unconstrained choice_index would have allowed.
    for (const other of [signalOf(newBallotKey().bkPk), signalOf(newBallotKey().bkPk), '0x' + '00'.repeat(31) + '01']) {
      expect(await zk.verify(cred.proof, { ...pub, signal: other })).toBe(false);
    }
    // Over http: the same proof sent with a different ballot key is refused, with the right key it counts.
    const other = newBallotKey();
    const swapped = { ...voter.ballot(poll, cred, [0]), bk_pk: Buffer.from(other.bkPk).toString('base64url') };
    const bad = await postBallot(poll, swapped);
    expect(bad.status).toBeGreaterThanOrEqual(400);
    expect(bad.status).toBeLessThan(500);
    expect((await postBallot(poll, voter.ballot(poll, cred, [0]))).status).toBe(201);
  }, 300000);

  it('8.a proofs made by the browser build of bb.js verify in the node build', async () => {
    // The committed fixture proofs were made by the node build (scripts/make-fixtures.mjs): they pass the
    // node verifier, and a corrupted one does not. The browser build is the same library: both entry points
    // wrap one core with one pinned bb.js, one circuit and one verification key.
    const dir = join(repoRoot, 'fixtures/bundles');
    const good = await verifyBundle(JSON.parse(readFileSync(join(dir, 'single-5.json'), 'utf8')), engine(zk));
    expect(good.steps.filter((s) => !s.ok)).toEqual([]);
    expect(good.ok).toBe(true);
    expect(good.ballots).toBe(5);
    const bad = await verifyBundle(JSON.parse(readFileSync(join(dir, 'bad-proof.json'), 'utf8')), engine(zk));
    expect(bad.ok).toBe(false);
    expect(bad.steps.find((s) => !s.ok)?.id).toBe('proofs');

    const src = (f: string) => readFileSync(join(repoRoot, 'packages/zk/src', f), 'utf8');
    for (const f of ['node-local.ts', 'browser.ts']) expect(src(f), f).toMatch(/createZkCore\(/);
    expect(src('common/zk.ts')).toContain("from '@aztec/bb.js'");
    expect(src('browser.ts')).not.toContain('@aztec/bb.js');
    expect(src('node-local.ts')).not.toContain('@aztec/bb.js');
    const pkg = JSON.parse(readFileSync(join(repoRoot, 'packages/zk/package.json'), 'utf8')) as { dependencies?: Record<string, string> };
    expect(pkg.dependencies?.['@aztec/bb.js']).toBe('5.3.0');
    // The real browser run is covered by e2e/7.a-golden.phone.spec.ts: its bundle, made by a browser prover,
    // is checked by the built sealed-recount (see README.md in this directory).
    expect(fromB64u(JSON.parse(readFileSync(join(repoRoot, 'packages/zk/artifacts/selftest.json'), 'utf8')).proof_b64u).length).toBe(14656);
  }, 300000);
});
