import { describe, expect, it } from 'vitest';
import { canonical, canonicalBytes, fromB64u, fromHex, toB64u, toHex } from './index.js';

describe('canonical', () => {
  it('canonical sorts keys, rejects floats and undefined, and is stable across key order', () => {
    expect(canonical({ b: 1, a: [2, { d: null, c: true }], 'é': 'x' })).toBe('{"a":[2,{"c":true,"d":null}],"b":1,"é":"x"}');
    expect(canonical({ a: 1, b: 2, c: { x: 1, y: 2 } })).toBe(canonical({ c: { y: 2, x: 1 }, b: 2, a: 1 }));
    expect(canonical([3, 1, 2])).toBe('[3,1,2]');
    expect(() => canonical({ a: 1.5 })).toThrow();
    expect(() => canonical(NaN)).toThrow();
    expect(() => canonical(Infinity)).toThrow();
    expect(() => canonical({ a: undefined })).toThrow();
    expect(() => canonical(undefined)).toThrow();
    expect(() => canonical(new Date())).toThrow();
    expect(() => canonical(new Map())).toThrow();
    expect(() => canonical(1n)).toThrow();
    expect(() => canonical('\ud800')).toThrow();
    expect(() => canonical({ '\udc00': 1 })).toThrow();
    expect(canonical('😀')).toBe('"\u{1f600}"');
    expect(canonicalBytes({ a: 'é' })).toEqual(new TextEncoder().encode('{"a":"é"}'));
    expect(canonical(Object.create(null))).toBe('{}');
  });

  it('round-trips hex and base64url', () => {
    for (let n = 0; n < 40; n++) {
      const b = new Uint8Array(n).map((_, i) => (i * 37 + n) & 255);
      expect(fromB64u(toB64u(b))).toEqual(b);
      expect(fromHex(toHex(b))).toEqual(b);
    }
    expect(toB64u(new Uint8Array([251, 255, 254]))).toBe('-__-');
    expect(() => fromB64u('a+b')).toThrow();
    expect(() => fromHex('abc')).toThrow();
  });
});
