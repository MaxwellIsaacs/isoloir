import { x25519, ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { randomBytes } from '@noble/hashes/utils.js';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { H, concat, toField, toHex, utf8 } from './internal.js';

export const MODULE = 'crypto';

export type Answer = number | number[];

export class SpoiledBallot extends Error {
  constructor(message = 'spoiled ballot') {
    super(message);
    this.name = 'SpoiledBallot';
  }
}

const BLOCK = 512;

export function newAdminSecret(): Uint8Array {
  return randomBytes(32);
}

export function deriveAdmin(
  adminSecret: Uint8Array,
  pollId: string,
): { adminToken: Uint8Array; adminHash: string; sealSk: Uint8Array; sealPk: Uint8Array } {
  const salt = utf8(pollId);
  const adminToken = hkdf(sha256, adminSecret, salt, utf8('sealed/v1/admin-token'), 32);
  const sealSk = hkdf(sha256, adminSecret, salt, utf8('sealed/v1/seal-key'), 32);
  return {
    adminToken,
    adminHash: toHex(sha256(adminToken)),
    sealSk,
    sealPk: x25519.getPublicKey(sealSk),
  };
}

export function sealPkOf(sealSk: Uint8Array): Uint8Array {
  return x25519.getPublicKey(sealSk);
}

export function newVoterSecret(): string {
  return `0x00${toHex(randomBytes(31))}`;
}

export function newBallotKey(): { bkSk: Uint8Array; bkPk: Uint8Array } {
  const bkSk = randomBytes(32);
  return { bkSk, bkPk: ed25519.getPublicKey(bkSk) };
}

export function newServerKey(): { sk: Uint8Array; pk: Uint8Array } {
  const sk = randomBytes(32);
  return { sk, pk: ed25519.getPublicKey(sk) };
}

export function signalOf(bkPk: Uint8Array): string {
  return toField(H('sealed/v1/ballot-key', bkPk));
}

export function inviteHash(token: Uint8Array): string {
  return toHex(sha256(token));
}

export function newInviteToken(): { token: Uint8Array; hash: string } {
  const token = randomBytes(16);
  return { token, hash: inviteHash(token) };
}

function validAnswer(a: unknown): a is Answer {
  const isIdx = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
  if (isIdx(a)) return true;
  return Array.isArray(a) && a.every(isIdx) && new Set(a).size === a.length;
}

function canonicalAnswers(answers: Answer[]): string {
  return `{"v":1,"answers":${JSON.stringify(answers)}}`;
}

export function encodeAnswers(answers: Answer[]): Uint8Array {
  if (!Array.isArray(answers) || !answers.every(validAnswer)) {
    throw new Error('answers must be non-negative integers or arrays of distinct non-negative integers');
  }
  const body = utf8(canonicalAnswers(answers));
  const padded = Math.max(BLOCK, Math.ceil(body.length / BLOCK) * BLOCK);
  const out = new Uint8Array(padded).fill(0x20);
  out.set(body);
  return out;
}

export function decodeAnswers(plain: Uint8Array): Answer[] {
  try {
    let end = plain.length;
    while (end > 0 && plain[end - 1] === 0x20) end--;
    const text = new TextDecoder('utf-8', { fatal: true }).decode(plain.subarray(0, end));
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== 'object' || parsed === null) throw new SpoiledBallot();
    const answers = (parsed as { answers?: unknown }).answers;
    if ((parsed as { v?: unknown }).v !== 1 || !Array.isArray(answers) || !answers.every(validAnswer)) {
      throw new SpoiledBallot();
    }
    if (canonicalAnswers(answers) !== text) throw new SpoiledBallot();
    return answers;
  } catch (e) {
    if (e instanceof SpoiledBallot) throw e;
    throw new SpoiledBallot();
  }
}

function boxKey(shared: Uint8Array, ePk: Uint8Array, sealPk: Uint8Array): Uint8Array {
  if (shared.every((b) => b === 0)) throw new SpoiledBallot('degenerate shared secret');
  return hkdf(sha256, shared, concat(ePk, sealPk), utf8('sealed/v1/box'), 32);
}

export function seal(plain: Uint8Array, sealPk: Uint8Array): Uint8Array {
  const eSk = randomBytes(32);
  const ePk = x25519.getPublicKey(eSk);
  const key = boxKey(x25519.getSharedSecret(eSk, sealPk), ePk, sealPk);
  const nonce = randomBytes(24);
  return concat(ePk, nonce, xchacha20poly1305(key, nonce).encrypt(plain));
}

export function open(ct: Uint8Array, sealSk: Uint8Array): Uint8Array {
  try {
    if (ct.length < 32 + 24 + 16) throw new SpoiledBallot();
    const ePk = ct.subarray(0, 32);
    const nonce = ct.subarray(32, 56);
    const sealPk = x25519.getPublicKey(sealSk);
    const key = boxKey(x25519.getSharedSecret(sealSk, ePk), ePk, sealPk);
    return xchacha20poly1305(key, nonce).decrypt(ct.subarray(56));
  } catch (e) {
    if (e instanceof SpoiledBallot) throw e;
    throw new SpoiledBallot();
  }
}

function ballotDigest(pollId: string, ct: Uint8Array): Uint8Array {
  return H('sealed/v1/ballot', utf8(pollId), ct);
}

export function signBallot(bkSk: Uint8Array, pollId: string, ct: Uint8Array): Uint8Array {
  return ed25519.sign(ballotDigest(pollId, ct), bkSk);
}

export function verifyBallotSig(bkPk: Uint8Array, pollId: string, ct: Uint8Array, sig: Uint8Array): boolean {
  try {
    return ed25519.verify(sig, ballotDigest(pollId, ct), bkPk);
  } catch {
    return false;
  }
}

export function signCheckpointDigest(serverSk: Uint8Array, digest: Uint8Array): Uint8Array {
  return ed25519.sign(digest, serverSk);
}

export function verifyCheckpointDigest(serverPk: Uint8Array, digest: Uint8Array, sig: Uint8Array): boolean {
  try {
    return ed25519.verify(sig, digest, serverPk);
  } catch {
    return false;
  }
}
