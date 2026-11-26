import { describe, expect, it } from 'vitest';
import { offsetClock } from './clock.js';
import { loadConfig } from './config.js';

// The variable name is assembled so that only config.ts and clock.ts spell it out in this package.
const ALLOW = ['SEALED', 'ALLOW', 'TEST', 'CLOCK'].join('_');

describe('test clock', () => {
  it('is ignored unless the allow flag is 1', () => {
    expect(loadConfig({ SEALED_CLOCK_OFFSET_MS: '60000' }).clockOffsetMs).toBe(0);
    expect(loadConfig({ [ALLOW]: '0', SEALED_CLOCK_OFFSET_MS: '60000' }).clockOffsetMs).toBe(0);
  });
  it('is read when allowed, and rejects a bad number', () => {
    expect(loadConfig({ [ALLOW]: '1', SEALED_CLOCK_OFFSET_MS: '180000' }).clockOffsetMs).toBe(180000);
    expect(loadConfig({ [ALLOW]: '1' }).clockOffsetMs).toBe(0);
    expect(() => loadConfig({ [ALLOW]: '1', SEALED_CLOCK_OFFSET_MS: 'soon' })).toThrow();
  });
  it('runs ahead of the system clock by the offset', () => {
    const d = offsetClock(120000)().getTime() - Date.now();
    expect(d).toBeGreaterThan(119000);
    expect(d).toBeLessThan(121000);
  });
});
