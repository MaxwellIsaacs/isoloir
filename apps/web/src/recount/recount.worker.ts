/// <reference lib="webworker" />
// The recount worker: builds the Engine from @sealed/zk/browser, runs the shared verifyBundle and
// forwards its progress. It checks one proof at a time. The main thread stops it by terminating it.
import { Barretenberg } from '@aztec/bb.js';
import { verifyBundle, type Engine } from '@sealed/protocol/bundle';
import { CIRCUIT, MerkleTree, createZk } from '@sealed/zk/browser';
import { createCrsFetch } from '../prover/crs-fetch';
import type { RecountRequest, RecountResponse } from './messages';

const ctx = self as unknown as DedicatedWorkerGlobalScope;

// Same self-hosted reference string as the prover: nothing leaves this origin.
const SRS_SIZE = 2 ** 17;
ctx.fetch = createCrsFetch(ctx.fetch.bind(ctx), ctx.location.origin);
const originalNew = Barretenberg.new.bind(Barretenberg);
Barretenberg.new = ((options = {}) => originalNew({ srsSize: SRS_SIZE, ...options })) as typeof Barretenberg.new;

const post = (m: RecountResponse) => ctx.postMessage(m);

async function run(req: RecountRequest): Promise<void> {
  const isolated = ctx.crossOriginIsolated === true;
  const threads = isolated ? Math.max(1, Math.min(4, ctx.navigator.hardwareConcurrency || 1)) : 1;
  const zk = await createZk({ threads, artifactBaseUrl: '/zk/' });
  try {
    const engine: Engine = {
      verifyProof: (proof, pub) => zk.verify(proof, pub as Parameters<typeof zk.verify>[1]),
      rootsOf: async (c) => (await MerkleTree.fromLeaves(zk, c as never)).roots as string[],
      circuit: { noir: CIRCUIT.noir, bb: CIRCUIT.bb, bytecode_sha256: CIRCUIT.bytecode_sha256, vk_sha256: CIRCUIT.vk_sha256 },
    };
    const report = await verifyBundle(req.bundle, engine, {
      onProgress: (progress) => post({ type: 'progress', progress }),
      ...(req.expectedServerPk === undefined ? {} : { expectedServerPk: req.expectedServerPk }),
    });
    post({ type: 'done', report });
  } finally {
    await zk.destroy().catch(() => undefined);
  }
}

let started = false;
ctx.addEventListener('message', (ev: MessageEvent<RecountRequest>) => {
  if (ev.data.type !== 'start' || started) return;
  started = true;
  run(ev.data).catch((e: unknown) => post({ type: 'error', message: e instanceof Error ? e.message : String(e) }));
});
