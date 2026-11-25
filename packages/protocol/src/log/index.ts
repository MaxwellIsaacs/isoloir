// The tamper-evident log of spec 6.5 as a pure library. No clock, no node: imports; time is passed in.
import {
  Checkpoint as CheckpointSchema,
  H,
  LogEntry as LogEntrySchema,
  Receipt as ReceiptSchema,
  ServerLogEntry as ServerLogEntrySchema,
  canonical,
  canonicalBytes,
  fromB64u,
  hourStamp,
  sha256,
  toB64u,
  toHex,
  utf8,
} from '../core/index.js';
import type { Checkpoint, LogEntry, Receipt, ServerLogEntry } from '../core/index.js';
import { signCheckpointDigest, verifyCheckpointDigest } from '../crypto/index.js';

export const ZERO_HASH = '0'.repeat(64);
export const SERVER_LOG_ID = '_server';

/** Anything with the entry envelope: poll log entries and server log entries alike. */
export interface ChainEntry {
  seq: number;
  type: string;
  body: unknown;
  prev: string;
  hash: string;
}

export function entryHash(e: { seq: number; type: string; body: unknown; prev: string }): string {
  return toHex(sha256(canonicalBytes({ seq: e.seq, type: e.type, body: e.body, prev: e.prev })));
}

export function makeEntry(prev: LogEntry | null, type: LogEntry['type'], body: unknown): LogEntry {
  if (type === 'poll' && prev !== null) throw new Error('the poll entry is always seq 0');
  if (type !== 'poll' && prev === null) throw new Error('only the poll entry can start a log');
  const seq = prev === null ? 0 : prev.seq + 1;
  const prevHash = prev === null ? ZERO_HASH : prev.hash;
  const hash = entryHash({ seq, type, body, prev: prevHash });
  return LogEntrySchema.parse({ seq, type, body, prev: prevHash, hash });
}

export function makeServerEntry(prev: ServerLogEntry | null, body: unknown): ServerLogEntry {
  const seq = prev === null ? 0 : prev.seq + 1;
  const prevHash = prev === null ? ZERO_HASH : prev.hash;
  const hash = entryHash({ seq, type: 'head', body, prev: prevHash });
  return ServerLogEntrySchema.parse({ seq, type: 'head', body, prev: prevHash, hash });
}

type ChainResult = { ok: true; head: string; size: number } | { ok: false; at: number; reason: string };

/** `at` is the index into `entries`. With `from`, `entries` continues after that verified entry. */
export function verifyChain(entries: ChainEntry[], opts?: { from?: { seq: number; hash: string } }): ChainResult {
  let seq = opts?.from ? opts.from.seq + 1 : 0;
  let prev = opts?.from ? opts.from.hash : ZERO_HASH;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!;
    if (e.seq !== seq) return { ok: false, at: i, reason: `expected seq ${seq}, found ${String(e.seq)}` };
    if (e.prev !== prev) return { ok: false, at: i, reason: `entry ${seq} does not link to the entry before it` };
    let h: string;
    try {
      h = entryHash(e);
    } catch {
      return { ok: false, at: i, reason: `entry ${seq} cannot be hashed` };
    }
    if (e.hash !== h) return { ok: false, at: i, reason: `entry ${seq} does not match its hash` };
    prev = e.hash;
    seq++;
  }
  return { ok: true, head: prev, size: seq };
}

export function checkpointDigest(c: { poll_id: string; size: number; head: string; at: string }): Uint8Array {
  return H('sealed/v1/checkpoint', utf8(canonical({ poll_id: c.poll_id, size: c.size, head: c.head, at: c.at })));
}

export function signCheckpoint(
  serverSk: Uint8Array,
  keyId: string,
  poll_id: string,
  size: number,
  head: string,
  now: Date,
): Checkpoint {
  const at = hourStamp(now);
  const sig = toB64u(signCheckpointDigest(serverSk, checkpointDigest({ poll_id, size, head, at })));
  return CheckpointSchema.parse({ poll_id, size, head, at, key_id: keyId, sig });
}

export function verifyCheckpoint(c: Checkpoint, serverPk: Uint8Array): boolean {
  try {
    const parsed = CheckpointSchema.safeParse(c);
    if (!parsed.success) return false;
    const cp = parsed.data;
    if (!(serverPk instanceof Uint8Array) || serverPk.length !== 32) return false;
    if (cp.key_id !== toHex(sha256(serverPk)).slice(0, 16)) return false;
    const sig = fromB64u(cp.sig);
    if (sig.length !== 64) return false;
    return verifyCheckpointDigest(serverPk, checkpointDigest(cp), sig);
  } catch {
    return false;
  }
}

export function makeReceipt(entry: LogEntry, checkpoint: Checkpoint): Receipt {
  if (checkpoint.size <= entry.seq) throw new Error('the checkpoint does not cover the entry');
  return ReceiptSchema.parse({ poll_id: checkpoint.poll_id, seq: entry.seq, hash: entry.hash, checkpoint });
}

export type ReceiptFailure = 'bad_signature' | 'entry_missing' | 'entry_changed' | 'log_rewritten' | 'log_shrank';

export function checkReceipt(
  r: Receipt,
  entries: LogEntry[],
  latest: Checkpoint,
  serverPk: Uint8Array,
): { ok: true } | { ok: false; reason: ReceiptFailure } {
  const fail = (reason: ReceiptFailure) => ({ ok: false as const, reason });
  if (!verifyCheckpoint(latest, serverPk) || !verifyCheckpoint(r.checkpoint, serverPk)) return fail('bad_signature');
  if (r.poll_id !== latest.poll_id || r.poll_id !== r.checkpoint.poll_id) return fail('bad_signature');
  if (latest.size < r.checkpoint.size || latest.size <= r.seq) return fail('log_shrank');
  const e = entries[r.seq];
  if (!e) return fail('entry_missing');
  let recomputed: string;
  try {
    recomputed = entryHash(e);
  } catch {
    return fail('entry_changed');
  }
  if (e.hash !== r.hash || recomputed !== r.hash) return fail('entry_changed');
  if (entries.length < latest.size) return fail('log_rewritten');
  const covered = entries.slice(0, latest.size);
  const chain = verifyChain(covered);
  if (!chain.ok || chain.head !== latest.head) return fail('log_rewritten');
  if (covered[r.checkpoint.size - 1]?.hash !== r.checkpoint.head) return fail('log_rewritten');
  return { ok: true };
}

/** The older head must be the hash of entry `older.size - 1` in the newer log. Signatures are not checked here. */
export function checkConsistency(older: Checkpoint, newer: Checkpoint, entries: ChainEntry[]): boolean {
  if (older.poll_id !== newer.poll_id) return false;
  if (older.size > newer.size || entries.length < newer.size) return false;
  const covered = entries.slice(0, newer.size);
  const chain = verifyChain(covered);
  if (!chain.ok || chain.head !== newer.head) return false;
  if (older.size === 0) return older.head === ZERO_HASH;
  return covered[older.size - 1]!.hash === older.head;
}

export function rollOf(entries: LogEntry[]): string[] {
  const out: string[] = [];
  for (const e of entries) if (e.type === 'join') out.push(e.body.commitment);
  return out;
}

export function structureErrors(entries: LogEntry[]): string[] {
  const errs: string[] = [];
  const first = entries[0];
  if (!first || first.type !== 'poll') {
    errs.push('seq 0: the first entry must be the poll entry');
    return errs;
  }
  const def = first.body.def;
  const invites = new Set(first.body.invites ?? []);
  const usedInvites = new Set<string>();
  const commitments = new Set<string>();
  const nullifiers = new Set<string>();
  let closed = false;
  let unsealed = false;
  let tallied = false;
  let joins = 0;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!;
    const at = `seq ${e.seq}`;
    switch (e.type) {
      case 'poll':
        if (i > 0) errs.push(`${at}: a poll entry is only allowed at seq 0`);
        break;
      case 'join': {
        if (closed) errs.push(`${at}: join after close`);
        joins++;
        if (joins > def.max_voters) errs.push(`${at}: join count is above max_voters`);
        if (commitments.has(e.body.commitment)) errs.push(`${at}: duplicate commitment`);
        commitments.add(e.body.commitment);
        if (def.eligibility === 'invite') {
          const inv = e.body.invite;
          if (inv === undefined || !invites.has(inv)) errs.push(`${at}: invite is not in the poll invites`);
          else if (usedInvites.has(inv)) errs.push(`${at}: invite used twice`);
          else usedInvites.add(inv);
        }
        break;
      }
      case 'ballot':
        if (closed) errs.push(`${at}: ballot after close`);
        if (nullifiers.has(e.body.nullifier)) errs.push(`${at}: duplicate nullifier`);
        nullifiers.add(e.body.nullifier);
        break;
      case 'revote':
        if (!def.revote) errs.push(`${at}: revote in a poll that does not allow it`);
        if (!nullifiers.has(e.body.nullifier)) errs.push(`${at}: revote for a nullifier with no ballot`);
        break;
      case 'close':
        if (closed) errs.push(`${at}: more than one close`);
        closed = true;
        break;
      case 'unseal':
        if (unsealed) errs.push(`${at}: more than one unseal`);
        if (!closed) {
          if (def.results !== 'live') errs.push(`${at}: unseal before close in a poll that is not live`);
          else if (e.seq !== 1) errs.push(`${at}: in a live poll the unseal is seq 1`);
        }
        unsealed = true;
        break;
      case 'tally':
        if (tallied) errs.push(`${at}: more than one tally`);
        if (!unsealed) errs.push(`${at}: tally before unseal`);
        tallied = true;
        break;
    }
  }
  return errs;
}
