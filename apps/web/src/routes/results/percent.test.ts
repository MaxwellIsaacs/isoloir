import { describe, expect, it } from 'vitest';
import { independentPercents, largestRemainder, orderOptions, orderRanked } from './percent';

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('percentages', () => {
  it('largest remainder percentages always sum to 100 when there are counted ballots', () => {
    const r = rng(7);
    for (let n = 0; n < 2000; n++) {
      const options = 1 + Math.floor(r() * 12);
      const counts = Array.from({ length: options }, () => Math.floor(r() * 40));
      const total = counts.reduce((a, b) => a + b, 0);
      const p = largestRemainder(counts);
      expect(p).toHaveLength(options);
      if (total > 0) expect(p.reduce((a, b) => a + b, 0)).toBe(100);
      else expect(p.every((x) => x === 0)).toBe(true);
      if (total > 0) counts.forEach((c, i) => expect(Math.abs(p[i]! - (c * 100) / total)).toBeLessThan(1 + 1e-9));
    }
    expect(largestRemainder([1, 1, 1])).toEqual([34, 33, 33]);
    expect(largestRemainder([3, 1, 2])).toEqual([50, 17, 33]);
    expect(largestRemainder([0, 0])).toEqual([0, 0]);
  });

  it('options are ordered by count then by original order', () => {
    expect(orderOptions([1, 3, 3, 0, 2])).toEqual([1, 2, 4, 0, 3]);
    expect(orderOptions([0, 0, 0])).toEqual([0, 1, 2]);
    expect(orderOptions([])).toEqual([]);
  });

  it('ranked options are ordered by the final round, then by when they were eliminated', () => {
    expect(orderRanked([null, 5, null, 4], [3, 2, 2, 2], [0, 0, 1, 0])).toEqual([1, 3, 2, 0]);
  });

  it('independent percentages are of the counted ballots and never above 100', () => {
    expect(independentPercents([4, 2, 0], 4)).toEqual([100, 50, 0]);
    expect(independentPercents([1], 0)).toEqual([0]);
  });
});
