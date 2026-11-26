import { BN254_R, SealedError, fromB64u, parseMinuteStamp, type CreatePollRequest } from '@sealed/protocol/core';
import { inviteHash, sealPkOf } from '@sealed/protocol/crypto';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

function bad(message: string): SealedError {
  return new SealedError('bad_request', message);
}

function keyBytes(s: string): Uint8Array | null {
  try {
    return fromB64u(s);
  } catch {
    return null;
  }
}

/** Checks everything the schema cannot: key sizes, key pairing, invite hashes and the deadline window. */
export function checkCreate(req: CreatePollRequest, now: Date): void {
  const pk = keyBytes(req.seal_pk);
  if (!pk || pk.length !== 32) throw bad('Invalid value at seal_pk.');
  if (req.seal_sk !== undefined) {
    const sk = keyBytes(req.seal_sk);
    if (!sk || sk.length !== 32) throw bad('Invalid value at seal_sk.');
    const derived = sealPkOf(sk);
    if (derived.length !== pk.length || derived.some((b, i) => b !== pk[i])) throw bad('The seal key does not match the public seal key.');
  }
  if (req.def.eligibility === 'invite') {
    const invites = req.invites;
    if (!invites || invites.length !== req.def.max_voters) throw bad('Invalid value at invites.');
    if (new Set(invites).size !== invites.length) throw bad('Invalid value at invites.');
  } else if (req.invites !== undefined) {
    throw bad('Invalid value at invites.');
  }
  if (req.def.closes !== undefined) {
    const at = parseMinuteStamp(req.def.closes);
    if (!at) throw bad('Invalid value at def.closes.');
    const ahead = at.getTime() - now.getTime();
    if (ahead < MINUTE || ahead > 366 * DAY) throw bad('Invalid value at def.closes.');
  }
}

/** A commitment is a field element: below the modulus and not zero. */
export function checkCommitment(commitment: string): void {
  let n: bigint;
  try {
    n = BigInt('0x' + commitment.replace(/^0x/, ''));
  } catch {
    throw bad('Invalid value at commitment.');
  }
  if (n === 0n || n >= BN254_R) throw bad('Invalid value at commitment.');
}

/** sha256 of the token bytes, or null when the token cannot be one. */
export function hashInviteToken(token: string | undefined): string | null {
  if (token === undefined) return null;
  try {
    const raw = fromB64u(token);
    return raw.length === 0 ? null : inviteHash(raw);
  } catch {
    return null;
  }
}

