// A Zk whose Barretenberg lives in a worker thread. Calls are messages; an answer is exactly what
// the worker's own Zk answered, errors keep their class, and a dead worker is a ZkBackendError
// (so the verifier answers "unavailable" and never "valid").
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import { ZkBackendError, ZkInitError, ZkSelfTestError } from './common/errors.js';
import type { Zk } from './common/zk.js';
import type { NodeZkOptions } from './node-local.js';

interface Reply {
  id?: number;
  type?: 'ready' | 'init-error';
  ok?: boolean;
  value?: unknown;
  error?: { name: string; message: string };
}

function rebuild(e: { name: string; message: string }): Error {
  switch (e.name) {
    case 'ZkInitError':
      return new ZkInitError(e.message);
    case 'ZkBackendError':
      return new ZkBackendError(e.message);
    case 'ZkSelfTestError':
      return new ZkSelfTestError(e.message);
    case 'RangeError':
      return new RangeError(e.message);
    case 'TypeError':
      return new TypeError(e.message);
    default:
      return new ZkBackendError(`${e.name}: ${e.message}`);
  }
}

function workerFile(): { url: URL; execArgv: string[] } {
  const here = import.meta.url;
  // From source (tests, tsx) the worker is TypeScript and needs tsx; from a build it is plain JavaScript.
  if (here.endsWith('.ts')) return { url: new URL('./node-worker.ts', here), execArgv: ['--import', 'tsx'] };
  return { url: new URL('./node-worker.js', here), execArgv: [] };
}

export async function createZkOffThread(opts: NodeZkOptions): Promise<Zk> {
  const { url, execArgv } = workerFile();
  const { offThread: _offThread, ...rest } = opts;
  void _offThread;
  const worker = new Worker(fileURLToPath(url), { workerData: rest, execArgv });
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  let next = 1;
  let dead: Error | null = null;

  const fail = (e: Error): void => {
    dead ??= e;
    for (const p of pending.values()) p.reject(dead);
    pending.clear();
  };

  await new Promise<void>((resolve, reject) => {
    worker.on('message', (m: Reply) => {
      if (m.type === 'ready') resolve();
      else if (m.type === 'init-error') reject(rebuild(m.error ?? { name: 'ZkInitError', message: 'worker failed to start' }));
      else if (m.id !== undefined) {
        const p = pending.get(m.id);
        if (!p) return;
        pending.delete(m.id);
        if (m.ok) p.resolve(m.value);
        else p.reject(rebuild(m.error ?? { name: 'ZkBackendError', message: 'worker error' }));
      }
    });
    worker.on('error', (e) => {
      const err = new ZkBackendError(`verifier worker failed: ${e.message}`);
      fail(err);
      reject(new ZkInitError(`proving backend failed to start: ${e.message}`));
    });
    worker.on('exit', (code) => {
      const err = new ZkBackendError(`verifier worker exited (${code})`);
      fail(err);
      reject(new ZkInitError(`proving backend failed to start: worker exited (${code})`));
    });
  }).catch(async (e: unknown) => {
    await worker.terminate().catch(() => undefined);
    throw e;
  });

  const call = <T>(op: string, ...args: unknown[]): Promise<T> => {
    if (dead) return Promise.reject(dead);
    return new Promise<T>((resolve, reject) => {
      const id = next++;
      pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      worker.postMessage({ id, op, args });
    });
  };

  return {
    pedersen: (inputs) => call('pedersen', inputs),
    commitment: (secret) => call('commitment', secret),
    nullifier: (secret, scope) => call('nullifier', secret, scope),
    prove: (input) => call('prove', input),
    verify: (proof, pub) => call('verify', proof, pub),
    async destroy() {
      if (!dead) await call('destroy').catch(() => undefined);
      dead ??= new ZkBackendError('the verifier was closed');
      await worker.terminate().catch(() => undefined);
    },
  };
}
