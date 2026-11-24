import { randomBytes, toHex, utf8 } from './bytes.js';
import { H, sha256, toField, type FieldHex } from './hash.js';

const CROCKFORD = '0123456789abcdefghjkmnpqrstvwxyz';

export function newPollId(): string {
  const b = randomBytes(10);
  let out = '';
  let acc = 0;
  let bits = 0;
  for (const x of b) {
    acc = (acc << 8) | x;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += CROCKFORD[(acc >> bits) & 31]!;
    }
    acc &= (1 << bits) - 1;
  }
  return out;
}

export function isPollId(s: unknown): s is string {
  return typeof s === 'string' && /^[0-9abcdefghjkmnpqrstvwxyz]{16}$/.test(s);
}

export function scopeOf(pollId: string): FieldHex {
  return toField(H('sealed/v1/scope', utf8(pollId)));
}

export function pollIdDigest(pollId: string): string {
  return toHex(sha256(utf8(pollId)));
}

/** key_id = first 16 hex digits of sha256(server_pk). */
export function keyIdOf(serverPk: Uint8Array): string {
  return toHex(sha256(serverPk)).slice(0, 16);
}
