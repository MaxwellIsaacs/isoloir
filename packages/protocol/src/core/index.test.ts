import { describe, expect, it } from 'vitest';
import { MODULE } from './index.js';

describe('core stub', () => {
  it('exports its module name', () => {
    expect(MODULE).toBe('core');
  });
});
