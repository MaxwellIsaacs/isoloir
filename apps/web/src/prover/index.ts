// Main-thread API of the browser prover. Everything heavy (bb.js, the circuit, the reference
// string) lives in prover.worker.ts; this file only talks to it.
import { signal, type Signal } from '@preact/signals';
import type { FieldHex } from '@sealed/zk/browser';
import type { Credential, ProverErrorCode, PublicInputs, WarmInfo, WorkerRequest, WorkerResponse } from './messages';

export type { Credential, PublicInputs } from './messages';

export type ProverState = 'idle' | 'loading' | 'ready' | 'proving' | 'error';
export interface ProverStatus {
  state: ProverState;
  /** 0..1, an estimate from elapsed time; it stays at or below 0.95 until the work returns. */
  progress: number;
}

export class ProverError extends Error {
  readonly code: ProverErrorCode;
  constructor(code: ProverErrorCode, message: string) {
    super(message);
    this.name = 'ProverError';
    this.code = code;
  }
}

export interface Prover {
  warm(): Promise<void>;
  status: Signal<ProverStatus>;
  commitment(secret: FieldHex): Promise<FieldHex>;
  prepareCredential(input: { pollId: string; secret: FieldHex; bkPk: Uint8Array; commitments: FieldHex[] }): Promise<Credential>;
  verify(proof: Uint8Array, pub: PublicInputs): Promise<boolean>;
  /** Measurements of the last warm-up, for the harness. */
  info(): WarmInfo | null;
  dispose(): void;
}

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;

const PROGRESS_CAP = 0.95;
const DEFAULT_LOAD_MS = 4000;

/** Fraction of an expected duration that has passed, as a saturating curve that never exceeds the cap. */
export function estimateProgress(elapsedMs: number, expectedMs: number): number {
  if (elapsedMs <= 0) return 0;
  return Math.min(PROGRESS_CAP, PROGRESS_CAP * (1 - Math.exp((-2.5 * elapsedMs) / Math.max(1, expectedMs))));
}

function supported(): boolean {
  return typeof WebAssembly !== 'undefined' && typeof Worker !== 'undefined';
}

class WorkerProver implements Prover {
  readonly status = signal<ProverStatus>({ state: 'idle', progress: 0 });
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: ProverError) => void }>();
  private warming: Promise<void> | null = null;
  private warmInfo: WarmInfo | null = null;
  private tail: Promise<unknown> = Promise.resolve();
  private credentials = new Map<string, Promise<Credential>>();
  private ticker: ReturnType<typeof setInterval> | null = null;
  private expectedProveMs = 8000;

  info(): WarmInfo | null {
    return this.warmInfo;
  }

  private set(state: ProverState, progress: number): void {
    this.status.value = { state, progress };
  }

  private startTicker(state: 'loading' | 'proving', expectedMs: () => number): void {
    this.stopTicker();
    const t0 = performance.now();
    this.set(state, 0);
    this.ticker = setInterval(() => {
      if (this.status.value.state !== state) return;
      this.set(state, estimateProgress(performance.now() - t0, expectedMs()));
    }, 100);
  }

  private stopTicker(): void {
    if (this.ticker !== null) clearInterval(this.ticker);
    this.ticker = null;
  }

  private ensureWorker(): Worker {
    if (!supported()) throw new ProverError('unsupported', 'This browser cannot run the prover.');
    if (this.worker) return this.worker;
    const w = new Worker(new URL('./prover.worker.ts', import.meta.url), { type: 'module' });
    w.addEventListener('message', (ev: MessageEvent<WorkerResponse>) => {
      const res = ev.data;
      const p = this.pending.get(res.id);
      if (!p) return;
      this.pending.delete(res.id);
      if (res.ok) p.resolve(res.result);
      else p.reject(new ProverError(res.code, res.message));
    });
    const crash = (message: string) => {
      const err = new ProverError(/memory/i.test(message) ? 'out_of_memory' : 'failed', message || 'The prover stopped unexpectedly.');
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
      this.stopTicker();
      this.set('error', 0);
      w.terminate();
      this.worker = null;
      this.warming = null;
      this.credentials.clear();
    };
    w.addEventListener('error', (ev) => crash(ev.message));
    w.addEventListener('messageerror', () => crash('The prover sent an unreadable message.'));
    this.worker = w;
    return w;
  }

  private call<T>(msg: DistributiveOmit<WorkerRequest, 'id'>, transfer: Transferable[] = []): Promise<T> {
    let worker: Worker;
    try {
      worker = this.ensureWorker();
    } catch (e) {
      return Promise.reject(e);
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      worker.postMessage({ ...msg, id }, transfer);
    });
  }

  /** Requests run one after another; a failure does not poison the queue. */
  private enqueue<T>(job: () => Promise<T>): Promise<T> {
    const run = this.tail.then(job, job);
    this.tail = run.catch(() => undefined);
    return run;
  }

  warm(): Promise<void> {
    if (this.warming) return this.warming;
    if (!supported()) {
      this.set('error', 0);
      return Promise.reject(new ProverError('unsupported', 'This browser cannot run the prover.'));
    }
    this.startTicker('loading', () => this.warmInfo?.warmMs ?? DEFAULT_LOAD_MS);
    const t0 = performance.now();
    const p = this.call<WarmInfo>({ type: 'warm' }).then(
      (info) => {
        this.warmInfo = { ...info, warmMs: Math.round(performance.now() - t0) };
        // Proving took about as long as warm-up plus a fixed cost on the measured machine; scale from that.
        this.expectedProveMs = Math.min(60000, Math.max(4000, this.warmInfo.warmMs * 1.5));
        this.stopTicker();
        this.set('ready', 1);
      },
      (e: unknown) => {
        this.stopTicker();
        this.set('error', 0);
        this.warming = null;
        throw e;
      },
    );
    this.warming = p;
    return p;
  }

  commitment(secret: FieldHex): Promise<FieldHex> {
    return this.enqueue(async () => {
      await this.warm();
      return this.call<FieldHex>({ type: 'commitment', secret });
    });
  }

  prepareCredential(input: { pollId: string; secret: FieldHex; bkPk: Uint8Array; commitments: FieldHex[] }): Promise<Credential> {
    const key = [input.pollId, input.secret, Array.from(input.bkPk, (b) => b.toString(16).padStart(2, '0')).join(''), input.commitments.join(',')].join('|');
    const existing = this.credentials.get(key);
    if (existing) return existing;
    const p = this.enqueue(async () => {
      await this.warm();
      this.startTicker('proving', () => this.expectedProveMs);
      try {
        const cred = await this.call<Credential>({
          type: 'prepare',
          pollId: input.pollId,
          secret: input.secret,
          bkPk: input.bkPk.slice(),
          commitments: input.commitments,
        });
        this.stopTicker();
        this.set('ready', 1);
        return cred;
      } catch (e) {
        this.stopTicker();
        // A rejected request (not on the roll) leaves the prover usable; a crash already set 'error'.
        if (this.status.value.state !== 'error') this.set('ready', 1);
        throw e;
      }
    });
    this.credentials.set(key, p);
    p.catch(() => {
      if (this.credentials.get(key) === p) this.credentials.delete(key);
    });
    return p;
  }

  verify(proof: Uint8Array, pub: PublicInputs): Promise<boolean> {
    return this.enqueue(async () => {
      await this.warm();
      return this.call<boolean>({ type: 'verify', proof: proof.slice(), pub });
    });
  }

  dispose(): void {
    this.stopTicker();
    const err = new ProverError('failed', 'The prover was shut down.');
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
    this.worker?.terminate();
    this.worker = null;
    this.warming = null;
    this.warmInfo = null;
    this.credentials.clear();
    this.set('idle', 0);
  }
}

let shared: WorkerProver | null = null;

/** One shared worker per page, created lazily. */
export function getProver(): Prover {
  shared ??= new WorkerProver();
  return shared;
}
