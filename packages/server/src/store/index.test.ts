import { afterEach, describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Checkpoint, LogEntry } from '@sealed/protocol/core';
import { openStore, StoreConflict, type Store } from './index.js';

const ZERO = '0'.repeat(64);
const PID = '0123456789abcdef';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const field = (n: number) => '0x' + n.toString(16).padStart(64, '0');
const cp = (size: number, head: string, pollId = PID): Checkpoint => ({ poll_id: pollId, size, head, at: '2026-01-01T12Z', key_id: '0123456789abcdef', sig: 'AAAA' });
const mk = (seq: number, prev: string, type: string, body: unknown): LogEntry =>
  ({ seq, prev, type, body, hash: sha(JSON.stringify([seq, type, body, prev])) }) as unknown as LogEntry;

function pollEntry(maxVoters = 3, invites?: string[], closes?: string): LogEntry {
  return mk(0, ZERO, 'poll', {
    v: 1,
    poll_id: PID,
    def: { questions: [], eligibility: invites ? 'invite' : 'link', max_voters: maxVoters, results: 'sealed', unseal: 'organiser', revote: false, ...(closes ? { closes } : {}) },
    seal_pk: 'AAAA',
    admin_hash: 'c'.repeat(64),
    ...(invites ? { invites } : {}),
    created: '2026-01-01T12:00Z',
    key_id: '0123456789abcdef',
  });
}

const dirs: string[] = [];
const open: Store[] = [];
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'sealed-store-'));
  dirs.push(d);
  return join(d, 'db.sqlite');
}
function fresh(opts: { maxVoters?: number; invites?: string[]; closes?: string; path?: string; id?: string } = {}) {
  const path = opts.path ?? tmp();
  const store = openStore(path);
  open.push(store);
  const e0 = pollEntry(opts.maxVoters, opts.invites, opts.closes);
  store.createPoll({ pollId: opts.id ?? PID, entry: e0, checkpoint: cp(1, e0.hash), adminHash: 'c'.repeat(64), invites: opts.invites, closesAt: opts.closes, sealSkEscrow: 'ESCROW' });
  return { store, path, e0 };
}
function join_(store: Store, prev: LogEntry, commitment: string, inviteHash?: string): LogEntry {
  const e = mk(prev.seq + 1, prev.hash, 'join', { commitment, ...(inviteHash ? { invite: inviteHash } : {}) });
  store.appendEntry(PID, e, cp(e.seq + 1, e.hash), { join: { commitment, inviteHash } });
  return e;
}
function dump(path: string): Record<string, unknown[]> {
  const db = new DatabaseSync(path, { readOnly: true });
  const out: Record<string, unknown[]> = {};
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[];
  for (const t of tables) out[t.name] = db.prepare(`SELECT * FROM "${t.name}"`).all();
  db.close();
  return out;
}
function conflict(fn: () => void): string {
  try {
    fn();
  } catch (e) {
    if (e instanceof StoreConflict) return e.code;
    throw e;
  }
  return 'none';
}

afterEach(() => {
  for (const s of open.splice(0)) {
    try {
      s.close();
    } catch {
      /* already closed */
    }
  }
  for (const d of dirs.splice(0)) rmSync(d.replace(/\/db\.sqlite$/, ''), { recursive: true, force: true });
});

describe('store', () => {
  it('migrations apply once and are idempotent on reopen', () => {
    const path = tmp();
    openStore(path).close();
    openStore(path).close();
    const db = new DatabaseSync(path, { readOnly: true });
    const rows = db.prepare('SELECT name FROM migrations').all() as { name: string }[];
    expect(rows.map((r) => r.name)).toEqual(['0001_init.sql']);
    expect((db.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode).toBe('wal');
    db.close();
  });

  it('create poll then read it back', () => {
    const { store, e0 } = fresh({ closes: '2026-02-01T10:00Z' });
    const poll = store.getPoll(PID)!;
    expect(poll).toMatchObject({ pollId: PID, sealPk: 'AAAA', status: 'open', rollSize: 0, ballotCount: 0, closesAt: '2026-02-01T10:00Z' });
    expect(poll.sealSk).toBeUndefined();
    expect(store.getEntries(PID, 0, 10)).toEqual([e0]);
    expect(store.getHead(PID)).toEqual({ size: 1, head: e0.hash, checkpoint: cp(1, e0.hash) });
    expect(store.listPollIds()).toEqual([PID]);
    expect(store.getPoll('ffffffffffffffff')).toBeNull();
    expect(store.getHead('ffffffffffffffff')).toBeNull();
    expect(conflict(() => store.createPoll({ pollId: PID, entry: e0, checkpoint: cp(1, e0.hash), adminHash: 'c'.repeat(64) }))).toBe('poll_exists');
    expect(store.takeEscrowedSealSk(PID)).toBe('ESCROW');
    expect(store.takeEscrowedSealSk(PID)).toBeNull();
  });

  it('append rejects a wrong seq or a wrong prev and writes nothing', () => {
    const { store, path, e0 } = fresh();
    const before = dump(path);
    const badSeq = mk(2, e0.hash, 'join', { commitment: field(1) });
    const badPrev = mk(1, 'f'.repeat(64), 'join', { commitment: field(1) });
    expect(conflict(() => store.appendEntry(PID, badSeq, cp(3, badSeq.hash), { join: { commitment: field(1) } }))).toBe('bad_sequence');
    expect(conflict(() => store.appendEntry(PID, badPrev, cp(2, badPrev.hash), { join: { commitment: field(1) } }))).toBe('bad_sequence');
    expect(dump(path)).toEqual(before);
  });

  it('a duplicate nullifier is refused by the database and the log is unchanged', () => {
    const { store, path, e0 } = fresh();
    const b1 = mk(1, e0.hash, 'ballot', { nullifier: field(9) });
    store.appendEntry(PID, b1, cp(2, b1.hash), { ballot: { nullifier: field(9) } });
    expect(store.hasNullifier(PID, field(9))).toBe(true);
    const before = dump(path);
    const b2 = mk(2, b1.hash, 'ballot', { nullifier: field(9), other: 1 });
    expect(conflict(() => store.appendEntry(PID, b2, cp(3, b2.hash), { ballot: { nullifier: field(9) } }))).toBe('duplicate_nullifier');
    expect(dump(path)).toEqual(before);
    expect(store.getPoll(PID)!.ballotCount).toBe(1);
  });

  it('a duplicate commitment is refused by the database and the log is unchanged', () => {
    const { store, path, e0 } = fresh();
    const j1 = join_(store, e0, field(5));
    const before = dump(path);
    const j2 = mk(2, j1.hash, 'join', { commitment: field(5), x: 1 });
    expect(conflict(() => store.appendEntry(PID, j2, cp(3, j2.hash), { join: { commitment: field(5) } }))).toBe('duplicate_commitment');
    expect(dump(path)).toEqual(before);
    expect(store.getCommitments(PID)).toEqual([field(5)]);
  });

  it('an invite can be used once, an unknown invite is refused', () => {
    const invites = ['a'.repeat(64), 'b'.repeat(64)];
    const { store, e0 } = fresh({ maxVoters: 2, invites });
    const j1 = join_(store, e0, field(1), invites[0]);
    expect(store.getInvites(PID)).toEqual([{ hash: invites[0], joined: true }, { hash: invites[1], joined: false }]);
    const again = mk(2, j1.hash, 'join', { commitment: field(2), invite: invites[0] });
    expect(conflict(() => store.appendEntry(PID, again, cp(3, again.hash), { join: { commitment: field(2), inviteHash: invites[0] } }))).toBe('invite_used');
    const unknown = mk(2, j1.hash, 'join', { commitment: field(2), invite: 'd'.repeat(64) });
    expect(conflict(() => store.appendEntry(PID, unknown, cp(3, unknown.hash), { join: { commitment: field(2), inviteHash: 'd'.repeat(64) } }))).toBe('invite_required');
    const none = mk(2, j1.hash, 'join', { commitment: field(2) });
    expect(conflict(() => store.appendEntry(PID, none, cp(3, none.hash), { join: { commitment: field(2) } }))).toBe('invite_required');
    expect(store.getPoll(PID)!.rollSize).toBe(1);
  });

  it('the roll cannot exceed max_voters', () => {
    const { store, e0 } = fresh({ maxVoters: 2 });
    const j1 = join_(store, e0, field(1));
    const j2 = join_(store, j1, field(2));
    const j3 = mk(3, j2.hash, 'join', { commitment: field(3) });
    expect(conflict(() => store.appendEntry(PID, j3, cp(4, j3.hash), { join: { commitment: field(3) } }))).toBe('roll_full');
    expect(store.getCommitments(PID)).toEqual([field(1), field(2)]);
  });

  it('append is atomic: a failure in the middle leaves no partial rows', () => {
    const { store, path, e0 } = fresh();
    const j1 = join_(store, e0, field(1));
    const before = dump(path);
    // The entry insert is the last data statement; reusing an existing hash trips UNIQUE (poll_id, hash).
    const clash = { ...mk(2, j1.hash, 'ballot', { nullifier: field(7) }), hash: e0.hash } as LogEntry;
    expect(() => store.appendEntry(PID, clash, cp(3, clash.hash), { join: { commitment: field(2) }, ballot: { nullifier: field(7) }, status: 'closed' })).toThrow(/UNIQUE/);
    expect(dump(path)).toEqual(before);
    expect(store.getPoll(PID)).toMatchObject({ rollSize: 1, ballotCount: 0, status: 'open' });
  });

  it('data survives close and reopen byte for byte', () => {
    const invites = ['a'.repeat(64), 'b'.repeat(64)];
    const { store, path, e0 } = fresh({ maxVoters: 2, invites });
    const j1 = join_(store, e0, field(1), invites[0]);
    const b = mk(2, j1.hash, 'ballot', { nullifier: field(4) });
    store.appendEntry(PID, b, cp(3, b.hash), { ballot: { nullifier: field(4) } });
    const snap = { entries: store.getEntries(PID, 0, 10), head: store.getHead(PID), poll: store.getPoll(PID), invites: store.getInvites(PID), commitments: store.getCommitments(PID) };
    const raw = dump(path);
    store.close();
    const again = openStore(path);
    open.push(again);
    expect({ entries: again.getEntries(PID, 0, 10), head: again.getHead(PID), poll: again.getPoll(PID), invites: again.getInvites(PID), commitments: again.getCommitments(PID) }).toEqual(snap);
    expect(snap.poll).toMatchObject({ rollSize: 1, ballotCount: 1 });
    expect(again.hasNullifier(PID, field(4))).toBe(true);
    again.close();
    expect(dump(path)).toEqual(raw);
  });

  it('a process killed mid write leaves a consistent database', async () => {
    const path = tmp();
    const child = spawn('npx', ['tsx', join(import.meta.dirname, 'kill-child.ts'), path], { stdio: ['ignore', 'pipe', 'inherit'], detached: true });
    await new Promise<void>((resolve, reject) => {
      child.on('error', reject);
      child.stdout.on('data', (d: Buffer) => {
        if (d.toString().includes('ready')) resolve();
      });
      child.on('exit', () => reject(new Error('child exited early')));
    });
    await new Promise((r) => setTimeout(r, 700));
    process.kill(-child.pid!, 'SIGKILL');
    await new Promise((r) => child.on('exit', r));

    const store = openStore(path);
    open.push(store);
    const head = store.getHead(PID)!;
    const db = new DatabaseSync(path, { readOnly: true });
    const count = Number((db.prepare('SELECT COUNT(*) AS n FROM entries').get() as { n: number }).n);
    db.close();
    expect(count).toBeGreaterThan(1);
    expect(head.size).toBe(count);
    const entries = store.getEntries(PID, 0, count + 1);
    expect(entries).toHaveLength(count);
    let prev = ZERO;
    entries.forEach((e, i) => {
      expect(e.seq).toBe(i);
      expect(e.prev).toBe(prev);
      expect(e.hash).toBe(sha(JSON.stringify([e.seq, e.type, e.body, e.prev])));
      prev = e.hash;
    });
    expect(head.head).toBe(prev);
    expect(store.getPoll(PID)!.rollSize).toBe(count - 1);
    expect(store.getCommitments(PID)).toHaveLength(count - 1);
  }, 60000);

  it('no table has a column for an address, a user agent or a per entry timestamp', () => {
    const path = tmp();
    openStore(path).close();
    const db = new DatabaseSync(path, { readOnly: true });
    const tables = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table'").all() as { name: string; sql: string }[];
    expect(tables.length).toBeGreaterThan(4);
    const banned = /(^|_)(ip|addr|address|ua|agent|user_agent|useragent|timestamp|ts|time|at|request|req|rid|host|ms)(_|$)/i;
    for (const t of tables) {
      const cols = db.prepare(`PRAGMA table_info("${t.name}")`).all() as { name: string }[];
      for (const c of cols) expect(`${t.name}.${c.name}`).not.toMatch(new RegExp(`\\.${banned.source}`, 'i'));
    }
    const entryCols = (db.prepare('PRAGMA table_info(entries)').all() as { name: string }[]).map((c) => c.name);
    expect(entryCols).toEqual(['poll_id', 'seq', 'type', 'body', 'prev', 'hash']);
    db.close();
  });

  it('duePolls returns only open polls past their closing minute', () => {
    const path = tmp();
    const a = fresh({ path, closes: '2026-02-01T10:00Z' });
    const mkPoll = (id: string, closes?: string) => {
      const e = { ...pollEntry(3, undefined, closes) } as LogEntry;
      const body = { ...(e.body as object), poll_id: id } as never;
      const ent = mk(0, ZERO, 'poll', body);
      a.store.createPoll({ pollId: id, entry: ent, checkpoint: cp(1, ent.hash, id), adminHash: 'c'.repeat(64), closesAt: closes });
      return ent;
    };
    mkPoll('1111111111111111', '2026-03-01T10:00Z');
    mkPoll('2222222222222222');
    const closedEntry = mkPoll('3333333333333333', '2026-01-15T10:00Z');
    const c = mk(1, closedEntry.hash, 'close', { closed: '2026-01-10T10:00Z', reason: 'organiser' });
    a.store.appendEntry('3333333333333333', c, cp(2, c.hash, '3333333333333333'), { status: 'closed' });
    expect(a.store.duePolls('2026-01-01T00:00Z')).toEqual([]);
    expect(a.store.duePolls('2026-02-01T09:59Z')).toEqual([]);
    expect(a.store.duePolls('2026-02-01T10:00Z')).toEqual([PID]);
    expect(a.store.duePolls('2026-03-01T10:00Z')).toEqual([PID, '1111111111111111']);
  });

  it('the server log appends under _server with no effects', () => {
    const store = openStore(':memory:');
    open.push(store);
    const h0 = mk(0, ZERO, 'head', { poll: 'a'.repeat(64), size: 1, head: 'b'.repeat(64) });
    store.appendEntry('_server', h0, cp(1, h0.hash, '_server'));
    const h1 = mk(1, h0.hash, 'head', { poll: 'a'.repeat(64), size: 2, head: 'c'.repeat(64) });
    store.appendEntry('_server', h1, cp(2, h1.hash, '_server'));
    expect(store.getHead('_server')?.size).toBe(2);
    expect(store.getEntries('_server', 1, 5)).toEqual([h1]);
    expect(store.listPollIds()).toEqual([]);
  });
});
