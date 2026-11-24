/// <reference lib="webworker" />
// The prover worker: owns bb.js, the circuit and the reference string. The main thread never
// loads any of it (see index.ts).
import { H, toB64u, toField, utf8 } from '@sealed/protocol/core';
import { MerkleTree, type FieldHex, type Zk } from '@sealed/zk/browser';
import { Barretenberg } from '@aztec/bb.js';
import { createZk } from '@sealed/zk/browser';
import { createCrsFetch } from './crs-fetch';
import type { Credential, ProverErrorCode, WarmInfo, WorkerRequest, WorkerResponse } from './messages';

const ctx = self as unknown as DedicatedWorkerGlobalScope;

// 2^17 G1 points (the smallest size bb.js accepts for compressed data) cover the 32,768 dyadic gates and keep the vendored CRS small.
const SRS_SIZE = 2 ** 17;

// Before bb.js starts: every fetch goes through the wrapper, so the CRS comes from /crs/ and
// nothing else leaves this origin.
ctx.fetch = createCrsFetch(ctx.fetch.bind(ctx), ctx.location.origin);

// createZk does not expose bb.js's srsSize option; bb.js would otherwise ask for 2^19 points (16 MB).
const originalNew = Barretenberg.new.bind(Barretenberg);
Barretenberg.new = ((options = {}) => originalNew({ srsSize: SRS_SIZE, ...options })) as typeof Barretenberg.new;

class WorkerError extends Error {
  constructor(
    readonly code: ProverErrorCode,
    message: string,
  ) {
    super(message);
  }
}

let started: Promise<{ zk: Zk; info: WarmInfo }> | null = null;

function start(): Promise<{ zk: Zk; info: WarmInfo }> {
  started ??= (async () => {
    const t0 = performance.now();
    const isolated = ctx.crossOriginIsolated === true;
    const threads = isolated ? Math.max(1, Math.min(4, ctx.navigator.hardwareConcurrency || 1)) : 1;
    const zk = await createZk({ threads, artifactBaseUrl: '/zk/' });
    return { zk, info: { threads, isolated, warmMs: Math.round(performance.now() - t0) } };
  })();
  started.catch(() => {
    started = null;
  });
  return started;
}

function classify(e: unknown): WorkerError {
  if (e instanceof WorkerError) return e;
  const message = e instanceof Error ? e.message : String(e);
  if (/out of memory|memory access|allocation|Cannot allocate|WebAssembly\.Memory/i.test(message)) {
    return new WorkerError('out_of_memory', message);
  }
  return new WorkerError('failed', message);
}

async function prepare(req: Extract<WorkerRequest, { type: 'prepare' }>): Promise<Credential> {
  const { zk } = await start();
  const commitment = await zk.commitment(req.secret);
  // The whole roll goes into the tree here, off the main thread.
  const { tree } = await MerkleTree.fromLeaves(zk, req.commitments);
  const leafIndex = tree.indexOf(commitment);
  if (leafIndex < 0) throw new WorkerError('not_on_roll', 'this secret is not on the roll');
  const scope = toField(H('sealed/v1/scope', utf8(req.pollId)));
  const signal = toField(H('sealed/v1/ballot-key', req.bkPk));
  const nullifier = await zk.nullifier(req.secret, scope);
  const root = tree.root();
  const proof = await zk.prove({ root, scope, nullifier, signal, secret: req.secret, leafIndex, path: tree.path(leafIndex) });
  if (!(await zk.verify(proof, { root, scope, nullifier, signal }))) {
    throw new WorkerError('failed', 'the proof did not verify');
  }
  return { root, nullifier, bk_pk: toB64u(req.bkPk), proof: toB64u(proof) };
}

async function handle(req: WorkerRequest): Promise<unknown> {
  switch (req.type) {
    case 'warm':
      return (await start()).info;
    case 'commitment':
      return (await start()).zk.commitment(req.secret as FieldHex);
    case 'prepare':
      return prepare(req);
    case 'verify':
      return (await start()).zk.verify(req.proof, req.pub);
  }
}

ctx.addEventListener('message', (ev: MessageEvent<WorkerRequest>) => {
  const req = ev.data;
  handle(req).then(
    (result) => ctx.postMessage({ id: req.id, ok: true, result } satisfies WorkerResponse),
    (e: unknown) => {
      const err = classify(e);
      ctx.postMessage({ id: req.id, ok: false, code: err.code, message: err.message } satisfies WorkerResponse);
    },
  );
});
