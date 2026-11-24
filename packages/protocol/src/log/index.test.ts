import { describe, expect, it } from 'vitest';
import { MODULE } from './index.js';

describe('log stub', () => {
  it('exports its module name', () => {
    expect(MODULE).toBe('log');
  });
});
