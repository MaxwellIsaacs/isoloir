import { DatabaseSync } from 'node:sqlite';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Checkpoint, LogEntry, PollDef } from '@sealed/protocol/core';

export type StoreConflictCode =
  | 'poll_exists'
  | 'duplicate_commitment'
  | 'duplicate_nullifier'
  | 'invite_used'
  | 'invite_required'
  | 'roll_full'
  | 'bad_sequence'
  | 'closed';

export class StoreConflict extends Error {
  code: StoreConflictCode;
  constructor(code: StoreConflictCode) {
    super(code);
    this.name = 'StoreConflict';
    this.code = code;
  }
}

export type Effects = {
  join?: { commitment: string; inviteHash?: string };
  ballot?: { nullifier: string };
  status?: 'closed' | 'unsealed';
  revealSealSk?: string;
};

export interface PollRow {
  pollId: string;
  def: PollDef;
  sealPk: string;
  adminHash: string;
  status: 'open' | 'closed' | 'unsealed';
  rollSize: number;
  ballotCount: number;
  sealSk?: string;
  closesAt?: string;
}

export interface Store {
  createPoll(input: {
    pollId: string;
    entry: LogEntry;
    checkpoint: Checkpoint;
    adminHash: string;
    sealSkEscrow?: string;
    invites?: string[];
    closesAt?: string;
  }): void;
  appendEntry(pollId: string, entry: LogEntry, checkpoint: Checkpoint, effects?: Effects): void;
  getPoll(pollId: string): PollRow | null;
  getEntries(pollId: string, from: number, limit: number): LogEntry[];
  getHead(pollId: string): { size: number; head: string; checkpoint: Checkpoint } | null;
  getCommitments(pollId: string): string[];
  hasNullifier(pollId: string, nullifier: string): boolean;
  getInvites(pollId: string): { hash: string; joined: boolean }[];
  takeEscrowedSealSk(pollId: string): string | null;
  duePolls(nowMinuteStamp: string): string[];
  listPollIds(): string[];
  close(): void;
}

const ZERO = '0'.repeat(64);

/** Migrations live in src/store/migrations; tsc does not copy .sql, so a built tree looks back at src. */
function migrationsDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const d of [join(here, 'migrations'), join(here, '..', '..', 'src', 'store', 'migrations')]) {
    if (existsSync(d)) return d;
  }
  throw new Error('store migrations directory not found');
}

function migrate(db: DatabaseSync): void {
  db.exec('CREATE TABLE IF NOT EXISTS migrations (name TEXT PRIMARY KEY, applied INTEGER NOT NULL)');
  const dir = migrationsDir();
  const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
  const done = new Set((db.prepare('SELECT name FROM migrations').all() as { name: string }[]).map((r) => r.name));
  for (const f of files) {
    if (done.has(f)) continue;
    const sql = readFileSync(join(dir, f), 'utf8');
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(sql);
      db.prepare('INSERT INTO migrations (name, applied) VALUES (?, 1)').run(f);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
}

type Row = Record<string, string | number | bigint | null | Uint8Array>;

export function openStore(path: string): Store {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = FULL');
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db);

  const q = (sql: string) => db.prepare(sql);
  const get = (sql: string, ...a: (string | number)[]) => q(sql).get(...a) as Row | undefined;
  const all = (sql: string, ...a: (string | number)[]) => q(sql).all(...a) as Row[];
  const run = (sql: string, ...a: (string | number | null)[]) => q(sql).run(...a);

  function tx<T>(fn: () => T): T {
    db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      db.exec('COMMIT');
      return out;
    } catch (e) {
      try {
        db.exec('ROLLBACK');
      } catch {
        /* transaction already gone */
      }
      throw mapError(e);
    }
  }

  function mapError(e: unknown): unknown {
    if (e instanceof StoreConflict) return e;
    const msg = e instanceof Error ? e.message : '';
    if (/UNIQUE constraint failed: commitments\./.test(msg)) return new StoreConflict('duplicate_commitment');
    if (/UNIQUE constraint failed: nullifiers\./.test(msg)) return new StoreConflict('duplicate_nullifier');
    if (/UNIQUE constraint failed: polls\./.test(msg)) return new StoreConflict('poll_exists');
    return e;
  }

  function insertEntry(pollId: string, e: LogEntry, cp: Checkpoint): void {
    run('INSERT INTO entries (poll_id, seq, type, body, prev, hash) VALUES (?, ?, ?, ?, ?, ?)', pollId, e.seq, e.type, JSON.stringify(e.body), e.prev, e.hash);
    run(
      'INSERT INTO checkpoints (poll_id, size, head, checkpoint) VALUES (?, ?, ?, ?) ON CONFLICT (poll_id) DO UPDATE SET size = excluded.size, head = excluded.head, checkpoint = excluded.checkpoint',
      pollId,
      cp.size,
      cp.head,
      JSON.stringify(cp),
    );
  }

  function toEntry(r: Row): LogEntry {
    return { seq: Number(r.seq), type: r.type as string, body: JSON.parse(r.body as string), prev: r.prev as string, hash: r.hash as string } as LogEntry;
  }

  return {
    createPoll(input) {
      const { pollId, entry, checkpoint } = input;
      if (entry.type !== 'poll') throw new Error('first entry must be a poll entry');
      if (entry.seq !== 0 || entry.prev !== ZERO) throw new StoreConflict('bad_sequence');
      const body = entry.body;
      tx(() => {
        if (get('SELECT 1 AS x FROM polls WHERE poll_id = ?', pollId)) throw new StoreConflict('poll_exists');
        run(
          'INSERT INTO polls (poll_id, def, seal_pk, admin_hash, max_voters, escrow_sk, created, closes_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          pollId,
          JSON.stringify(body.def),
          body.seal_pk,
          input.adminHash,
          body.def.max_voters,
          input.sealSkEscrow ?? null,
          body.created,
          input.closesAt ?? null,
        );
        for (const h of input.invites ?? []) run('INSERT INTO invites (poll_id, hash, joined) VALUES (?, ?, 0)', pollId, h);
        insertEntry(pollId, entry, checkpoint);
      });
    },

    appendEntry(pollId, entry, checkpoint, effects = {}) {
      tx(() => {
        const last = get('SELECT seq, hash FROM entries WHERE poll_id = ? ORDER BY seq DESC LIMIT 1', pollId);
        const size = last ? Number(last.seq) + 1 : 0;
        const head = last ? (last.hash as string) : ZERO;
        if (entry.seq !== size || entry.prev !== head) throw new StoreConflict('bad_sequence');
        const poll = get('SELECT status, max_voters, roll_size FROM polls WHERE poll_id = ?', pollId);
        if (effects.join || effects.ballot || effects.status || effects.revealSealSk !== undefined) {
          if (!poll) throw new StoreConflict('bad_sequence');
        }
        if ((effects.join || effects.ballot) && poll!.status !== 'open') throw new StoreConflict('closed');
        if (effects.join) {
          const { commitment, inviteHash } = effects.join;
          const rollSize = Number(poll!.roll_size);
          if (rollSize >= Number(poll!.max_voters)) throw new StoreConflict('roll_full');
          const hasInvites = get('SELECT 1 AS x FROM invites WHERE poll_id = ? LIMIT 1', pollId) !== undefined;
          if (hasInvites) {
            if (inviteHash === undefined) throw new StoreConflict('invite_required');
            const inv = get('SELECT joined FROM invites WHERE poll_id = ? AND hash = ?', pollId, inviteHash);
            if (!inv) throw new StoreConflict('invite_required');
            if (Number(inv.joined) !== 0) throw new StoreConflict('invite_used');
            run('UPDATE invites SET joined = 1 WHERE poll_id = ? AND hash = ?', pollId, inviteHash);
          }
          run('INSERT INTO commitments (poll_id, leaf, commitment) VALUES (?, ?, ?)', pollId, rollSize, commitment);
          run('UPDATE polls SET roll_size = roll_size + 1 WHERE poll_id = ?', pollId);
        }
        if (effects.ballot) {
          run('INSERT INTO nullifiers (poll_id, nullifier) VALUES (?, ?)', pollId, effects.ballot.nullifier);
          run('UPDATE polls SET ballot_count = ballot_count + 1 WHERE poll_id = ?', pollId);
        }
        if (effects.status) run('UPDATE polls SET status = ? WHERE poll_id = ?', effects.status, pollId);
        if (effects.revealSealSk !== undefined) run('UPDATE polls SET seal_sk = ?, escrow_sk = NULL WHERE poll_id = ?', effects.revealSealSk, pollId);
        insertEntry(pollId, entry, checkpoint);
      });
    },

    getPoll(pollId) {
      const r = get('SELECT * FROM polls WHERE poll_id = ?', pollId);
      if (!r) return null;
      const row: PollRow = {
        pollId: r.poll_id as string,
        def: JSON.parse(r.def as string) as PollDef,
        sealPk: r.seal_pk as string,
        adminHash: r.admin_hash as string,
        status: r.status as PollRow['status'],
        rollSize: Number(r.roll_size),
        ballotCount: Number(r.ballot_count),
      };
      if (r.seal_sk !== null) row.sealSk = r.seal_sk as string;
      if (r.closes_at !== null) row.closesAt = r.closes_at as string;
      return row;
    },

    getEntries(pollId, from, limit) {
      return all('SELECT seq, type, body, prev, hash FROM entries WHERE poll_id = ? AND seq >= ? ORDER BY seq ASC LIMIT ?', pollId, from, limit).map(toEntry);
    },

    getHead(pollId) {
      const r = get('SELECT size, head, checkpoint FROM checkpoints WHERE poll_id = ?', pollId);
      if (!r) return null;
      return { size: Number(r.size), head: r.head as string, checkpoint: JSON.parse(r.checkpoint as string) as Checkpoint };
    },

    getCommitments(pollId) {
      return all('SELECT commitment FROM commitments WHERE poll_id = ? ORDER BY leaf ASC', pollId).map((r) => r.commitment as string);
    },

    hasNullifier(pollId, nullifier) {
      return get('SELECT 1 AS x FROM nullifiers WHERE poll_id = ? AND nullifier = ?', pollId, nullifier) !== undefined;
    },

    getInvites(pollId) {
      return all('SELECT hash, joined FROM invites WHERE poll_id = ? ORDER BY hash ASC', pollId).map((r) => ({ hash: r.hash as string, joined: Number(r.joined) !== 0 }));
    },

    takeEscrowedSealSk(pollId) {
      return tx(() => {
        const r = get('SELECT escrow_sk FROM polls WHERE poll_id = ?', pollId);
        if (!r || r.escrow_sk === null) return null;
        run('UPDATE polls SET escrow_sk = NULL WHERE poll_id = ?', pollId);
        return r.escrow_sk as string;
      });
    },

    duePolls(now) {
      return all("SELECT poll_id FROM polls WHERE status = 'open' AND closes_at IS NOT NULL AND closes_at <= ? ORDER BY closes_at ASC, poll_id ASC", now).map((r) => r.poll_id as string);
    },

    listPollIds() {
      return all('SELECT poll_id FROM polls ORDER BY poll_id ASC').map((r) => r.poll_id as string);
    },

    close() {
      db.close();
    },
  };
}
