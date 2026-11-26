// Finding 1 of legacy/REVIEW.md: the old service accepted any proof. Every test here starts the real
// server (a child process) and tries to make it accept something it must not.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// `npm test` runs before the build, so the package entry points do not exist yet.
vi.mock('@sealed/protocol/core', () => import('../../../protocol/src/core/index.js'));
vi.mock('@sealed/protocol/crypto', () => import('../../../protocol/src/crypto/index.js'));
vi.mock('@sealed/protocol/log', () => import('../../../protocol/src/log/index.js'));
vi.mock('@sealed/protocol/testing', () => import('../../../protocol/src/testing/index.js'));
vi.mock('@sealed/zk/node', () => import('../../../zk/src/node.js'));

import { copyFileSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { fromB64u, toB64u } from '@sealed/protocol/core';
import { newBallotKey } from '@sealed/protocol/crypto';
import { MerkleTree, createZk, type Zk } from '@sealed/zk/node';
import { scanVerifyTrue } from './audit.js';
import { createPoll, expectedProofLength, forgedBallot, getRoll, postBallot, postJoin, randomCommitment, Voter, type Poll } from './client.js';
import { artifactsDir, http, noLimits, refused, repoRoot, spawnServer, spawnUntilExit, tmpDir, type Running } from './spawn.js';

const PROOF_LEN = expectedProofLength((p) => readFileSync(p, 'utf8'));
const cleanups: (() => void)[] = [];
const servers: Running[] = [];
afterAll(async () => {
  for (const s of servers) await s.kill().catch(() => undefined);
  for (const c of cleanups) c();
});

function copyArtifacts(): string {
  const dir = tmpDir('sealed-art-');
  for (const f of readdirSync(artifactsDir)) copyFileSync(join(artifactsDir, f), join(dir, f));
  return dir;
}

async function started(opts: Parameters<typeof spawnServer>[0]): Promise<Running> {
  const s = await spawnServer(opts);
  servers.push(s);
  cleanups.push(s.cleanup);
  return s;
}

async function logSize(poll: Poll): Promise<number> {
  const r = await http(poll.origin, 'GET', `/api/polls/${poll.pollId}`);
  return r.json.checkpoint.size as number;
}

/** A poll with one joined member and a garbage proof for it. Returns the refusal and what the log did. */
async function garbageProofAttempt(origin: string): Promise<{ status: number; code: string; before: number; after: number; count: number }> {
  const poll = await createPoll(origin);
  expect((await postJoin(poll, randomCommitment())).status).toBe(201);
  const roll = await getRoll(poll);
  const before = await logSize(poll);
  const res = await postBallot(poll, forgedBallot(poll, roll.root, randomBytes(PROOF_LEN)));
  const after = await logSize(poll);
  const view = await http(origin, 'GET', `/api/polls/${poll.pollId}`);
  return { status: res.status, code: res.json?.error?.code ?? '', before, after, count: view.json.poll.ballot_count };
}

describe('finding 1: the verifier fails closed', () => {
  it('8.a a server whose circuit artifact is corrupt exits non zero and never accepts a connection', async () => {
    const dir = copyArtifacts();
    cleanups.push(() => void 0);
    const file = join(dir, 'sealed_ballot.json');
    const bytes = readFileSync(file);
    bytes[Math.floor(bytes.length / 2)]! ^= 1;
    writeFileSync(file, bytes);
    const r = await spawnUntilExit({ launch: { artifactDir: dir } });
    cleanups.push(r.cleanup);
    expect(r.code).not.toBe(0);
    expect(r.code).not.toBeNull();
    expect(r.stderr).not.toContain('sealed listening');
    expect(await refused(r.port)).toBe(true);
    expect(r.stderr).toContain('"event":"fatal"');
  }, 120000);

  it('8.a a server whose self test vector is tampered exits non zero', async () => {
    const dir = copyArtifacts();
    mkdirSync(dir, { recursive: true });
    const r = await spawnUntilExit({ launch: { artifactDir: dir, tamperedVector: true } });
    cleanups.push(r.cleanup);
    expect(r.code).not.toBe(0);
    expect(r.code).not.toBeNull();
    expect(r.stderr).not.toContain('sealed listening');
    expect(await refused(r.port)).toBe(true);
    expect(r.stderr).toMatch(/self ?test|does not verify/i);
  }, 120000);

  it('8.a with PATH empty and HOME unset the server still starts with a ready verifier or refuses to start, and never starts unverified', async () => {
    // `env -i` plus only the variables the server documents (spec section 7).
    const dataDir = tmpDir();
    cleanups.push(() => void 0);
    let running: Running | undefined;
    let refusal: string | undefined;
    try {
      running = await spawnServer({ inheritEnv: false, dataDir, env: { ...noLimits } });
      servers.push(running);
    } catch (e) {
      refusal = e instanceof Error ? e.message : String(e);
    }
    if (running) {
      const health = await http(running.origin, 'GET', '/api/health');
      expect(health.status).toBe(200);
      expect(health.json.verifier).toBe('ready');
      expect(running.stderr()).not.toMatch(/not found|sha-?256 placeholder|unverified/i);
      // It is ready, so it must also refuse a bad proof.
      const r = await garbageProofAttempt(running.origin);
      expect(r.status).toBe(400);
      expect(r.code).toBe('invalid_proof');
    } else {
      // Refusing to start is the other acceptable outcome, and it must be a loud one.
      expect(refusal).toMatch(/exited with|did not listen/);
    }
  }, 180000);

  describe('a running server', () => {
    let server: Running;
    beforeAll(async () => {
      server = await started({ env: { ...noLimits } });
    }, 120000);

    it('8.a a garbage proof is refused over http and the log does not grow', async () => {
      const r = await garbageProofAttempt(server.origin);
      expect(r.status).toBe(400);
      expect(r.code).toBe('invalid_proof');
      expect(r.after).toBe(r.before);
      expect(r.count).toBe(0);
      // Zeros, ones and a very short proof are refused too.
      const poll = await createPoll(server.origin);
      await postJoin(poll, randomCommitment());
      const roll = await getRoll(poll);
      for (const proof of [new Uint8Array(PROOF_LEN), new Uint8Array(PROOF_LEN).fill(255), new Uint8Array(0), new Uint8Array(32)]) {
        const res = await postBallot(poll, forgedBallot(poll, roll.root, proof));
        expect(res.status).toBeGreaterThanOrEqual(400);
        expect(res.status).toBeLessThan(500);
      }
      expect(await logSize(poll)).toBe(2);
    }, 120000);

    describe('with a real proof', () => {
      let zk: Zk;
      beforeAll(async () => {
        zk = await createZk({ threads: 2 });
      }, 120000);
      afterAll(async () => {
        await zk?.destroy();
      });

      it('8.a 200 random and mutated ballots never produce a 201', async () => {
        const poll = await createPoll(server.origin);
        const a = await Voter.make(zk);
        const b = await Voter.make(zk);
        await a.join(poll);
        const oldRoll = await getRoll(poll);
        await b.join(poll);
        const cred = await a.credential(poll); // the one real proof of this test
        const good = a.ballot(poll, cred, [1]);
        const other = newBallotKey();
        const before = await logSize(poll);
        const statuses: number[] = [];
        const bodies: unknown[] = [];

        // random bytes of several shapes
        for (let i = 0; i < 40; i++) {
          const kind = i % 4;
          if (kind === 0) bodies.push(toB64u(randomBytes(1 + Math.floor(Math.random() * 600))));
          else if (kind === 1) bodies.push({ ...good, proof: toB64u(randomBytes(PROOF_LEN)) });
          else if (kind === 2) bodies.push(forgedBallot(poll, cred.root, randomBytes(PROOF_LEN)));
          else bodies.push(Object.fromEntries(Object.keys(good).map((k) => [k, toB64u(randomBytes(32))])));
        }
        // truncated real proofs, and padded ones
        const proof = fromB64u(good.proof);
        for (let i = 0; i < 30; i++) bodies.push({ ...good, proof: toB64u(proof.subarray(0, Math.floor((i * proof.length) / 30))) });
        for (let i = 0; i < 10; i++) bodies.push({ ...good, proof: toB64u(Uint8Array.from([...proof, ...randomBytes(1 + i)])) });
        // a real proof with one bit flipped at random places (these reach the verifier)
        for (let i = 0; i < 40; i++) {
          const copy = Uint8Array.from(proof);
          copy[Math.floor(Math.random() * copy.length)]! ^= 1 << Math.floor(Math.random() * 8);
          bodies.push({ ...good, proof: toB64u(copy) });
        }
        // each public input altered: root (an older but valid root), nullifier, and the ballot key (signal)
        for (let i = 0; i < 6; i++) bodies.push({ ...good, root: oldRoll.root });
        for (let i = 0; i < 6; i++) bodies.push({ ...good, nullifier: randomCommitment() });
        for (let i = 0; i < 6; i++) {
          const bk = newBallotKey();
          bodies.push({ ...forgedBallot(poll, cred.root, proof, good.nullifier), bk_pk: toB64u(bk.bkPk) });
        }
        bodies.push({ ...good, bk_pk: toB64u(other.bkPk) });
        // swapped fields
        const keys = Object.keys(good) as (keyof typeof good)[];
        for (const x of keys) {
          for (const y of keys) {
            if (x >= y) continue;
            bodies.push({ ...good, [x]: good[y], [y]: good[x] });
          }
        }
        // junk json
        for (const junk of [null, 1, 'x', [], {}, [good], { ...good, extra: 1 }, { ...good, root: 5 }, { ...good, proof: null }]) bodies.push(junk);
        while (bodies.length < 200) bodies.push({ ...good, root: '0x' + randomBytes(32).toString('hex') });
        bodies.length = Math.max(bodies.length, 200);

        for (let i = 0; i < bodies.length; i += 8) {
          const batch = await Promise.all(bodies.slice(i, i + 8).map((body) => postBallot(poll, body)));
          for (const r of batch) statuses.push(r.status);
        }
        expect(statuses.length).toBeGreaterThanOrEqual(200);
        expect(statuses.filter((s) => s === 201)).toEqual([]);
        expect(statuses.filter((s) => s >= 500)).toEqual([]);
        expect(await logSize(poll)).toBe(before);
        // The untouched ballot is the control: the setup was valid, only the mutations were refused.
        expect((await postBallot(poll, good)).status).toBe(201);
        expect(await logSize(poll)).toBe(before + 1);
      }, 600000);
    });
  });

  it('8.a there is no environment variable that turns verification off', async () => {
    const s = await started({
      env: { ...noLimits, NODE_ENV: 'test', SEALED_SKIP_VERIFY: '1', SEALED_INSECURE: '1', DEBUG: '1', CI: '1', SEALED_VERIFY: '0', SEALED_NO_VERIFY: '1', SEALED_STUB_VERIFIER: '1' },
    });
    const health = await http(s.origin, 'GET', '/api/health');
    expect(health.json.verifier).toBe('ready');
    const r = await garbageProofAttempt(s.origin);
    expect(r.status).toBe(400);
    expect(r.code).toBe('invalid_proof');
    expect(r.after).toBe(r.before);
    expect(r.count).toBe(0);
  }, 180000);

  it('8.a source audit: no stub verifier, no always true branch', () => {
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        if (name === 'node_modules' || name === 'dist') continue;
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) files.push(p);
      }
    };
    walk(join(repoRoot, 'packages/server/src'));
    walk(join(repoRoot, 'packages/zk/src'));
    expect(files.length).toBeGreaterThan(20);
    const hits = files.flatMap((f) => scanVerifyTrue(readFileSync(f, 'utf8')).map((h) => `${f}:${h.line} in ${h.fn}: ${h.text}`));
    expect(hits).toEqual([]);

    // The scanner itself must catch what it is meant to catch.
    expect(scanVerifyTrue('async function verifyProof(p) {\n  return true;\n}')).toHaveLength(1);
    expect(scanVerifyTrue('const verifyAll = async () => true;')).toHaveLength(1);
    expect(scanVerifyTrue('class A {\n  async verifyCredential(c) {\n    if (!c) {\n      return true;\n    }\n  }\n}')).toHaveLength(1);
    expect(scanVerifyTrue('const o = {\n  verify: async () => {\n    return true;\n  },\n};')).toHaveLength(1);
    expect(scanVerifyTrue('function verifyOk(x) {\n  return true; // verified-by-backend\n}')).toHaveLength(0);
    expect(scanVerifyTrue('function flag(x) {\n  return true;\n}')).toHaveLength(0);
  });
});

// Keeps the Merkle import honest for tooling that tree-shakes unused names.
void MerkleTree;
