import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { NodeZkOptions, SelfTestVector, Zk } from '@sealed/zk/node';
import { offsetClock, systemClock } from './clock.js';
import type { Config } from './config.js';
import { createBus } from './context-bus.js';
import type { Ctx, Signer } from './context.js';
import { createLedger } from './ledger/index.js';
import { loadSigner } from './signer/index.js';
import { openStore, type Store } from './store/index.js';
import { createVerifier, type VerifierHandle } from './verifier/index.js';

/** Test-only knobs. They are parameters, never environment, and none of them can make a proof pass. */
export interface ComposeParams {
  /** Options for the proving backend, for example a different `artifactDir`. The backend runs in a worker thread unless `offThread` is false. */
  zk?: NodeZkOptions;
  /** Replaces the committed self-test vector. */
  selfTestVector?: SelfTestVector;
  clock?: () => Date;
}

export interface Composed extends Ctx {
  /** The backend behind `verifier`, for the ledger and for tests that build real credentials. */
  zk: Zk;
  close(): Promise<void>;
}

/** Joins ready parts into a Ctx. The verifier is already built and has passed its self-test. */
export function assemble(parts: {
  config: Config;
  store: Store;
  signer: Signer;
  verifier: VerifierHandle;
  clock: () => Date;
}): Composed {
  const { config, store, signer, verifier, clock } = parts;
  const bus = createBus();
  const ledger = createLedger({ store, signer, verifier, hasher: verifier.zk, clock, bus });
  return {
    config,
    store,
    ledger,
    verifier: {
      state: verifier.state,
      circuit: verifier.circuit,
      verifyCredential: verifier.verifyCredential,
      pedersenTree: verifier.pedersenTree,
    },
    signer,
    limits: config.limits,
    clock,
    bus,
    zk: verifier.zk,
    async close() {
      await verifier.close().catch(() => undefined);
      store.close();
    },
  };
}

/**
 * Opens the store, loads the key, waits for the verifier to pass its self-test, then builds
 * the rest. Any failure rejects, and the caller must not listen.
 */
export async function compose(config: Config, params: ComposeParams = {}): Promise<Composed> {
  const clock = params.clock ?? (config.clockOffsetMs !== 0 ? offsetClock(config.clockOffsetMs) : systemClock);
  const signer = loadSigner({ dataDir: config.dataDir, clock });
  const verifier = await createVerifier(
    { concurrency: config.verifyConcurrency, queueMax: config.verifyQueueMax },
    { zk: { ...params.zk, offThread: params.zk?.offThread ?? true }, ...(params.selfTestVector ? { selfTestVector: params.selfTestVector } : {}) },
  );
  let store: Store;
  try {
    mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
    store = openStore(join(config.dataDir, 'sealed.db'));
  } catch (e) {
    await verifier.close().catch(() => undefined);
    throw e;
  }
  return assemble({ config, store, signer, verifier, clock });
}
