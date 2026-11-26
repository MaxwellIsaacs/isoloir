// Finding 3 of legacy/REVIEW.md: anonymity held in the math and leaked at the edges. One real session
// (two voters, two real proofs) runs against a spawned server that is sent a distinctive client address
// and user agent on every request; the tests then look everywhere for those and for the choices.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@sealed/protocol/core', () => import('../../../protocol/src/core/index.js'));
vi.mock('@sealed/protocol/crypto', () => import('../../../protocol/src/crypto/index.js'));
vi.mock('@sealed/protocol/log', () => import('../../../protocol/src/log/index.js'));
vi.mock('@sealed/protocol/testing', () => import('../../../protocol/src/testing/index.js'));
vi.mock('@sealed/zk/node', () => import('../../../zk/src/node.js'));

import { cpSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fromB64u, toB64u, toHex } from '@sealed/protocol/core';
import { encodeAnswers, seal } from '@sealed/protocol/crypto';
import { createZk, type Zk } from '@sealed/zk/node';
import { closeAndUnseal, createPoll, postBallot, Voter, type Poll } from './client.js';
import { http, noLimits, spawnServer, trace, tmpDir, type HttpResult, type Running } from './spawn.js';

const FORWARDED = '203.0.113.77';
const AGENT = 'SecProbeAgent/9.9 (distinctive)';
const OPTIONS = ['Pickled herring', 'Marmalade surprise', 'Anchovy ice cream'];

let zk: Zk;
let server: Running;
let poll: Poll;
const captured: HttpResult[] = [];
let sealedViews: { results: HttpResult; poll: HttpResult } | undefined;
let live: string; // database files read while the server still runs (WAL included)
let dbCopy: string;
let stderrAtEnd = '';

function allBytes(dir: string): Buffer {
  return Buffer.concat(readdirSync(dir).filter((f) => f.startsWith('sealed.db')).map((f) => readFileSync(join(dir, f))));
}

beforeAll(async () => {
  zk = await createZk({ threads: 2 });
  server = await spawnServer({ env: { ...noLimits, SEALED_TRUST_PROXY: '1' } });
  trace.headers = { 'x-forwarded-for': FORWARDED, 'user-agent': AGENT };
  trace.responses = captured;
  try {
    poll = await createPoll(server.origin, { def: { questions: [{ kind: 'single', prompt: 'What is for lunch?', options: OPTIONS }] } });
    const a = await Voter.make(zk);
    const b = await Voter.make(zk);
    await a.join(poll);
    await b.join(poll);
    const ca = await a.credential(poll);
    expect((await postBallot(poll, a.ballot(poll, ca, [0]))).status).toBe(201);
    const cb = await b.credential(poll);
    expect((await postBallot(poll, b.ballot(poll, cb, [2]))).status).toBe(201);
    await http(server.origin, 'GET', `/api/polls/${poll.pollId}/entries?from=0&limit=500`);
    await http(server.origin, 'GET', `/api/polls/${poll.pollId}/bundle`);
    await http(server.origin, 'GET', '/api/log?from=0&limit=50');
    sealedViews = {
      results: await http(server.origin, 'GET', `/api/polls/${poll.pollId}/results`),
      poll: await http(server.origin, 'GET', `/api/polls/${poll.pollId}`),
    };
    live = allBytes(server.dataDir).toString('latin1');
    // A copy of the live files (database and WAL together) for the table walk.
    dbCopy = tmpDir('sealed-leak-');
    cpSync(server.dataDir, dbCopy, { recursive: true });
  } finally {
    trace.headers = {};
    trace.responses = null;
  }
}, 600000);

afterAll(async () => {
  stderrAtEnd = server?.stderr() ?? '';
  await server?.kill().catch(() => undefined);
  server?.cleanup();
  await zk?.destroy();
});

describe('finding 3: leaks at the edges', () => {
  it('8.a the server never stores or sees a plaintext choice before unseal in organiser mode', () => {
    const sealKeyB64 = toB64u(poll.sealSk);
    const sealKeyHex = toHex(poll.sealSk);
    // 1. the raw database and WAL bytes
    expect(live).not.toContain(sealKeyB64);
    expect(live).not.toContain(sealKeyHex);
    expect(live).not.toContain('"answers"');
    // 2. every cell of every table
    const db = new DatabaseSync(join(dbCopy, 'sealed.db'), { readOnly: true });
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name);
    expect(tables).toEqual(expect.arrayContaining(['polls', 'entries', 'checkpoints', 'commitments', 'nullifiers']));
    let cells = 0;
    for (const t of tables) {
      for (const row of db.prepare(`SELECT * FROM "${t}"`).all() as Record<string, unknown>[]) {
        for (const [col, v] of Object.entries(row)) {
          cells++;
          const text = typeof v === 'string' ? v : '';
          expect(text, `${t}.${col}`).not.toContain(sealKeyB64);
          expect(text, `${t}.${col}`).not.toContain('"answers"');
          // The option texts are part of the public poll definition and appear only there.
          const isDef = (t === 'polls' && col === 'def') || (t === 'entries' && col === 'body' && String(row.type) === 'poll');
          if (!isDef) for (const o of OPTIONS) expect(text, `${t}.${col}`).not.toContain(o);
        }
      }
    }
    expect(cells).toBeGreaterThan(20);
    // The escrow column holds no key for an organiser poll, and the revealed key column is empty.
    const p = db.prepare('SELECT seal_sk, escrow_sk FROM polls WHERE poll_id = ?').get(poll.pollId) as { seal_sk: string | null; escrow_sk: string | null };
    expect(p.seal_sk).toBeNull();
    expect(p.escrow_sk).toBeNull();
    db.close();
    // 3. nothing the server said, before unseal, carries the key or a choice
    for (const r of captured) {
      expect(r.text).not.toContain(sealKeyB64);
      expect(r.text).not.toContain('"answers"');
    }
    expect(server.stderr()).not.toContain(sealKeyB64);
    // 4. a ciphertext in the log is not the plaintext
    expect(captured.some((r) => r.text.includes('"type":"ballot"'))).toBe(true);
  });

  it('8.a there is no per slot path endpoint', async () => {
    const id = poll.pollId;
    const roll = (await http(server.origin, 'GET', `/api/polls/${id}/roll`)).json as { commitments: string[]; root: string };
    const commitment = roll.commitments[0]!;
    const candidates = [
      `/api/polls/${id}/path`,
      `/api/polls/${id}/path/0`,
      `/api/polls/${id}/path/${commitment}`,
      `/api/polls/${id}/paths`,
      `/api/polls/${id}/roll/0`,
      `/api/polls/${id}/roll/${commitment}`,
      `/api/polls/${id}/proof/0`,
      `/api/polls/${id}/merkle/0`,
      `/api/polls/${id}/leaf/0`,
      `/api/polls/${id}/slot/0`,
      `/api/path/${id}/0`,
    ];
    for (const path of candidates) {
      const r = await http(server.origin, 'GET', path);
      expect(r.status, path).toBe(404);
    }
    // Asking the roll for one slot, or one commitment, still returns the whole roll.
    for (const q of ['?index=1', `?commitment=${commitment}`, '?leaf=0', '?path=1']) {
      const r = await http(server.origin, 'GET', `/api/polls/${id}/roll${q}`);
      expect(r.status).toBe(200);
      expect((r.json as { commitments: string[] }).commitments).toEqual(roll.commitments);
      expect(Object.keys(r.json).sort()).toEqual(['commitments', 'root']);
    }
  });

  it('8.a no response and no log line of a full voting session contains the client address or user agent', async () => {
    expect(captured.length).toBeGreaterThan(10);
    const addrs = [FORWARDED, '127.0.0.1', '::1', '::ffff:127.0.0.1'];
    for (const r of captured) {
      const head = [...r.headers.entries()].map(([k, v]) => `${k}: ${v}`).join('\n');
      expect(head).not.toContain(AGENT);
      expect(r.text).not.toContain(AGENT);
      for (const a of addrs) {
        expect(head).not.toContain(a);
        expect(r.text).not.toContain(a);
      }
    }
    const err = (stderrAtEnd || server.stderr()).split('\n').filter((l) => l.trim() !== '' && !l.includes('sealed listening on'));
    for (const line of err) {
      expect(line).not.toContain(AGENT);
      expect(line).not.toMatch(/SecProbe|user[-_ ]?agent/i);
      for (const a of addrs) expect(line).not.toContain(a);
    }
    // Every line the server printed is a JSON line with no address field.
    for (const line of server.stderr().split('\n').filter((l) => l.startsWith('{'))) {
      const o = JSON.parse(line) as Record<string, unknown>;
      for (const k of Object.keys(o)) expect(k).not.toMatch(/^(ip|address|remote|ua|user_agent|x-forwarded-for)$/i);
    }
  });

  it('8.a the database has no address, user agent or sub minute time column after a full session', () => {
    const db = new DatabaseSync(join(dbCopy, 'sealed.db'), { readOnly: true });
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name);
    const forbidden = /addr|(^|_)ip($|_)|agent|(^|_)ua($|_)|remote|client|forward|host|received|timestamp|updated|inserted|ts$/i;
    for (const t of tables) {
      const cols = db.prepare(`PRAGMA table_info("${t}")`).all() as { name: string; type: string }[];
      for (const c of cols) {
        expect(c.name, `${t}.${c.name}`).not.toMatch(forbidden);
        expect(c.type.toUpperCase(), `${t}.${c.name}`).not.toMatch(/DATE|TIME/);
      }
      for (const row of db.prepare(`SELECT * FROM "${t}"`).all() as Record<string, unknown>[]) {
        for (const [col, v] of Object.entries(row)) {
          const where = `${t}.${col}`;
          if (typeof v === 'string') {
            expect(v, where).not.toContain(FORWARDED);
            expect(v, where).not.toContain('SecProbe');
            // no second-precision ISO stamp anywhere, including inside json
            expect(v, where).not.toMatch(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/);
            expect(v, where).not.toMatch(/\d{4}-\d\d-\d\d \d\d:\d\d:\d\d/);
          }
          if (typeof v === 'number' || typeof v === 'bigint') {
            // sizes and counts are small; an epoch in seconds or milliseconds is not
            expect(Number(v), where).toBeLessThan(1_000_000_000);
          }
        }
      }
    }
    // The minute-rounded times that do exist have no seconds.
    const created = (db.prepare('SELECT created FROM polls').all() as { created: string }[]).map((r) => r.created);
    expect(created.length).toBeGreaterThan(0);
    for (const c of created) expect(c).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\dZ$/);
    db.close();
    expect(existsSync(join(server.dataDir, 'sealed.db'))).toBe(true);
  });

  it('8.a results expose no tally and no per option data while sealed', async () => {
    const results = sealedViews!.results;
    expect(results.status).toBe(200);
    expect(Object.keys(results.json).sort()).toEqual(['ballot_count', 'roll_size', 'status']);
    expect(results.json.ballot_count).toBe(2);
    for (const o of OPTIONS) expect(results.text).not.toContain(o);
    expect(results.text).not.toMatch(/tally|counts|winner|rounds|checkpoint/);
    // The poll view carries the definition and counts only, no key and no tally.
    expect(sealedViews!.poll.json.poll.seal_sk).toBeUndefined();
    // Closing in organiser mode without the key leaves it sealed.
    const closed = await http(server.origin, 'POST', `/api/polls/${poll.pollId}/close`, undefined, { authorization: `Bearer ${poll.adminToken}` });
    expect(closed.status).toBe(200);
    const after = await http(server.origin, 'GET', `/api/polls/${poll.pollId}/results`);
    expect(after.json.status).toBe('closed');
    expect(after.json.tally).toBeUndefined();
    expect(Object.keys(after.json).sort()).toEqual(['ballot_count', 'roll_size', 'status']);
    // Only once the organiser sends the key does a tally appear.
    expect((await closeAndUnseal(poll)).status).toBe(200);
    const open = await http(server.origin, 'GET', `/api/polls/${poll.pollId}/results`);
    expect(open.json.tally.questions[0].counts).toEqual([1, 0, 1]);
  });

  it('8.a ciphertext length is identical for every choice of a single question poll', () => {
    const lengths = new Set<number>();
    const sealPk = fromB64u(poll.sealPk);
    for (let option = 0; option < 20; option++) {
      for (let rep = 0; rep < 2; rep++) lengths.add(toB64u(seal(encodeAnswers([option]), sealPk)).length);
    }
    expect(lengths.size).toBe(1);
    // The same holds for the ballots the server stored for two different choices.
    const stored = captured.filter((r) => r.text.includes('"type":"ballot"')).flatMap((r) => (r.json?.entries ?? []) as { type: string; body: { ct: string } }[]).filter((e) => e.type === 'ballot');
    const distinct = [...new Set(stored.map((e) => e.body.ct))];
    expect(distinct.length).toBe(2);
    expect(new Set(distinct.map((ct) => ct.length)).size).toBe(1);
  });
});
