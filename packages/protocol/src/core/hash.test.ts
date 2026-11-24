import { describe, expect, it } from 'vitest';
import { BN254_R, H, isBelowModulus, isFieldHex, randomBytes, toField, sha256, toHex, utf8, equalBytes, concat } from './index.js';

describe('hash', () => {
  it('toField always yields a value below the BN254 modulus', () => {
    for (let i = 0; i < 10000; i++) {
      const f = toField(randomBytes(32));
      expect(isFieldHex(f)).toBe(true);
      expect(f.slice(0, 4)).toBe('0x00');
      expect(isBelowModulus(f)).toBe(true);
    }
    expect(toField(new Uint8Array(32).fill(255))).toBe(`0x00${'ff'.repeat(31)}`);
    expect(BigInt(`0x00${'ff'.repeat(31)}`) < BN254_R).toBe(true);
    expect(isBelowModulus(`0x${BN254_R.toString(16).padStart(64, '0')}`)).toBe(false);
  });

  it('matches known SHA-256 and the tagged hash layout', () => {
    expect(toHex(sha256(utf8('abc')))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(H('t', utf8('a'), utf8('b'))).toEqual(sha256(concat(utf8('t'), new Uint8Array([0]), utf8('ab'))));
    expect(equalBytes(new Uint8Array([1, 2]), new Uint8Array([1, 2]))).toBe(true);
    expect(equalBytes(new Uint8Array([1, 2]), new Uint8Array([1, 3]))).toBe(false);
    expect(equalBytes(new Uint8Array([1]), new Uint8Array([1, 2]))).toBe(false);
  });
});
