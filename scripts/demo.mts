// A whole poll through the Node client code, with real proofs: create, three joins, three ballots,
// close, bundle, verifyBundle. Starts the built server on a temporary data directory.
//
//   npm run build && npx tsx scripts/demo.mts
//
// Prints each step and the final tally, and exits 0 only if the recount matches.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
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
import { describeResult } from '@sealed/protocol/tally';
import { CIRCUIT, createZk, MerkleTree } from '@sealed/zk/node';
import { createApi } from '../apps/web/src/lib/api.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const step = (text: string): void => console.log(`demo: ${text}`);

async function startServer(dataDir: string): Promise<{ child: ChildProcess; origin: string }> {
  const serverMain = join(root, 'packages/server/dist/main.js');
  const env = {
    ...process.env,
    SEALED_PORT: '0',
    SEALED_HOST: '127.0.0.1',
    SEALED_DATA_DIR: dataDir,
  };
  const child = spawn(process.execPath, [serverMain], { cwd: root, env, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  const origin = await new Promise<string>((ok, no) => {
    const timer = setTimeout(() => no(new Error(`the server did not start in 60 seconds: ${stderr}`)), 60_000);
    child.stderr!.on('data', (d: Buffer) => {
      stderr += d.toString();
      if (process.env.DEMO_VERBOSE) process.stderr.write(d);
      const m = /sealed listening on (http:\/\/[^\s"]+)/.exec(stderr);
      if (m) {
        clearTimeout(timer);
        ok(m[1]!);
      }
    });
    child.on('exit', (code) => no(new Error(`the server exited with ${String(code)}: ${stderr}`)));
  });
  return { child, origin };
}

function stop(child: ChildProcess): Promise<void> {
  return new Promise((done) => {
    if (child.exitCode !== null || child.signalCode !== null) return done();
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
    child.once('exit', () => {
      clearTimeout(timer);
      done();
    });
    child.kill('SIGTERM');
  });
}

function check(cond: unknown, what: string): asserts cond {
  if (!cond) throw new Error(`demo failed: ${what}`);
}

const dataDir = await mkdtemp(join(tmpdir(), 'sealed-demo-'));
const { child, origin } = await startServer(dataDir);
const zk = await createZk({ ...(process.env.CRS_PATH ? { crsPath: process.env.CRS_PATH } : {}) });
let ok = false;
try {
  step(`server up at ${origin}`);
  const api = createApi(origin);
  const health = await api.getHealth();
  check(health.verifier === 'ready', `verifier is ${health.verifier}`);

  // The organiser's keys come from one secret that never leaves this process.
  const pollId = newPollId();
  const admin = deriveAdmin(newAdminSecret(), pollId);
  const def = {
    questions: [{ kind: 'single' as const, prompt: 'Where should we eat?', options: ['Thai', 'Pizza', 'Ramen'] }],
    eligibility: 'link' as const,
    max_voters: 500,
    results: 'sealed' as const,
    unseal: 'organiser' as const,
    revote: false,
  };
  await api.createPoll({ poll_id: pollId, def, seal_pk: toB64u(admin.sealPk), admin_hash: admin.adminHash });
  step(`created poll ${pollId}`);

  // Three voters join the roll.
  const picks = [0, 0, 2];
  const voters = [];
  for (let i = 0; i < picks.length; i++) {
    const secret = newVoterSecret();
    const commitment = await zk.commitment(secret);
    const joined = await api.join(pollId, { commitment });
    voters.push({ secret, commitment, index: joined.index, bk: newBallotKey() });
    step(`voter ${i + 1} joined at position ${joined.index}`);
  }

  // Each voter proves, seals the choice to the poll key and signs it with their ballot key.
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
    step(`voter ${i + 1} cast a ballot for ${def.questions[0]!.options[picks[i]!]}, log position ${receipt.seq}`);
  }

  const sealed = await api.getResults(pollId);
  check(!('tally' in sealed) || sealed.tally === undefined, 'results show a tally before the poll is closed');
  step(`results are sealed: ${sealed.ballot_count} ballots, no counts`);

  await api.close(pollId, toB64u(admin.adminToken), { seal_sk: toB64u(admin.sealSk) });
  step('organiser closed the poll and opened the results');
  const results = await api.getResults(pollId);
  check(results.tally, 'results carry a tally after closing');
  const tally = results.tally;
  step(`counted ${tally.counted} of ${tally.ballots} ballots, ${tally.spoiled} spoiled`);
  const q = tally.questions[0]!;
  def.questions[0]!.options.forEach((name, i) => step(`  ${name}: ${q.counts[i]}`));
  step(describeResult(def.questions[0]! as never, q as never).sentence);
  check(tally.counted === 3, `expected 3 counted, got ${tally.counted}`);
  check(JSON.stringify(q.counts) === JSON.stringify([2, 0, 1]), `counts are ${JSON.stringify(q.counts)}`);

  // Anyone can now recount from the bundle alone.
  const bundle = await api.getBundle(pollId);
  const key = await api.getServerKey();
  const engine: Engine = {
    verifyProof: (proof, pub) => zk.verify(proof, pub as never),
    rootsOf: async (c) => (await MerkleTree.fromLeaves(zk, c as never)).roots,
    circuit: { noir: CIRCUIT.noir, bb: CIRCUIT.bb, bytecode_sha256: CIRCUIT.bytecode_sha256, vk_sha256: CIRCUIT.vk_sha256 },
  };
  const report = await verifyBundle(bundle, engine, { expectedServerPk: key.pk });
  for (const s of report.steps) step(`  ${s.ok ? 'ok    ' : 'FAILED'} ${s.id}: ${s.detail}`);
  check(report.ok, `the recount failed: ${JSON.stringify(report.steps.filter((s) => !s.ok))}`);
  step('recount ok');
  console.log(`demo: counted ${tally.counted}, Thai ${q.counts[0]}, Pizza ${q.counts[1]}, Ramen ${q.counts[2]}`);
  ok = true;
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
} finally {
  await zk.destroy().catch(() => undefined);
  await stop(child);
  await rm(dataDir, { recursive: true, force: true });
}
process.exit(ok ? 0 : 1);
