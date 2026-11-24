import { sha256 as nobleSha256 } from '@noble/hashes/sha2.js';
import { concat, fromHex, toHex, utf8 } from './bytes.js';

export type FieldHex = string;

export const BN254_R = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;

export function sha256(bytes: Uint8Array): Uint8Array {
  return nobleSha256(bytes);
}

/** H(tag, ...parts) = SHA-256(utf8(tag) || 0x00 || parts). */
export function H(tag: string, ...parts: Uint8Array[]): Uint8Array {
  return nobleSha256(concat(utf8(tag), new Uint8Array([0]), ...parts));
}

export function toField(digest: Uint8Array): FieldHex {
  if (digest.length !== 32) throw new Error('toField needs a 32 byte digest');
  const b = digest.slice();
  b[0] = 0;
  return `0x${toHex(b)}`;
}

export function isFieldHex(s: unknown): s is FieldHex {
  return typeof s === 'string' && /^0x[0-9a-f]{64}$/.test(s);
}

export function fieldToBytes(f: FieldHex): Uint8Array {
  if (!isFieldHex(f)) throw new Error('invalid field element');
  return fromHex(f);
}

export function bytesToField(b: Uint8Array): FieldHex {
  if (b.length > 32) throw new Error('field element too long');
  return `0x${toHex(b).padStart(64, '0')}`;
}

export function isBelowModulus(f: FieldHex): boolean {
  return isFieldHex(f) && BigInt(f) < BN254_R;
}
