import { describe, expect, it } from 'vitest';
import { isPollId, keyIdOf, minuteStamp, hourStamp, newPollId, parseMinuteStamp, pollIdDigest, scopeOf } from './index.js';

describe('ids', () => {
  it('scopeOf is deterministic and differs per poll id', () => {
    const a = scopeOf('0123456789abcdef');
    expect(a).toBe(scopeOf('0123456789abcdef'));
    expect(a).toMatch(/^0x00[0-9a-f]{62}$/);
    expect(a).not.toBe(scopeOf('0123456789abcdeg'));
    expect(scopeOf('abcdefghjkmnpqrs')).not.toBe(a);
    expect(pollIdDigest('0123456789abcdef')).toMatch(/^[0-9a-f]{64}$/);
    expect(keyIdOf(new Uint8Array(32))).toMatch(/^[0-9a-f]{16}$/);
  });

  it('newPollId yields 16 lowercase crockford characters and no collisions in 100000 draws', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 100000; i++) {
      const id = newPollId();
      expect(id).toMatch(/^[0-9abcdefghjkmnpqrstvwxyz]{16}$/);
      seen.add(id);
    }
    expect(seen.size).toBe(100000);
    expect(isPollId('0123456789abcdef')).toBe(true);
    expect(isPollId('0123456789abcdei')).toBe(false);
    expect(isPollId('0123456789ABCDEF')).toBe(false);
    expect(isPollId('short')).toBe(false);
  });

  it('formats and parses minute and hour stamps', () => {
    const d = new Date(Date.UTC(2026, 0, 5, 7, 9, 33));
    expect(minuteStamp(d)).toBe('2026-01-05T07:09Z');
    expect(hourStamp(d)).toBe('2026-01-05T07Z');
    expect(parseMinuteStamp('2026-01-05T07:09Z')?.getTime()).toBe(Date.UTC(2026, 0, 5, 7, 9));
    expect(parseMinuteStamp('2026-02-30T07:09Z')).toBeNull();
    expect(parseMinuteStamp('2026-01-05T24:00Z')).toBeNull();
    expect(parseMinuteStamp('2026-01-05T07:09:00Z')).toBeNull();
  });
});
