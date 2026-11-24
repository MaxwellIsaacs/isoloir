import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { H, toField, toHex, utf8 } from './internal.js';
import {
  SpoiledBallot,
  decodeAnswers,
  deriveAdmin,
  encodeAnswers,
  newAdminSecret,
  newBallotKey,
  newInviteToken,
  newServerKey,
  newVoterSecret,
  open,
  seal,
  sealPkOf,
  signBallot,
  signCheckpointDigest,
  signalOf,
  verifyBallotSig,
  verifyCheckpointDigest,
} from './index.js';

const MODULUS = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;

describe('crypto', () => {
  it('H and toField match the fixed vectors', () => {
    const data = utf8('0123456789abcdef');
    const expected = createHash('sha256')
      .update(Buffer.concat([Buffer.from('sealed/v1/scope', 'utf8'), Buffer.from([0]), Buffer.from(data)]))
      .digest();
    const digest = H('sealed/v1/scope', data);
    expect(toHex(digest)).toBe(expected.toString('hex'));
    const field = toField(digest);
    expect(field).toBe(`0x00${expected.toString('hex').slice(2)}`);
    expect(toField(new Uint8Array(32).fill(255))).toBe(`0x00${'ff'.repeat(31)}`);
  });

  it('deriveAdmin is deterministic, differs per poll id, and token, seal key and hash are unrelated', () => {
    const secret = newAdminSecret();
    const a = deriveAdmin(secret, 'abcdefghjkmnpqrs');
    const b = deriveAdmin(secret, 'abcdefghjkmnpqrs');
    const c = deriveAdmin(secret, 'zzzzzzzzzzzzzzzz');
    expect(toHex(a.adminToken)).toBe(toHex(b.adminToken));
    expect(toHex(a.sealSk)).toBe(toHex(b.sealSk));
    expect(a.adminHash).toBe(b.adminHash);
    expect(toHex(a.adminToken)).not.toBe(toHex(c.adminToken));
    expect(toHex(a.sealSk)).not.toBe(toHex(c.sealSk));
    expect(toHex(a.adminToken)).not.toBe(toHex(a.sealSk));
    expect(a.adminHash).toBe(createHash('sha256').update(a.adminToken).digest('hex'));
    expect(a.adminHash).not.toBe(toHex(a.sealSk));
    expect(toHex(sealPkOf(a.sealSk))).toBe(toHex(a.sealPk));
    expect(newInviteToken().token).toHaveLength(16);
    expect(newVoterSecret()).toMatch(/^0x00[0-9a-f]{62}$/);
  });

  it('seal then open round-trips and ciphertext length is identical for every single choice', () => {
    const { sealSk, sealPk } = deriveAdmin(newAdminSecret(), 'poll');
    const lengths = new Set<number>();
    for (let i = 0; i < 20; i++) {
      const plain = encodeAnswers([i]);
      expect(plain.length % 512).toBe(0);
      const ct = seal(plain, sealPk);
      lengths.add(ct.length);
      expect(decodeAnswers(open(ct, sealSk))).toEqual([i]);
    }
    expect(lengths.size).toBe(1);
    expect(decodeAnswers(open(seal(encodeAnswers([2, [3, 1], [0]]), sealPk), sealSk))).toEqual([2, [3, 1], [0]]);
    expect(encodeAnswers(Array.from({ length: 300 }, (_, i) => i)).length % 512).toBe(0);
  });

  it('open rejects a flipped byte, a truncated ciphertext and a wrong key with SpoiledBallot', () => {
    const { sealSk, sealPk } = deriveAdmin(newAdminSecret(), 'poll');
    const ct = seal(encodeAnswers([1]), sealPk);
    for (const pos of [0, 40, ct.length - 1]) {
      const bad = ct.slice();
      bad[pos] = bad[pos]! ^ 1;
      expect(() => open(bad, sealSk)).toThrow(SpoiledBallot);
    }
    expect(() => open(ct.slice(0, ct.length - 1), sealSk)).toThrow(SpoiledBallot);
    expect(() => open(ct.slice(0, 10), sealSk)).toThrow(SpoiledBallot);
    expect(() => open(ct, newAdminSecret())).toThrow(SpoiledBallot);
    const zeroPoint = ct.slice();
    zeroPoint.fill(0, 0, 32);
    expect(() => open(zeroPoint, sealSk)).toThrow(SpoiledBallot);
  });

  it('two seals of the same plaintext differ', () => {
    const { sealPk } = deriveAdmin(newAdminSecret(), 'poll');
    const plain = encodeAnswers([1]);
    expect(toHex(seal(plain, sealPk))).not.toBe(toHex(seal(plain, sealPk)));
  });

  it('ballot signature verifies, and fails for another poll id, another ciphertext, another key', () => {
    const { sealPk } = deriveAdmin(newAdminSecret(), 'poll');
    const k = newBallotKey();
    const ct = seal(encodeAnswers([1]), sealPk);
    const sig = signBallot(k.bkSk, 'poll', ct);
    expect(verifyBallotSig(k.bkPk, 'poll', ct, sig)).toBe(true);
    expect(verifyBallotSig(k.bkPk, 'other', ct, sig)).toBe(false);
    expect(verifyBallotSig(k.bkPk, 'poll', seal(encodeAnswers([1]), sealPk), sig)).toBe(false);
    expect(verifyBallotSig(newBallotKey().bkPk, 'poll', ct, sig)).toBe(false);
    const s = newServerKey();
    const digest = new Uint8Array(32).fill(7);
    const cs = signCheckpointDigest(s.sk, digest);
    expect(verifyCheckpointDigest(s.pk, digest, cs)).toBe(true);
    expect(verifyCheckpointDigest(s.pk, new Uint8Array(32), cs)).toBe(false);
    expect(verifyCheckpointDigest(new Uint8Array(3), digest, cs)).toBe(false);
  });

  it('verifyBallotSig returns false for malformed keys and signatures without throwing', () => {
    const k = newBallotKey();
    const ct = new Uint8Array(100);
    const sig = signBallot(k.bkSk, 'poll', ct);
    expect(verifyBallotSig(new Uint8Array(0), 'poll', ct, sig)).toBe(false);
    expect(verifyBallotSig(new Uint8Array(32).fill(255), 'poll', ct, sig)).toBe(false);
    expect(verifyBallotSig(k.bkPk, 'poll', ct, new Uint8Array(0))).toBe(false);
    expect(verifyBallotSig(k.bkPk, 'poll', ct, sig.slice(0, 63))).toBe(false);
    expect(verifyBallotSig(k.bkPk, 'poll', ct, new Uint8Array(64).fill(255))).toBe(false);
    expect(verifyBallotSig(null as unknown as Uint8Array, 'poll', ct, sig)).toBe(false);
  });

  it('decodeAnswers rejects non-canonical json, floats, duplicates in arrays and wrong version', () => {
    const pad = (s: string) => {
      const b = utf8(s);
      const out = new Uint8Array(512).fill(0x20);
      out.set(b);
      return out;
    };
    expect(decodeAnswers(pad('{"v":1,"answers":[0,[1,2]]}'))).toEqual([0, [1, 2]]);
    for (const bad of [
      '{"answers":[0],"v":1}',
      '{"v":1, "answers":[0]}',
      '{"v":1,"answers":[1.5]}',
      '{"v":1,"answers":[1.0]}',
      '{"v":1,"answers":[[1,1]]}',
      '{"v":2,"answers":[0]}',
      '{"v":1,"answers":[-1]}',
      '{"v":1,"answers":["a"]}',
      '{"v":1,"answers":[0]}x',
      ' {"v":1,"answers":[0]}',
      'not json',
      '',
    ]) {
      expect(() => decodeAnswers(pad(bad)), bad).toThrow(SpoiledBallot);
    }
    expect(() => decodeAnswers(new Uint8Array([0xff, 0xfe]))).toThrow(SpoiledBallot);
    expect(() => encodeAnswers([1.5])).toThrow();
    expect(() => encodeAnswers([[1, 1]])).toThrow();
    expect(() => encodeAnswers([-1])).toThrow();
  });

  it('signalOf is below the BN254 modulus for 1000 random keys', () => {
    for (let i = 0; i < 1000; i++) {
      const s = signalOf(newBallotKey().bkPk);
      expect(s).toMatch(/^0x[0-9a-f]{64}$/);
      expect(BigInt(s) < MODULUS).toBe(true);
    }
  });

  it('no node or webcrypto imports in the crypto module', () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    const files = readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const text = readFileSync(join(dir, f), 'utf8');
      expect(text, f).not.toMatch(/node:|crypto\.subtle|Math\.random/);
    }
  });
});
