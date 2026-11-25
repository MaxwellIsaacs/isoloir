import type { Checkpoint, LogEntry, PollDef, Receipt } from '@sealed/protocol/core';
import type { CIRCUIT } from '@sealed/zk/node';
import type { Config } from './config.js';
import type { Limits } from './middleware/limits.js';
import type { Effects, Store } from './store/index.js';

export type { Effects } from './store/index.js';
export type { Limits } from './middleware/limits.js';

/** In-process events for SSE: `emit` after every committed append, `on` returns an unsubscribe. */
export interface Bus {
  emit(pollId: string): void;
  on(pollId: string, fn: () => void): () => void;
}

export interface Signer {
  keyId: string;
  pk: Uint8Array;
  checkpoint(pollId: string, size: number, head: string): Checkpoint;
}

export interface Verifier {
  /** There is no other state once compose() has returned. */
  state(): 'ready';
  circuit: typeof CIRCUIT;
  /** Queued and bounded. Throws SealedError('verifier_unavailable') when the queue is full or the backend throws. */
  verifyCredential(c: { root: string; scope: string; nullifier: string; signal: string; proof: Uint8Array }): Promise<boolean>;
  pedersenTree(commitments: string[]): Promise<{ root: string; roots: string[] }>;
}

export interface PollView {
  pollId: string;
  def: PollDef;
  status: 'open' | 'closed' | 'unsealed';
  sealPk: string;
  /** Present only once the key is public. */
  sealSk?: string;
  rollSize: number;
  ballotCount: number;
  scope: string;
  closesAt?: string;
}

export interface Ledger {
  createPoll(input: {
    pollId: string;
    def: PollDef;
    sealPk: string;
    adminHash: string;
    sealSk?: string;
    invites?: string[];
  }): Promise<{ checkpoint: Checkpoint }>;
  append(
    pollId: string,
    type: Exclude<LogEntry['type'], 'poll'>,
    body: unknown,
    effects?: Effects,
  ): Promise<{ entry: LogEntry; checkpoint: Checkpoint; receipt: Receipt }>;
  poll(pollId: string): PollView | null;
  rootHistory(pollId: string): Promise<{ has(root: string): boolean; current: string }>;
  roll(pollId: string): Promise<{ commitments: string[]; root: string }>;
  /** Constant-time compare of sha256(token) with the stored admin hash. */
  isAdmin(pollId: string, bearerToken: string | undefined): boolean;
}

export interface Ctx {
  config: Config;
  store: Store;
  ledger: Ledger;
  verifier: Verifier;
  signer: Signer;
  limits: Limits;
  clock: () => Date;
  bus: Bus;
}
