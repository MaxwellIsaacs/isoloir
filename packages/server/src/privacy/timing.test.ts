// What the server keeps and publishes about time (task 9.a): the log line is rounded to the minute,
// the poll view's counts move once a second, the event stream fires on whole seconds.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { log, minute } from '../logger.js';
import { COUNTS_BIN_MS, quantisedCounts } from '../services/polls/index.js';
import { COALESCE_MS } from '../routes/events.js';

afterEach(() => vi.restoreAllMocks());

describe('9.a time in the log', () => {
  it('log lines carry the minute, never the second', () => {
    expect(minute(new Date('2026-03-04T05:06:07.890Z'))).toBe('2026-03-04T05:06Z');
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    log.info('x', { n: 1 });
    const line = JSON.parse(String(spy.mock.calls[0]?.[0])) as { t: string };
    expect(line.t).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\dZ$/);
    expect(JSON.stringify(line)).not.toMatch(/\d\d:\d\d:\d\d/);
  });
});

describe('9.a counts in the poll view', () => {
  const view = (n: number) => ({ pollId: 'quantisedcounts01', rollSize: n, ballotCount: n });

  it('are a snapshot per whole second', () => {
    const t0 = 1_700_000_000_000; // a second boundary
    expect(quantisedCounts(view(1), t0)).toEqual({ roll_size: 1, ballot_count: 1 });
    // A write 10 ms later is not visible until the next second.
    expect(quantisedCounts(view(2), t0 + 10)).toEqual({ roll_size: 1, ballot_count: 1 });
    expect(quantisedCounts(view(2), t0 + 999)).toEqual({ roll_size: 1, ballot_count: 1 });
    expect(quantisedCounts(view(2), t0 + COUNTS_BIN_MS)).toEqual({ roll_size: 2, ballot_count: 2 });
    // Polls are independent of one another.
    expect(quantisedCounts({ pollId: 'quantisedcounts02', rollSize: 7, ballotCount: 3 }, t0 + 1001)).toEqual({ roll_size: 7, ballot_count: 3 });
  });

  it('the bin is one second, like the event stream', () => {
    expect(COUNTS_BIN_MS).toBe(1000);
    expect(COALESCE_MS).toBe(1000);
  });
});
