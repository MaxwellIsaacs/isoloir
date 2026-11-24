import { describe, expect, it } from 'vitest';
import { MODULE } from './index.js';

describe('bundle stub', () => {
  it('exports its module name', () => {
    expect(MODULE).toBe('bundle');
  });
});
