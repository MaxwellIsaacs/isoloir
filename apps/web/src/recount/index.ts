// Main-thread API of the recount. The heavy work lives in recount.worker.ts.
import type { Progress, Report } from '@sealed/protocol/bundle';
import type { RecountRequest, RecountResponse } from './messages';

export type { Progress, Report } from '@sealed/protocol/bundle';

export class RecountCancelled extends Error {
  constructor() {
    super('The recount was stopped.');
    this.name = 'RecountCancelled';
  }
}

export interface RecountOptions {
  onProgress?: (p: Progress) => void;
  signal?: AbortSignal;
  expectedServerPk?: string;
}

/** Runs verifyBundle in a dedicated worker and returns its Report. Abort terminates the worker. */
export function recount(bundle: unknown, opts: RecountOptions = {}): Promise<Report> {
  return new Promise<Report>((resolve, reject) => {
    if (opts.signal?.aborted) return reject(new RecountCancelled());
    const worker = new Worker(new URL('./recount.worker.ts', import.meta.url), { type: 'module' });
    const finish = (fn: () => void) => {
      opts.signal?.removeEventListener('abort', onAbort);
      worker.terminate();
      fn();
    };
    const onAbort = () => finish(() => reject(new RecountCancelled()));
    opts.signal?.addEventListener('abort', onAbort);
    worker.addEventListener('message', (ev: MessageEvent<RecountResponse>) => {
      const m = ev.data;
      if (m.type === 'progress') opts.onProgress?.(m.progress);
      else if (m.type === 'done') finish(() => resolve(m.report));
      else finish(() => reject(new Error(m.message)));
    });
    worker.addEventListener('error', (ev) => finish(() => reject(new Error(ev.message || 'The recount worker failed.'))));
    const req: RecountRequest = { type: 'start', bundle, ...(opts.expectedServerPk === undefined ? {} : { expectedServerPk: opts.expectedServerPk }) };
    worker.postMessage(req);
  });
}
