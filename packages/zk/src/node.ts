import { createZkLocal, type NodeZkOptions } from './node-local.js';
import { createZkOffThread } from './node-offthread.js';
import type { Zk } from './common/zk.js';

export * from './common/index.js';
export type { NodeZkOptions } from './node-local.js';
export { createZkLocal } from './node-local.js';

/** Loads the committed artifact, checks it against the manifest and starts the backend. */
export function createZk(opts: NodeZkOptions = {}): Promise<Zk> {
  return opts.offThread ? createZkOffThread(opts) : createZkLocal(opts);
}
