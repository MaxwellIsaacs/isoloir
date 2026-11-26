// The demo flow of scripts/demo.mts against a server that is already running, with real proofs:
// create, three joins, three ballots, close, bundle, verifyBundle. Used by deploy/smoke.sh.
//
//   npx tsx scripts/8.c-remote-demo.mts <origin> [bundle-out.json]
//
// scripts/demo.mts starts its own server at import time, so it cannot be pointed at another
// origin; this script reuses the same client code (apps/web/src/lib/api.ts and the protocol
// packages) and writes the downloaded bundle to bundle-out.json for the recount CLI.
// Exits 0 only if every step passes.
import { writeFile } from 'node:fs/promises';
import { fromB64u, newPollId, scopeOf, toB64u } from '@sealed/protocol/core';
import {
  deriveAdmin,
  encodeAnswers,
  newAdminSecret,
  newBallotKey,
  newVoterSecret,
  seal,
  signBallot,
  signalOf,
} from '@sealed/protocol/crypto';
import { verifyBundle, type Engine } from '@sealed/protocol/bundle';
import { CIRCUIT, createZk, MerkleTree } from '@sealed/zk/node';
import { createApi } from '../apps/web/src/lib/api.ts';

const step = (text: string): void => console.log(`remote demo: ${text}`);

function check(cond: unknown, what: string): asserts cond {
  if (!cond) throw new Error(`remote demo failed: ${what}`);
}

const [originArg, bundleOut] = process.argv.slice(2);
if (!originArg) {
  console.error('usage: tsx scripts/8.c-remote-demo.mts <origin> [bundle-out.json]');
  process.exit(2);
}
const origin = new URL(originArg).origin;

const zk = await createZk({ ...(process.env.CRS_PATH ? { crsPath: process.env.CRS_PATH } : {}) });
let ok = false;
try {
  const api = createApi(origin);
  const health = await api.getHealth();
  check(health.verifier === 'ready', `verifier is ${health.verifier}`);
  step(`server at ${origin} is ready`);

  const pollId = newPollId();
  const admin = deriveAdmin(newAdminSecret(), pollId);
  const def = {
    questions: [{ kind: 'single' as const, prompt: 'Smoke test: where should we eat?', options: ['Thai', 'Pizza', 'Ramen'] }],
    eligibility: 'link' as const,
    max_voters: 500,
    results: 'sealed' as const,
    unseal: 'organiser' as const,
    revote: false,
  };
  await api.createPoll({ poll_id: pollId, def, seal_pk: toB64u(admin.sealPk), admin_hash: admin.adminHash });
  step(`created poll ${pollId}`);

  const picks = [0, 0, 2];
  const voters = [];
  for (let i = 0; i < picks.length; i++) {
    const secret = newVoterSecret();
    const commitment = await zk.commitment(secret);
    const joined = await api.join(pollId, { commitment });
    voters.push({ secret, commitment, index: joined.index, bk: newBallotKey() });
    step(`voter ${i + 1} joined at position ${joined.index}`);
  }

  const roll = await api.getRoll(pollId);
  const { tree } = await MerkleTree.fromLeaves(zk, roll.commitments as never);
  check(tree.root() === roll.root, 'the roll root matches the commitments');
  const scope = scopeOf(pollId);
  const poll = await api.getPoll(pollId);
  for (let i = 0; i < voters.length; i++) {
    const v = voters[i]!;
    const nullifier = await zk.nullifier(v.secret as never, scope);
    const signal = signalOf(v.bk.bkPk);
    const proof = await zk.prove({
      secret: v.secret as never,
      root: roll.root,
      scope,
      nullifier,
      signal,
      leafIndex: v.index,
      path: tree.path(v.index),
    });
    const ct = seal(encodeAnswers([picks[i]!]), fromB64u(poll.poll.seal_pk));
    const sig = signBallot(v.bk.bkSk, pollId, ct);
    const { receipt } = await api.castBallot(pollId, {
      root: roll.root,
      nullifier,
      bk_pk: toB64u(v.bk.bkPk),
      proof: toB64u(proof),
      ct: toB64u(ct),
      sig: toB64u(sig),
    });
    step(`voter ${i + 1} cast a ballot, log position ${receipt.seq}`);
  }

  const sealed = await api.getResults(pollId);
  check(!('tally' in sealed) || sealed.tally === undefined, 'results show a tally before the poll is closed');
  step(`results are sealed: ${sealed.ballot_count} ballots`);

  await api.close(pollId, toB64u(admin.adminToken), { seal_sk: toB64u(admin.sealSk) });
  const results = await api.getResults(pollId);
  check(results.tally, 'results carry a tally after closing');
  const q = results.tally.questions[0]!;
  check(results.tally.counted === 3, `expected 3 counted, got ${results.tally.counted}`);
  check(JSON.stringify(q.counts) === JSON.stringify([2, 0, 1]), `counts are ${JSON.stringify(q.counts)}`);
  step(`closed, counted ${results.tally.counted}: ${JSON.stringify(q.counts)}`);

  const bundle = await api.getBundle(pollId);
  const key = await api.getServerKey();
  const engine: Engine = {
    verifyProof: (proof, pub) => zk.verify(proof, pub as never),
    rootsOf: async (c) => (await MerkleTree.fromLeaves(zk, c as never)).roots,
    circuit: { noir: CIRCUIT.noir, bb: CIRCUIT.bb, bytecode_sha256: CIRCUIT.bytecode_sha256, vk_sha256: CIRCUIT.vk_sha256 },
  };
  const report = await verifyBundle(bundle, engine, { expectedServerPk: key.pk });
  check(report.ok, `the in-process recount failed: ${JSON.stringify(report.steps.filter((s) => !s.ok))}`);
  step('in-process recount ok');
  if (bundleOut) {
    await writeFile(bundleOut, JSON.stringify(bundle));
    step(`bundle written to ${bundleOut}`);
  }
  console.log(`remote demo: poll ${pollId} key ${key.pk}`);
  ok = true;
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
} finally {
  await zk.destroy().catch(() => undefined);
}
process.exit(ok ? 0 : 1);
