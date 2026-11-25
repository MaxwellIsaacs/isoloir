import { describe, expect, it } from 'vitest';
import { LogEntry as LogEntrySchema, hourStamp, sha256, toB64u, toHex, canonical, utf8, H } from '../core/index.js';
import type { LogEntry, Checkpoint, PollDef } from '../core/index.js';
import { newServerKey } from '../crypto/index.js';
import { FAKE_KEY, FAKE_POLL_ID, FAKE_PROOF, FAKE_SIG, makePollDef } from '../testing/factories.js';
import {
  ZERO_HASH,
  SERVER_LOG_ID,
  checkConsistency,
  checkReceipt,
  checkpointDigest,
  entryHash,
  makeEntry,
  makeReceipt,
  rollOf,
  signCheckpoint,
  structureErrors,
  verifyChain,
  verifyCheckpoint,
} from './index.js';

const field = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;
const hex = (c: string) => c.repeat(64);

function pollBody(def: PollDef, invites?: string[]) {
  return {
    v: 1,
    poll_id: FAKE_POLL_ID,
    def,
    seal_pk: FAKE_KEY,
    admin_hash: hex('c'),
    ...(invites ? { invites } : {}),
    created: '2026-01-01T12:00Z',
    key_id: '0123456789abcdef',
    circuit: { noir: '1.0.0', bb: '5.3.0', bytecode_sha256: hex('d'), vk_sha256: hex('e') },
  };
}
const ballot = (n: number) => ({ root: field(1), nullifier: field(n), bk_pk: FAKE_KEY, proof: FAKE_PROOF, ct: FAKE_PROOF, sig: FAKE_SIG });
const tallyBody = { roll: 1, ballots: 1, counted: 1, spoiled: 0, questions: [] };

type Step = [LogEntry['type'], unknown];
function build(def: PollDef, steps: Step[], invites?: string[]): LogEntry[] {
  const out: LogEntry[] = [makeEntry(null, 'poll', pollBody(def, invites))];
  for (const [t, b] of steps) out.push(makeEntry(out[out.length - 1]!, t, b));
  return out;
}
/** Builds an entry list without validation of structure, only of shape (for rule tests). */
const simple = () => build(makePollDef(), [['join', { commitment: field(1) }], ['join', { commitment: field(2) }], ['ballot', ballot(1)]]);

const key = newServerKey();
const keyId = toHex(sha256(key.pk)).slice(0, 16);
const T = new Date('2026-03-04T10:47:31Z');

describe('log', () => {
  it('entry hash is sha256 of the canonical form and changes with any field', () => {
    const e = { seq: 3, type: 'join', body: { commitment: field(9) }, prev: hex('a') };
    const h = entryHash(e);
    expect(h).toBe(toHex(sha256(utf8(canonical(e)))));
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(entryHash({ ...e, seq: 4 })).not.toBe(h);
    expect(entryHash({ ...e, type: 'ballot' })).not.toBe(h);
    expect(entryHash({ ...e, body: { commitment: field(8) } })).not.toBe(h);
    expect(entryHash({ ...e, prev: hex('b') })).not.toBe(h);
    expect(ZERO_HASH).toBe('0'.repeat(64));
    expect(SERVER_LOG_ID).toBe('_server');
  });

  it('verifyChain accepts a built chain and pinpoints a changed body, a changed prev and a removed entry', () => {
    const es = simple();
    expect(es[0]!.prev).toBe(ZERO_HASH);
    expect(verifyChain(es)).toEqual({ ok: true, head: es[3]!.hash, size: 4 });
    expect(verifyChain([])).toEqual({ ok: true, head: ZERO_HASH, size: 0 });
    expect(verifyChain(es.slice(2), { from: { seq: 1, hash: es[1]!.hash } })).toEqual({ ok: true, head: es[3]!.hash, size: 4 });

    const body = structuredClone(es);
    (body[1] as { body: { commitment: string } }).body.commitment = field(77);
    expect(verifyChain(body)).toMatchObject({ ok: false, at: 1 });

    const prev = structuredClone(es);
    prev[2]!.prev = hex('f');
    expect(verifyChain(prev)).toMatchObject({ ok: false, at: 2 });

    const removed = [es[0]!, es[2]!, es[3]!];
    expect(verifyChain(removed)).toMatchObject({ ok: false, at: 1 });
    expect(verifyChain(es.slice(1))).toMatchObject({ ok: false, at: 0 });
  });

  it('makeEntry validates the body against the schema for its type', () => {
    const es = simple();
    expect(() => makeEntry(es[0]!, 'join', { commitment: 'nope' })).toThrow();
    expect(() => makeEntry(es[0]!, 'close', { closed: '2026-01-01T12:00:30Z', reason: 'organiser' })).toThrow();
    expect(() => makeEntry(null, 'join', { commitment: field(1) })).toThrow();
    expect(() => makeEntry(es[0]!, 'poll', pollBody(makePollDef()))).toThrow();
  });

  it('a checkpoint verifies under the server key and fails under another key or after any field changes', () => {
    const head = hex('a');
    const c = signCheckpoint(key.sk, keyId, FAKE_POLL_ID, 5, head, T);
    expect(verifyCheckpoint(c, key.pk)).toBe(true);
    expect(c.sig).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(toB64u(new Uint8Array(0))).toBe('');
    const other = newServerKey();
    expect(verifyCheckpoint(c, other.pk)).toBe(false);
    const mutations: Partial<Checkpoint>[] = [
      { poll_id: 'fedcba9876543210' },
      { size: 6 },
      { head: hex('b') },
      { at: '2026-03-04T11Z' },
      { key_id: '0000000000000000' },
      { sig: c.sig.slice(0, -2) + (c.sig.endsWith('AA') ? 'BB' : 'AA') },
    ];
    for (const m of mutations) expect(verifyCheckpoint({ ...c, ...m }, key.pk)).toBe(false);
    expect(verifyCheckpoint(null as never, key.pk)).toBe(false);
    expect(verifyCheckpoint({} as never, key.pk)).toBe(false);
    expect(verifyCheckpoint({ ...c, sig: '***' }, key.pk)).toBe(false);
    expect(verifyCheckpoint(c, new Uint8Array(3))).toBe(false);
    const d = checkpointDigest({ poll_id: c.poll_id, size: c.size, head: c.head, at: c.at });
    expect(toHex(d)).toBe(toHex(H('sealed/v1/checkpoint', utf8(canonical({ poll_id: c.poll_id, size: c.size, head: c.head, at: c.at })))));
  });

  it('checkpoint time is rounded down to the hour', () => {
    const c = signCheckpoint(key.sk, keyId, FAKE_POLL_ID, 1, hex('a'), new Date('2026-03-04T10:59:59.999Z'));
    expect(c.at).toBe('2026-03-04T10Z');
    expect(signCheckpoint(key.sk, keyId, FAKE_POLL_ID, 1, hex('a'), new Date('2026-03-04T11:00:00Z')).at).toBe('2026-03-04T11Z');
    expect(c.at).toBe(hourStamp(new Date('2026-03-04T10:00:00Z')));
  });

  const setup = () => {
    const es = simple();
    const cp = (n: number) => signCheckpoint(key.sk, keyId, FAKE_POLL_ID, n, es[n - 1]!.hash, T);
    return { es, cp };
  };

  it('receipt check passes for the honest log', () => {
    const { es, cp } = setup();
    const r = makeReceipt(es[2]!, cp(3));
    expect(r).toMatchObject({ poll_id: FAKE_POLL_ID, seq: 2, hash: es[2]!.hash });
    expect(checkReceipt(r, es, cp(3), key.pk)).toEqual({ ok: true });
    expect(checkReceipt(r, es, cp(4), key.pk)).toEqual({ ok: true });
    expect(checkReceipt(r, es, cp(4), newServerKey().pk)).toEqual({ ok: false, reason: 'bad_signature' });
    expect(() => makeReceipt(es[3]!, cp(3))).toThrow();
  });

  it('receipt check reports entry_changed when the entry at that seq was replaced', () => {
    const { es, cp } = setup();
    const r = makeReceipt(es[2]!, cp(3));
    const replaced = [...es];
    replaced[2] = makeEntry(es[1]!, 'join', { commitment: field(99) });
    expect(checkReceipt(r, replaced, cp(4), key.pk)).toEqual({ ok: false, reason: 'entry_changed' });
    const edited = structuredClone(es);
    (edited[2] as { body: { commitment: string } }).body.commitment = field(98);
    expect(checkReceipt(r, edited, cp(4), key.pk)).toEqual({ ok: false, reason: 'entry_changed' });
    expect(checkReceipt(r, es.slice(0, 2), cp(4), key.pk)).toEqual({ ok: false, reason: 'entry_missing' });
  });

  it('receipt check reports log_rewritten when history before the receipt differs', () => {
    const { es, cp } = setup();
    const r = makeReceipt(es[3]!, cp(4));
    const edited = structuredClone(es);
    (edited[1] as { body: { commitment: string } }).body.commitment = field(55);
    expect(checkReceipt(r, edited, cp(4), key.pk)).toEqual({ ok: false, reason: 'log_rewritten' });
    const r2 = makeReceipt(es[1]!, cp(2));
    const dropped = [es[0]!, es[1]!, es[3]!];
    expect(checkReceipt(r2, dropped, cp(3), key.pk)).toEqual({ ok: false, reason: 'log_rewritten' });
  });

  it('receipt check reports log_shrank when the latest checkpoint is smaller than the receipt', () => {
    const { es, cp } = setup();
    const r = makeReceipt(es[3]!, cp(4));
    expect(checkReceipt(r, es.slice(0, 2), cp(2), key.pk)).toEqual({ ok: false, reason: 'log_shrank' });
    expect(checkReceipt(r, es, cp(3), key.pk)).toEqual({ ok: false, reason: 'log_shrank' });
  });

  it('consistency holds for a prefix and fails for a fork', () => {
    const { es, cp } = setup();
    expect(checkConsistency(cp(2), cp(4), es)).toBe(true);
    expect(checkConsistency(cp(4), cp(4), es)).toBe(true);
    expect(checkConsistency(cp(4), cp(2), es)).toBe(false);
    const fork = [es[0]!, makeEntry(es[0]!, 'join', { commitment: field(42) }), ...es.slice(2)];
    const forkChain = [fork[0]!, fork[1]!, makeEntry(fork[1]!, 'join', { commitment: field(43) }), makeEntry(es[2]!, 'join', { commitment: field(44) })];
    expect(checkConsistency(cp(3), cp(4), forkChain)).toBe(false);
    const forkHead = signCheckpoint(key.sk, keyId, FAKE_POLL_ID, 3, forkChain[2]!.hash, T);
    expect(checkConsistency(cp(3), forkHead, forkChain)).toBe(false);
    expect(checkConsistency(cp(3), cp(4), es.slice(0, 3))).toBe(false);
  });

  it('rollOf lists join commitments in order', () => {
    expect(rollOf(simple())).toEqual([field(1), field(2)]);
  });

  describe('structureErrors', () => {
    const live = makePollDef({ results: 'live', unseal: 'auto' });
    const revotes = makePollDef({ revote: true });
    const small = makePollDef({ max_voters: 2 });
    const invDef = makePollDef({ eligibility: 'invite', max_voters: 2 });
    const inv = [hex('1'), hex('2')];
    const J = (n: number, invite?: string): Step => ['join', invite ? { commitment: field(n), invite } : { commitment: field(n) }];
    const B = (n: number): Step => ['ballot', ballot(n)];
    const R = (n: number): Step => ['revote', { nullifier: field(n), ct: FAKE_PROOF, sig: FAKE_SIG }];
    const C: Step = ['close', { closed: '2026-01-01T13:00Z', reason: 'organiser' }];
    const U: Step = ['unseal', { seal_sk: FAKE_KEY }];
    const Y: Step = ['tally', tallyBody];

    const table: [string, () => LogEntry[], string][] = [
      ['first entry is not poll', () => simple().slice(1), 'seq 0'],
      ['a second poll entry', () => {
        const e = simple();
        const raw = { seq: 4, type: 'poll', body: pollBody(makePollDef()), prev: e[3]!.hash, hash: '' };
        raw.hash = entryHash(raw);
        return [...e, LogEntrySchema.parse(raw)];
      }, 'seq 4'],
      ['join after close', () => build(makePollDef(), [C, J(1)]), 'seq 2'],
      ['ballot after close', () => build(makePollDef(), [J(1), C, B(1)]), 'seq 3'],
      ['revote when def.revote is false', () => build(makePollDef(), [J(1), B(1), R(1)]), 'seq 3'],
      ['revote for a nullifier with no ballot', () => build(revotes, [J(1), B(1), R(2)]), 'seq 3'],
      ['two closes', () => build(makePollDef(), [C, C]), 'seq 2'],
      ['two unseals', () => build(makePollDef(), [C, U, U]), 'seq 3'],
      ['two tallies', () => build(makePollDef(), [C, U, Y, Y]), 'seq 4'],
      ['tally before unseal', () => build(makePollDef(), [C, Y]), 'seq 2'],
      ['unseal before close when results are sealed', () => build(makePollDef(), [U]), 'seq 1'],
      ['unseal before close in a live poll not at seq 1', () => build(live, [J(1), U]), 'seq 2'],
      ['join count above max_voters', () => build(small, [J(1), J(2), J(3)]), 'seq 3'],
      ['invite not in poll.invites', () => build(invDef, [J(1, hex('9'))], inv), 'seq 1'],
      ['join without an invite in an invite poll', () => build(invDef, [J(1)], inv), 'seq 1'],
      ['invite used twice', () => build(invDef, [J(1, inv[0]), J(2, inv[0])], inv), 'seq 2'],
      ['duplicate commitment', () => build(makePollDef(), [J(1), J(1)]), 'seq 2'],
      ['duplicate nullifier among ballots', () => build(makePollDef(), [J(1), J(2), B(1), B(1)]), 'seq 4'],
    ];

    it('structureErrors flags each rule', () => {
      expect(structureErrors(simple())).toEqual([]);
      expect(structureErrors(build(live, [U, J(1), B(1), C, Y]))).toEqual([]);
      expect(structureErrors(build(revotes, [J(1), B(1), R(1), C, U, Y]))).toEqual([]);
      expect(structureErrors(build(invDef, [J(1, inv[0]), J(2, inv[1])], inv))).toEqual([]);
      expect(structureErrors([])).toHaveLength(1);
      for (const [name, entries, seq] of table) {
        const errs = structureErrors(entries());
        expect(errs.length, name).toBeGreaterThanOrEqual(1);
        expect(errs.some((m) => m.startsWith(seq)), `${name}: ${errs.join(' / ')}`).toBe(true);
      }
    });
  });

  it('no entry type has a timestamp finer than a minute', () => {
    const timeName = /time|stamp|^ts$|_at$|^at$|date|clock/i;
    const types = new Set<string>();
    for (const option of LogEntrySchema.options) {
      expect(Object.keys(option.shape).sort()).toEqual(['body', 'hash', 'prev', 'seq', 'type']);
      types.add(option.shape.type.value);
      const body = option.shape.body as unknown as { shape?: Record<string, unknown> };
      for (const k of Object.keys(body.shape ?? {})) expect(k).not.toMatch(timeName);
    }
    expect([...types].sort()).toEqual(['ballot', 'close', 'join', 'poll', 'revote', 'tally', 'unseal']);
    // The timestamp fields that do exist accept minutes and refuse seconds.
    const es = build(makePollDef({ closes: '2026-02-01T09:30Z' }), []);
    expect(es[0]!.body).toMatchObject({ created: '2026-01-01T12:00Z' });
    for (const bad of ['2026-01-01T12:00:30Z', '2026-01-01T12:00:00.000Z', '2026-01-01T12:00:30.5Z']) {
      expect(() => makeEntry(es[0]!, 'close', { closed: bad, reason: 'deadline' })).toThrow();
      expect(() => makeEntry(null, 'poll', { ...pollBody(makePollDef()), created: bad })).toThrow();
      expect(() => makeEntry(null, 'poll', pollBody({ ...makePollDef(), closes: bad } as PollDef))).toThrow();
    }
    expect(makeEntry(es[0]!, 'close', { closed: '2026-02-01T09:30Z', reason: 'deadline' }).seq).toBe(1);
  });
});
