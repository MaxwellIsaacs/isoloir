/** A BN254 scalar field element: `0x` followed by 64 lowercase hex digits. */
export type FieldHex = string;

export const FIELD_MODULUS = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;

const FIELD_RE = /^0x[0-9a-f]{64}$/;

/** True only for a canonical field element string strictly below the modulus. */
export function isFieldHex(x: unknown): x is FieldHex {
  return typeof x === 'string' && FIELD_RE.test(x) && BigInt(x) < FIELD_MODULUS;
}

export function assertFieldHex(x: unknown, what: string): asserts x is FieldHex {
  if (!isFieldHex(x)) throw new TypeError(`${what} is not a field element below the modulus`);
}

export function hexToBytes32(x: FieldHex): Uint8Array {
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = parseInt(x.slice(2 + i * 2, 4 + i * 2), 16);
  return out;
}

export function bytesToHex(b: Uint8Array): string {
  let s = '';
  for (const v of b) s += v.toString(16).padStart(2, '0');
  return s;
}

export function bytes32ToHex(b: Uint8Array): FieldHex {
  return `0x${bytesToHex(b)}`;
}

export async function sha256Hex(data: Uint8Array): Promise<string> {
  const d = await globalThis.crypto.subtle.digest('SHA-256', data as Uint8Array<ArrayBuffer>);
  return bytesToHex(new Uint8Array(d));
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export function b64uEncode(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 3) {
    const n = ((b[i] ?? 0) << 16) | ((b[i + 1] ?? 0) << 8) | (b[i + 2] ?? 0);
    s += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]!;
    if (i + 1 < b.length) s += B64[(n >> 6) & 63]!;
    if (i + 2 < b.length) s += B64[n & 63]!;
  }
  return s;
}

export function b64uDecode(s: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(s) || s.length % 4 === 1) throw new TypeError('bad base64url');
  const out: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const ch of s) {
    acc = (acc << 6) | B64.indexOf(ch);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 255);
    }
  }
  return Uint8Array.from(out);
}
