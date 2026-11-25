import { SealedError } from '@sealed/protocol/core';
import { CIRCUIT, MerkleTree, createZk, selfTest, type NodeZkOptions, type SelfTestVector, type Zk } from '@sealed/zk/node';
import type { Verifier } from '../context.js';

export interface VerifierOptions {
  /** Proof verifications running at once. */
  concurrency: number;
  /** Verifications allowed to wait; one more is refused with `verifier_unavailable`. */
  queueMax: number;
}

/** What the verifier needs from a proving backend. `Zk` satisfies it. */
export type VerifierBackend = Pick<Zk, 'verify' | 'pedersen'>;

export interface VerifierHandle extends Verifier {
  /** The backend, for the ledger's incremental tree and for tests that build real credentials. */
  zk: Zk;
  close(): Promise<void>;
}

function unavailable(why: string): SealedError {
  return new SealedError('verifier_unavailable', why);
}

/**
 * A bounded queue in front of a backend. `verifyCredential` resolves to exactly what the
 * backend's `verify` resolved to; the only other outcome is a refusal.
 */
export function wrapBackend(zk: VerifierBackend, opts: VerifierOptions): Verifier {
  let running = 0;
  const waiting: Array<() => void> = [];

  async function slot<T>(work: () => Promise<T>): Promise<T> {
    if (running >= opts.concurrency) {
      if (waiting.length >= opts.queueMax) throw unavailable('The verifier is busy. Try again in a moment.');
      await new Promise<void>((resolve) => waiting.push(resolve));
    } else {
      running++;
    }
    // A waiter inherits the slot of the task that finished, so `running` stays accurate.
    try {
      return await work();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  }

  return {
    state: () => 'ready',
    circuit: CIRCUIT,
    async verifyCredential(c) {
      return slot(async () => {
        try {
          return await zk.verify(c.proof, { root: c.root, scope: c.scope, nullifier: c.nullifier, signal: c.signal });
        } catch {
          throw unavailable('The verifier could not check the proof.');
        }
      });
    },
    async pedersenTree(commitments) {
      try {
        const { tree, roots } = await MerkleTree.fromLeaves(zk, commitments);
        return { root: tree.root(), roots };
      } catch (e) {
        if (e instanceof RangeError || e instanceof TypeError) throw e;
        throw unavailable('The verifier could not hash the roll.');
      }
    },
  };
}

export interface CreateVerifierParams {
  zk?: NodeZkOptions;
  /** Replaces the committed self-test vector. For tests of the fail-closed path. */
  selfTestVector?: SelfTestVector;
}

/**
 * Loads the circuit artifact, builds the backend and runs the self-test. Rejects on any
 * failure; a handle exists only for a verifier that passed.
 */
export async function createVerifier(opts: VerifierOptions, params: CreateVerifierParams = {}): Promise<VerifierHandle> {
  const zk = await createZk(params.zk);
  try {
    await (params.selfTestVector ? selfTest(zk, params.selfTestVector) : selfTest(zk));
  } catch (e) {
    await zk.destroy().catch(() => undefined);
    throw e;
  }
  return { ...wrapBackend(zk, opts), zk, close: () => zk.destroy() };
}
