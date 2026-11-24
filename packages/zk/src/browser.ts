import { ZkInitError } from './common/errors.js';
import { createZkCore, type Zk } from './common/zk.js';

export * from './common/index.js';

export interface BrowserZkOptions {
  /** Worker threads; default min(4, hardwareConcurrency). */
  threads?: number;
  /** Where bb.js fetches the reference string from (a self-hosted `/crs/`). */
  crsPath?: string;
  /** Base URL serving sealed_ballot.json, sealed_ballot.vk and manifest.json. Default `/zk/`. */
  artifactBaseUrl?: string;
}

/** Fetches the artifact, checks it against the manifest and starts the backend. */
export async function createZk(opts: BrowserZkOptions = {}): Promise<Zk> {
  const base = (opts.artifactBaseUrl ?? '/zk/').replace(/\/?$/, '/');
  const get = async (name: string): Promise<Uint8Array> => {
    let res: Response;
    try {
      res = await fetch(`${base}${name}`);
    } catch (e) {
      throw new ZkInitError(`cannot fetch ${name}: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (!res.ok) throw new ZkInitError(`cannot fetch ${name}: HTTP ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  };
  const [circuit, vk, manifest] = await Promise.all([get('sealed_ballot.json'), get('sealed_ballot.vk'), get('manifest.json')]);
  const cores = typeof navigator === 'undefined' ? 1 : navigator.hardwareConcurrency || 1;
  return createZkCore(
    { circuit, vk, manifest },
    { threads: opts.threads ?? Math.min(4, cores), ...(opts.crsPath === undefined ? {} : { crsPath: opts.crsPath }) },
  );
}
