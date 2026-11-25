import { describe, expect, it } from 'vitest';
import {
  OPTIONS,
  YOU,
  buildTree,
  buildWorld,
  chainEntries,
  commitment,
  equal,
  hex,
  leavesFor,
  merklePath,
  nullifier,
  openChoice,
  prove,
  recount,
  rootFromPath,
  rootOf,
  scopeOf,
  sealedLengths,
  tamperEntry,
  verifyChain,
} from './model';

const entropy = new Uint8Array(32).fill(7);
const secret = new Uint8Array(32).fill(9);

describe('how model', () => {
  it('model tree root changes when a leaf changes', () => {
    const leaves = leavesFor(entropy, commitment(secret));
    const a = rootOf(buildTree(leaves));
    const changed = leaves.slice();
    changed[3] = commitment(new Uint8Array(32).fill(1));
    expect(equal(a, rootOf(buildTree(changed)))).toBe(false);
    const levels = buildTree(leaves);
    expect(equal(rootFromPath(leaves[YOU]!, YOU, merklePath(levels, YOU)), a)).toBe(true);
    expect(prove({ secret: new Uint8Array(32).fill(2), index: YOU, path: merklePath(levels, YOU) }, a, scopeOf('x'))).toBeNull();
  });

  it('model nullifier is stable per secret and scope and differs across polls', () => {
    const one = scopeOf('poll one');
    const two = scopeOf('poll two');
    expect(hex(nullifier(secret, one))).toBe(hex(nullifier(secret, one)));
    expect(hex(nullifier(secret, one))).not.toBe(hex(nullifier(secret, two)));
    expect(hex(nullifier(secret, one))).not.toBe(hex(nullifier(new Uint8Array(32).fill(3), one)));
  });

  it('model ciphertext length is equal for every choice', () => {
    const lengths = sealedLengths(entropy);
    expect(new Set(lengths.map((l) => l.sealed)).size).toBe(1);
    expect(new Set(lengths.map((l) => l.plain)).size).toBeGreaterThan(1);
    const w = buildWorld(entropy, secret, 1);
    expect(openChoice(w.seal.secret, w.ballots[YOU]!.sealed)).toBe(1);
    const other = buildWorld(entropy, secret, 2);
    expect(other.ballots[YOU]!.sealed.ct.length).toBe(w.ballots[YOU]!.sealed.ct.length);
    expect(openChoice(new Uint8Array(32).fill(5), w.ballots[YOU]!.sealed)).toBe(-1);
  });

  it('tampering with an entry breaks every later link', () => {
    const entries = chainEntries(Array.from({ length: 6 }, (_, i) => ({ kind: 'ballot' as const, body: new Uint8Array(10).fill(i) })));
    expect(verifyChain(entries).every((l) => l.ok)).toBe(true);
    const links = verifyChain(tamperEntry(entries, 2));
    expect(links.map((l) => l.ok)).toEqual([true, true, false, false, false, false]);
  });

  it('model recount passes clean and fails after tampering', () => {
    const w = buildWorld(entropy, secret, 0);
    const clean = recount(w, w.entries, w.seal.secret);
    expect(clean.ok).toBe(true);
    expect(clean.summary).toBe('8 ballots, recount matches');
    expect(clean.tally.reduce((a, b) => a + b, 0)).toBe(8);
    expect(clean.tally).toEqual(w.published.tally);
    expect(OPTIONS.length).toBe(clean.tally.length);
    const bad = recount(w, tamperEntry(w.entries, 1), w.seal.secret);
    expect(bad.ok).toBe(false);
    expect(bad.failedAt).toBe('chain');
    expect(bad.checks.slice(1).every((c) => c.status === 'skipped')).toBe(true);
  });
});
