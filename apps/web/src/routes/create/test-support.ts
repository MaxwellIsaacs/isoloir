// Test helpers shared by the unit tests in this directory.
export { CreatePollRequest, fromB64u } from '../../../../../packages/protocol/src/core/index.js';

/** Deterministic bytes, so a test can assert on exact tokens. */
export function seededBytes(length: number, seed: number): Uint8Array {
  const out = new Uint8Array(length);
  let x = seed * 2654435761 + 1;
  for (let i = 0; i < length; i++) {
    x = (Math.imul(x, 1103515245) + 12345) >>> 0;
    out[i] = (x >>> 16) & 255;
  }
  return out;
}
