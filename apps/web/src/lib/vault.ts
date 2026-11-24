import { FieldHexSchema, isPollId, Receipt } from '@sealed/protocol/core';
import { z } from 'zod';

const b64u = z.string().min(1).regex(/^[A-Za-z0-9_-]+$/);

export const AdminRecord = z.object({
  admin_secret: b64u,
  labels: z.array(z.string()).optional(),
  invite_tokens: z.array(b64u).optional(),
});
export const VoterRecord = z.object({
  secret: FieldHexSchema,
  bk_sk: b64u,
  bk_pk: b64u,
  joined: z.object({ index: z.number().int().min(0), receipt: Receipt }).optional(),
  credential: z
    .object({ root: FieldHexSchema, nullifier: FieldHexSchema, bk_pk: b64u, proof: b64u })
    .optional(),
  cast: z.object({ receipt: Receipt, at: z.string() }).optional(),
});
export const ReceiptsRecord = z.array(Receipt);

const SCHEMAS = { admin: AdminRecord, voter: VoterRecord, receipts: ReceiptsRecord } as const;
export type VaultKinds = { [K in keyof typeof SCHEMAS]: z.infer<(typeof SCHEMAS)[K]> };
export type VaultKind = keyof VaultKinds;

export class VaultUnavailable extends Error {
  constructor(message = 'Browser storage is not available.') {
    super(message);
    this.name = 'VaultUnavailable';
  }
}

const PREFIX = 'sealed/v1/';
const keyOf = (pollId: string, kind: VaultKind) => `${PREFIX}${pollId}/${kind}`;

export function createVault(getStorage: () => Storage = () => globalThis.localStorage) {
  function store(): Storage {
    try {
      const s = getStorage();
      if (!s) throw new Error('no storage');
      return s;
    } catch {
      throw new VaultUnavailable();
    }
  }

  function get<K extends VaultKind>(kind: K, pollId: string): VaultKinds[K] | undefined {
    let raw: string | null;
    try {
      raw = store().getItem(keyOf(pollId, kind));
    } catch (e) {
      throw e instanceof VaultUnavailable ? e : new VaultUnavailable();
    }
    if (raw === null) return undefined;
    try {
      const parsed = SCHEMAS[kind].safeParse(JSON.parse(raw));
      return parsed.success ? (parsed.data as VaultKinds[K]) : undefined;
    } catch {
      return undefined;
    }
  }

  function set<K extends VaultKind>(kind: K, pollId: string, value: VaultKinds[K]): void {
    const checked = SCHEMAS[kind].parse(value);
    try {
      store().setItem(keyOf(pollId, kind), JSON.stringify(checked));
    } catch (e) {
      throw e instanceof VaultUnavailable ? e : new VaultUnavailable('Browser storage refused the write.');
    }
  }

  function update<K extends VaultKind>(
    kind: K,
    pollId: string,
    fn: (current: VaultKinds[K] | undefined) => VaultKinds[K],
  ): VaultKinds[K] {
    const next = fn(get(kind, pollId));
    set(kind, pollId, next);
    return next;
  }

  function remove(kind: VaultKind, pollId: string): void {
    try {
      store().removeItem(keyOf(pollId, kind));
    } catch (e) {
      throw e instanceof VaultUnavailable ? e : new VaultUnavailable();
    }
  }

  function listPolls(): string[] {
    const s = store();
    const ids = new Set<string>();
    try {
      for (let i = 0; i < s.length; i++) {
        const key = s.key(i);
        if (!key?.startsWith(PREFIX)) continue;
        const [id, kind] = key.slice(PREFIX.length).split('/');
        if (id && isPollId(id) && kind && kind in SCHEMAS) ids.add(id);
      }
    } catch {
      throw new VaultUnavailable();
    }
    return [...ids].sort();
  }

  return { get, set, update, remove, listPolls };
}

export const vault = createVault();
