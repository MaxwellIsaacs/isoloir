import { describe, expect, it } from 'vitest';
import { RECEIPT_FAILURES, STEP_LABELS, STEP_ORDER, copy } from './copy';
import { estimateRemainingMs, estimateTotalMs, formatDuration } from './estimate';

describe('verify copy', () => {
  it('step ids all have plain word labels', () => {
    const ids = [...STEP_ORDER];
    expect(new Set(ids).size).toBe(12);
    expect(Object.keys(STEP_LABELS).sort()).toEqual([...ids].sort());
    for (const id of ids) {
      const label = STEP_LABELS[id];
      expect(label.length).toBeGreaterThan(8);
      expect(label).not.toMatch(/_|nullifier|checkpoint|\bproofs\b$/i);
      expect(label).not.toBe(id);
      expect(label).not.toMatch(/[.]$/);
    }
    expect(STEP_LABELS.proofs).toBe('Every ballot came from someone on the roll');
    expect(copy.failTitle(STEP_LABELS.proofs)).toBe('Recount failed at: Every ballot came from someone on the roll.');
  });

  it('every receipt failure has its own sentence', () => {
    const texts = Object.values(RECEIPT_FAILURES);
    expect(new Set(texts).size).toBe(texts.length);
  });
});

describe('time estimate', () => {
  it('time estimate is monotone and never negative', () => {
    expect(estimateRemainingMs(0, 31, 0)).toBeNull();
    expect(estimateRemainingMs(2, 31, 2000)).toBeNull();
    let last = Infinity;
    for (let done = 3; done <= 31; done++) {
      const left = estimateRemainingMs(done, 31, done * 900)!;
      expect(left).toBeGreaterThanOrEqual(0);
      expect(left).toBeLessThanOrEqual(last);
      last = left;
    }
    expect(last).toBe(0);
    expect(estimateRemainingMs(5, 31, -10)).toBe(0);
    expect(estimateRemainingMs(40, 31, 1000)).not.toBeLessThan(0);
    let before = -1;
    for (const n of [0, 1, 10, 500, 5000]) {
      const t = estimateTotalMs(n);
      expect(t).toBeGreaterThanOrEqual(before);
      before = t;
    }
    expect(estimateTotalMs(-5)).toBeGreaterThanOrEqual(0);
  });

  it('durations read in plain words and are never zero', () => {
    expect(formatDuration(0)).toBe('1 second');
    expect(formatDuration(40_000)).toBe('40 seconds');
    expect(formatDuration(61_000)).toBe('2 minutes');
    expect(formatDuration(3_900_000)).toBe('1 hour 5 minutes');
  });
});
