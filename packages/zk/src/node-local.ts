import { readFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { ZkInitError } from './common/errors.js';
import { createZkCore, type Zk } from './common/zk.js';

export interface NodeZkOptions {
  /**
   * Run Barretenberg in its own worker thread, so that a verification or a hash never blocks the
   * caller's event loop. The server sets this; tools and tests that do not serve requests need not.
   */
  offThread?: boolean;
  /** Worker threads; default min(4, cores). Proving peaks at roughly 750 MB of memory. */
  threads?: number;
  /** Directory holding the reference string; default is bb.js's own (CRS_PATH or ~/.bb-crs). */
  crsPath?: string;
  /** Directory holding the artifact files; default is the committed packages/zk/artifacts. */
  artifactDir?: string;
}

const DEFAULT_DIR = fileURLToPath(new URL('../artifacts/', import.meta.url));

/** Loads the committed artifact, checks it against the manifest and starts the backend on this thread. */
export async function createZkLocal(opts: NodeZkOptions = {}): Promise<Zk> {
  const dir = opts.artifactDir ?? DEFAULT_DIR;
  const read = async (name: string): Promise<Uint8Array> => {
    try {
      return new Uint8Array(await readFile(`${dir.replace(/\/$/, '')}/${name}`));
    } catch (e) {
      throw new ZkInitError(`cannot read ${name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const [circuit, vk, manifest] = await Promise.all([read('sealed_ballot.json'), read('sealed_ballot.vk'), read('manifest.json')]);
  return createZkCore(
    { circuit, vk, manifest },
    { threads: opts.threads ?? Math.min(4, availableParallelism()), ...(opts.crsPath === undefined ? {} : { crsPath: opts.crsPath }) },
  );
}
