import type { FieldHex } from '@sealed/zk/browser';

export type ProverErrorCode = 'not_on_roll' | 'unsupported' | 'out_of_memory' | 'failed';

export interface PublicInputs {
  root: FieldHex;
  scope: FieldHex;
  nullifier: FieldHex;
  signal: FieldHex;
}

/** Wire encodings of spec 6.1. */
export interface Credential {
  root: FieldHex;
  nullifier: FieldHex;
  bk_pk: string;
  proof: string;
}

export type WorkerRequest =
  | { id: number; type: 'warm' }
  | { id: number; type: 'commitment'; secret: FieldHex }
  | { id: number; type: 'prepare'; pollId: string; secret: FieldHex; bkPk: Uint8Array; commitments: FieldHex[] }
  | { id: number; type: 'verify'; proof: Uint8Array; pub: PublicInputs };

export type WorkerResponse =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; code: ProverErrorCode; message: string };

/** What a successful `warm` returns. */
export interface WarmInfo {
  threads: number;
  isolated: boolean;
  warmMs: number;
}
