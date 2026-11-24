import { describe, expect, it } from 'vitest';
import { LIMITS } from './limits';

const IDS = ['coercion', 'per_browser', 'network_correlation', 'split_view', 'organiser_controls_roll', 'server_held_key', 'browser_storage', 'public_order'];
const BANNED = ['seamless', 'powerful', 'elevate', 'unleash', 'revolutionary', 'military-grade', 'unhackable', 'trustless', 'block' + 'chain'];

describe('honest limits', () => {
  it('every limit in spec section 0 has an entry', () => {
    expect(LIMITS.map((l) => l.id).sort()).toEqual([...IDS].sort());
    for (const l of LIMITS) {
      expect(l.title.length).toBeGreaterThan(10);
      expect(l.body.split(/(?<=[.!?])\s+/).length).toBeGreaterThanOrEqual(2);
    }
  });

  it('no limit text uses a banned word or a dash', () => {
    for (const l of LIMITS) {
      const text = `${l.title} ${l.body}`.toLowerCase();
      for (const w of BANNED) expect(text, `${l.id}: ${w}`).not.toContain(w);
      expect(text, l.id).not.toMatch(/[—–|]|\s-\s|--/);
    }
  });
});
