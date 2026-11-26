// Worker thread entry: owns one Barretenberg backend and answers calls from node-offthread.ts.
import { parentPort, workerData } from 'node:worker_threads';
import { createZkLocal, type NodeZkOptions } from './node-local.js';
import type { Zk } from './common/zk.js';

const port = parentPort;
if (!port) throw new Error('node-worker must run as a worker thread');

function describe(e: unknown): { name: string; message: string } {
  return e instanceof Error ? { name: e.name, message: e.message } : { name: 'Error', message: String(e) };
}

let zk: Zk;
try {
  zk = await createZkLocal(workerData as NodeZkOptions);
  port.postMessage({ type: 'ready' });
} catch (e) {
  port.postMessage({ type: 'init-error', error: describe(e) });
  throw e;
}

port.on('message', (msg: { id: number; op: string; args: unknown[] }) => {
  const { id, op, args } = msg;
  void (async () => {
    try {
      let value: unknown;
      switch (op) {
        case 'pedersen':
          value = await zk.pedersen(args[0] as Parameters<Zk['pedersen']>[0]);
          break;
        case 'commitment':
          value = await zk.commitment(args[0] as Parameters<Zk['commitment']>[0]);
          break;
        case 'nullifier':
          value = await zk.nullifier(args[0] as Parameters<Zk['nullifier']>[0], args[1] as Parameters<Zk['nullifier']>[1]);
          break;
        case 'prove':
          value = await zk.prove(args[0] as Parameters<Zk['prove']>[0]);
          break;
        case 'verify':
          value = await zk.verify(args[0] as Uint8Array, args[1] as Parameters<Zk['verify']>[1]);
          break;
        case 'destroy':
          await zk.destroy();
          value = null;
          break;
        default:
          throw new Error(`unknown operation ${op}`);
      }
      port.postMessage({ id, ok: true, value });
    } catch (e) {
      port.postMessage({ id, ok: false, error: describe(e) });
    }
  })();
});
