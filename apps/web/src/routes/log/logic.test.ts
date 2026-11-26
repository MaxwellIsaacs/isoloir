import { describe, expect, it } from 'vitest';
import { extractPollId, fingerprintOfInput } from './logic';

describe('log page input', () => {
  it('finds a poll id in a bare id and in links', () => {
    const id = '0123456789abcdef';
    expect(extractPollId(id)).toBe(id);
    expect(extractPollId(`https://sealed.example/p/${id}`)).toBe(id);
    expect(extractPollId(`  https://sealed.example/p/${id}/results#k=abc `)).toBe(id);
    expect(extractPollId('hello')).toBeNull();
  });
  it('fingerprints with sha256 of the id', () => {
    expect(fingerprintOfInput('0123456789abcdef')).toMatch(/^[0-9a-f]{64}$/);
    expect(fingerprintOfInput('nope')).toBeNull();
  });
});
