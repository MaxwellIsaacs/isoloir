import { describe, expect, it } from 'vitest';
import { Bundle, CreatePollRequest, LogEntry, PollDef, ResultsResponse, api, page } from './index.js';

const q = (over: Record<string, unknown> = {}) => ({ kind: 'single', prompt: 'P', options: ['a', 'b'], ...over });
const def = (over: Record<string, unknown> = {}) => ({
  questions: [q()], eligibility: 'link', max_voters: 500, results: 'sealed', unseal: 'organiser', revote: false, ...over,
});
const ok = (v: unknown) => PollDef.safeParse(v).success;
const opts = (n: number, len = 1) => Array.from({ length: n }, (_, i) => String(i % 10).repeat(len).padEnd(len, 'x'));

describe('schema', () => {
  it('PollDef schema enforces every limit of spec 6.5', () => {
    const cases: Array<[string, unknown, boolean]> = [
      ['questions 0', def({ questions: [] }), false],
      ['questions 1', def({ questions: [q()] }), true],
      ['questions 10', def({ questions: Array.from({ length: 10 }, () => q()) }), true],
      ['questions 11', def({ questions: Array.from({ length: 11 }, () => q()) }), false],
      ['prompt 0', def({ questions: [q({ prompt: '' })] }), false],
      ['prompt 1', def({ questions: [q({ prompt: 'x' })] }), true],
      ['prompt 280', def({ questions: [q({ prompt: 'x'.repeat(280) })] }), true],
      ['prompt 281', def({ questions: [q({ prompt: 'x'.repeat(281) })] }), false],
      ['options 1', def({ questions: [q({ options: ['a'] })] }), false],
      ['options 2', def({ questions: [q({ options: opts(2) })] }), true],
      ['options 20', def({ questions: [q({ options: opts(20) })] }), true],
      ['options 21', def({ questions: [q({ options: opts(21) })] }), false],
      ['option len 0', def({ questions: [q({ options: ['', 'b'] })] }), false],
      ['option len 1', def({ questions: [q({ options: ['a', 'b'] })] }), true],
      ['option len 120', def({ questions: [q({ options: ['a'.repeat(120), 'b'] })] }), true],
      ['option len 121', def({ questions: [q({ options: ['a'.repeat(121), 'b'] })] }), false],
      ['max_voters 1', def({ max_voters: 1 }), false],
      ['max_voters 2', def({ max_voters: 2 }), true],
      ['max_voters 65536', def({ max_voters: 65536 }), true],
      ['max_voters 65537', def({ max_voters: 65537 }), false],
      ['max_voters float', def({ max_voters: 2.5 }), false],
      ['invite max_voters 2000', def({ eligibility: 'invite', max_voters: 2000 }), true],
      ['invite max_voters 2001', def({ eligibility: 'invite', max_voters: 2001 }), false],
      ['max_picks on single', def({ questions: [q({ max_picks: 1 })] }), false],
      ['max_picks 0 on multi', def({ questions: [q({ kind: 'multi', max_picks: 0 })] }), false],
      ['max_picks 1 on multi', def({ questions: [q({ kind: 'multi', max_picks: 1 })] }), true],
      ['max_picks = options', def({ questions: [q({ kind: 'multi', max_picks: 2 })] }), true],
      ['max_picks > options', def({ questions: [q({ kind: 'multi', max_picks: 3 })] }), false],
      ['closes good', def({ closes: '2026-03-01T10:30Z' }), true],
      ['closes with seconds', def({ closes: '2026-03-01T10:30:00Z' }), false],
      ['unknown field', def({ extra: 1 }), false],
    ];
    for (const [name, value, expected] of cases) expect(ok(value), name).toBe(expected);
  });

  it('enforces the cross-field rules of the creation request', () => {
    const base = { poll_id: '0123456789abcdef', seal_pk: 'AAAA', admin_hash: 'a'.repeat(64) };
    const create = (v: unknown) => CreatePollRequest.safeParse(v).success;
    expect(create({ ...base, def: def() })).toBe(true);
    expect(create({ ...base, def: def(), seal_sk: 'AAAA' })).toBe(false);
    expect(create({ ...base, def: def({ results: 'live' }) })).toBe(false);
    expect(create({ ...base, def: def({ results: 'live' }), seal_sk: 'AAAA' })).toBe(true);
    expect(create({ ...base, def: def({ unseal: 'auto', closes: '2026-03-01T10:30Z' }), seal_sk: 'AAAA' })).toBe(true);
    const inv = (n: number) => Array.from({ length: n }, (_, i) => i.toString(16).padStart(64, '0'));
    expect(create({ ...base, def: def({ eligibility: 'invite', max_voters: 3 }), invites: inv(3) })).toBe(true);
    expect(create({ ...base, def: def({ eligibility: 'invite', max_voters: 4 }), invites: inv(3) })).toBe(false);
    expect(create({ ...base, def: def({ eligibility: 'invite', max_voters: 2 }) })).toBe(false);
    expect(create({ ...base, def: def({ eligibility: 'invite', max_voters: 2 }), invites: inv(1) })).toBe(false);
    expect(create({ ...base, def: def({ eligibility: 'invite', max_voters: 2000 }), invites: inv(2000) })).toBe(true);
    expect(create({ ...base, def: def({ eligibility: 'invite', max_voters: 2001 }), invites: inv(2001) })).toBe(false);
    expect(create({ ...base, def: def(), invites: inv(2) })).toBe(false);
    expect(create({ ...base, poll_id: 'nope', def: def() })).toBe(false);
  });

  it('parses entries, results and bundles built by the testing factories data shapes', () => {
    expect(ResultsResponse.safeParse({ status: 'open', ballot_count: 1, roll_size: 2 }).success).toBe(true);
    expect(ResultsResponse.safeParse({ status: 'open', ballot_count: 1, roll_size: 2, tally: { roll: 0, ballots: 0, counted: 0, spoiled: 0, questions: [] } }).success).toBe(false);
    expect(LogEntry.safeParse({ seq: 1, type: 'nope', body: {}, prev: '0'.repeat(64), hash: '0'.repeat(64) }).success).toBe(false);
    expect(Bundle.safeParse({}).success).toBe(false);
  });

  it('builds routes', () => {
    expect(api.poll('abc')).toBe('/api/polls/abc');
    expect(api.entries('abc')).toBe('/api/polls/abc/entries');
    expect(api.serverKey).toBe('/.well-known/sealed-key.json');
    expect(page.manage('abc', 'SECRET')).toBe('/p/abc/manage#k=SECRET');
    expect(page.invite('abc', 'TOK')).toBe('/p/abc#i=TOK');
    expect(page.vote('abc')).toBe('/p/abc');
  });
});
