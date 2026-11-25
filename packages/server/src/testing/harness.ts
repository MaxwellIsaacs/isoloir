// Test-only helpers for the route tasks. Everything here is real: a real store on a temp
// directory, the real verifier, real commitments, real proofs. There is no fake backend.
//
// `npm test` runs before the build, so '@sealed/protocol/*' and '@sealed/zk/node' (whose package
// exports point at dist) do not resolve yet. A test file that imports this harness, or any server
// module, maps them to the sources at its top (paths relative to the test file):
//   vi.mock('@sealed/protocol/core', () => import('../../../protocol/src/core/index.js'));
//   vi.mock('@sealed/protocol/crypto', () => import('../../../protocol/src/crypto/index.js'));
//   vi.mock('@sealed/protocol/log', () => import('../../../protocol/src/log/index.js'));
//   vi.mock('@sealed/protocol/testing', () => import('../../../protocol/src/testing/index.js'));
//   vi.mock('@sealed/zk/node', () => import('../../../zk/src/node.js'));
// A spawned server runs from source with `node --import tsx`, cwd at the repo root.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fromB64u, newPollId, scopeOf, toB64u } from '@sealed/protocol/core';
import type { Ballot, PollDef } from '@sealed/protocol/core';
import { deriveAdmin, encodeAnswers, newAdminSecret, newBallotKey, newVoterSecret, seal, signBallot, signalOf, type Answer } from '@sealed/protocol/crypto';
import { makePollDef } from '@sealed/protocol/testing';
import { MerkleTree } from '@sealed/zk/node';
import { loadConfig, type Config } from '../config.js';
import { assemble, type Composed } from '../compose.js';
import { openStore } from '../store/index.js';
import { loadSigner } from '../signer/index.js';
import { createVerifier, type VerifierHandle } from '../verifier/index.js';

let shared: Promise<VerifierHandle> | null = null;

/** One real verifier per test file (each file is its own module instance). Starting it runs the self-test. */
export function sharedVerifier(): Promise<VerifierHandle> {
  shared ??= createVerifier({ concurrency: 2, queueMax: 200 }, { zk: { threads: 2 } });
  return shared;
}

/** Call from `afterAll`. Contexts made by makeTestCtx never close the shared verifier themselves. */
export async function closeSharedVerifier(): Promise<void> {
  const v = shared;
  shared = null;
  if (v) await (await v).close();
}

export interface TestClock {
  (): Date;
  set(d: Date | string): void;
  advance(ms: number): void;
}

export function makeClock(start: Date | string = '2026-01-15T10:30:00Z'): TestClock {
  let now = new Date(start);
  const clock = (() => new Date(now)) as TestClock;
  clock.set = (d) => {
    now = new Date(d);
  };
  clock.advance = (ms) => {
    now = new Date(now.getTime() + ms);
  };
  return clock;
}

export interface TestCtx extends Composed {
  dir: string;
  /** The same function as `ctx.clock`, with `set` and `advance`. */
  testClock: TestClock;
  /** Reopens the database and rebuilds every in-memory structure, as a restart would. */
  restart(): Promise<TestCtx>;
  /** Closes the store and removes the temp directory. The shared verifier stays up. */
  dispose(): Promise<void>;
}

export interface TestCtxOptions {
  dir?: string;
  clock?: TestClock;
  env?: Record<string, string | undefined>;
}

export async function makeTestCtx(opts: TestCtxOptions = {}): Promise<TestCtx> {
  const verifier = await sharedVerifier();
  const dir = opts.dir ?? mkdtempSync(join(tmpdir(), 'sealed-test-'));
  const clock = opts.clock ?? makeClock();
  const config: Config = loadConfig({ SEALED_DATA_DIR: dir, SEALED_PORT: '0', ...opts.env });
  const store = openStore(join(dir, 'sealed.db'));
  const signer = loadSigner({ dataDir: dir, clock });
  const base = assemble({ config, store, signer, verifier, clock });
  let disposed = false;
  const ctx: TestCtx = {
    ...base,
    dir,
    testClock: clock,
    async close() {
      store.close();
    },
    async restart() {
      store.close();
      return makeTestCtx({ dir, clock, ...(opts.env ? { env: opts.env } : {}) });
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      try {
        store.close();
      } catch {
        /* a test may have closed it already */
      }
      rmSync(dir, { recursive: true, force: true });
    },
  };
  return ctx;
}

export interface TestPoll {
  pollId: string;
  def: PollDef;
  adminToken: string;
  adminHash: string;
  sealSk: Uint8Array;
  sealPk: string;
}

/** Creates a poll through the ledger with real derived admin keys. `sealSk` is handed over only for live or auto polls. */
export async function createTestPoll(ctx: Composed, overrides: Partial<PollDef> = {}, opts: { invites?: string[] } = {}): Promise<TestPoll> {
  const pollId = newPollId();
  const def = makePollDef({ results: 'sealed', unseal: 'organiser', ...overrides });
  const admin = deriveAdmin(newAdminSecret(), pollId);
  const sealPk = toB64u(admin.sealPk);
  const needsKey = def.results === 'live' || def.unseal === 'auto';
  await ctx.ledger.createPoll({
    pollId,
    def,
    sealPk,
    adminHash: admin.adminHash,
    ...(needsKey ? { sealSk: toB64u(admin.sealSk) } : {}),
    ...(opts.invites ? { invites: opts.invites } : {}),
  });
  return { pollId, def, adminToken: toB64u(admin.adminToken), adminHash: admin.adminHash, sealSk: admin.sealSk, sealPk };
}

export interface Credential {
  root: string;
  scope: string;
  nullifier: string;
  signal: string;
  bkPk: Uint8Array;
  proof: Uint8Array;
}

export interface TestVoter {
  secret: string;
  commitment: string;
  bkSk: Uint8Array;
  bkPk: Uint8Array;
  /** A real credential for the given roll: pedersen tree, path, nullifier and a real proof. */
  credential(roll: { commitments: string[]; root: string }): Promise<Credential>;
  /** A real ballot body: sealed answers signed with the ballot key, carrying the credential's proof. */
  ballot(credential: Credential, answers: Answer[]): Ballot;
  /** A revote body for the same ballot key. */
  revote(credential: Credential, answers: Answer[]): { nullifier: string; ct: string; sig: string };
}

export async function makeVoter(ctx: Composed, pollId: string): Promise<TestVoter> {
  const zk = ctx.zk;
  const secret = newVoterSecret();
  const commitment = await zk.commitment(secret);
  const { bkSk, bkPk } = newBallotKey();
  const scope = scopeOf(pollId);

  const sealCt = (answers: Answer[]): { ct: string; sig: string } => {
    const view = ctx.ledger.poll(pollId);
    if (!view) throw new Error('no such poll');
    const ct = seal(encodeAnswers(answers), fromB64u(view.sealPk));
    return { ct: toB64u(ct), sig: toB64u(signBallot(bkSk, pollId, ct)) };
  };

  return {
    secret,
    commitment,
    bkSk,
    bkPk,
    async credential(roll) {
      const leafIndex = roll.commitments.indexOf(commitment);
      if (leafIndex < 0) throw new Error('this voter has not joined the roll');
      const { tree } = await MerkleTree.fromLeaves(zk, roll.commitments);
      if (tree.root() !== roll.root) throw new Error('the roll root does not match the commitments');
      const nullifier = await zk.nullifier(secret, scope);
      const signal = signalOf(bkPk);
      const proof = await zk.prove({ secret, root: roll.root, scope, nullifier, signal, leafIndex, path: tree.path(leafIndex) });
      return { root: roll.root, scope, nullifier, signal, bkPk, proof };
    },
    ballot(credential, answers) {
      const { ct, sig } = sealCt(answers);
      return { root: credential.root, nullifier: credential.nullifier, bk_pk: toB64u(bkPk), proof: toB64u(credential.proof), ct, sig };
    },
    revote(credential, answers) {
      const { ct, sig } = sealCt(answers);
      return { nullifier: credential.nullifier, ct, sig };
    },
  };
}
