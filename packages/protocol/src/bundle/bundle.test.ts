import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { canonical, fromB64u, keyIdOf, toB64u, utf8 } from '../core/index.js';
import type { Bundle, LogEntry } from '../core/index.js';
import { deriveAdmin, encodeAnswers, newBallotKey, newServerKey, seal, signBallot } from '../crypto/index.js';
import { makeEntry, signCheckpoint } from '../log/index.js';
import { makeBallot, makePollDef } from '../testing/index.js';
import { createZk, MerkleTree, CIRCUIT } from '../../../zk/src/node.js';
import type { Zk } from '../../../zk/src/node.js';
import { buildBundle, computeTally, countBallots, rechain, verifyBundle } from './index.js';
import type { Engine, Report } from './index.js';

const fixtureDir = fileURLToPath(new URL('../../../../fixtures/bundles/', import.meta.url));
const read = (name: string): string => readFileSync(`${fixtureDir}${name}`, 'utf8');
const load = (name: string): Bundle => JSON.parse(read(name)) as Bundle;

interface Expect {
  ok: boolean;
  failed_step: string | null;
  steps: string[];
  sealed: boolean;
  entries: number;
  roll: number;
  ballots: number;
  tally?: { counted: number; spoiled: number; counts: number[][] };
}
const manifest = JSON.parse(read('manifest.json')) as { fixtures: Record<string, { sha256: string; expect: Expect }> };

let zk: Zk;
let engine: Engine;
beforeAll(async () => {
  zk = await createZk({ threads: 2 });
  engine = {
    verifyProof: (proof, pub) => zk.verify(proof, pub),
    async rootsOf(commitments) {
      return (await MerkleTree.fromLeaves(zk, commitments)).roots;
    },
    circuit: { noir: CIRCUIT.noir, bb: CIRCUIT.bb, bytecode_sha256: CIRCUIT.bytecode_sha256, vk_sha256: CIRCUIT.vk_sha256 },
  };
}, 120000);
afterAll(async () => {
  await zk?.destroy();
}, 120000);

const lastStep = (r: Report) => r.steps[r.steps.length - 1]!;
const fixtureSk = sha256(utf8('sealed-fixtures/v1/server-key'));
const fixtureKeyId = keyIdOf(ed25519.getPublicKey(fixtureSk));

/** Edits entries, rebuilds the chain and signs a fresh checkpoint with the fixture key. */
function edited(name: string, mutate: (entries: LogEntry[]) => void): Bundle {
  const b = load(name);
  const entries = structuredClone(b.entries);
  mutate(entries);
  const fixed = rechain(entries);
  const last = fixed[fixed.length - 1]!;
  const cp = signCheckpoint(fixtureSk, fixtureKeyId, b.poll_id, fixed.length, last.hash, new Date('2026-01-15T12:34:00Z'));
  return buildBundle(b.poll_id, fixed, cp, b.server_key);
}

describe('bundle verification', () => {
  it('the honest single choice bundle verifies and the recount equals the signed tally', async () => {
    const r = await verifyBundle(load('single-5.json'), engine);
    expect(r.ok).toBe(true);
    expect(r.sealed).toBe(false);
    expect(r.steps.map((s) => s.id)).toEqual([
      'format', 'chain', 'checkpoint', 'structure', 'circuit', 'roll', 'signatures', 'proofs', 'nullifiers', 'seal_key', 'decrypt', 'tally',
    ]);
    expect(r.steps.every((s) => s.ok)).toBe(true);
    expect(r.ballots).toBe(5);
    expect(r.roll).toBe(5);
    expect(r.tally?.questions[0]?.counts).toEqual([3, 1, 1]);
    const entry = load('single-5.json').entries.find((e) => e.type === 'tally')!;
    expect(canonical(r.tally)).toBe(canonical(entry.body));
  });

  it('the ranked bundle verifies and reports its rounds', async () => {
    const r = await verifyBundle(load('ranked-4.json'), engine);
    expect(r.ok).toBe(true);
    const q = r.tally!.questions[0]!;
    expect(q.kind).toBe('ranked');
    expect(q.rounds).toHaveLength(2);
    expect(q.rounds![0]).toEqual({ counts: [1, 1, 2], eliminated: 1, exhausted: 0 });
    expect(q.rounds![1]).toEqual({ counts: [1, null, 3], eliminated: null, exhausted: 0 });
    expect(q.winner).toEqual([2]);
  });

  it('the revote bundle counts the last vote only', async () => {
    const b = load('revote-3.json');
    const counted = countBallots(b.entries);
    expect(counted.cts).toHaveLength(3);
    const revote = b.entries.find((e) => e.type === 'revote')!;
    expect(counted.cts.map((c) => c.ct)).toContain((revote.body as { ct: string }).ct);
    const r = await verifyBundle(b, engine);
    expect(r.ok).toBe(true);
    expect(r.tally?.questions[0]?.counts).toEqual([1, 1, 1]);
    expect(r.tally?.counted).toBe(3);
  });

  it('a sealed bundle verifies everything except decrypt and tally and says so', async () => {
    const r = await verifyBundle(load('sealed-2.json'), engine);
    expect(r.ok).toBe(true);
    expect(r.sealed).toBe(true);
    expect(r.tally).toBeUndefined();
    const ids = r.steps.map((s) => s.id);
    expect(ids).toContain('proofs');
    expect(ids).not.toContain('decrypt');
    expect(ids).not.toContain('tally');
    expect(r.ballots).toBe(2);
  });

  it('each tampered fixture fails at its named step', async () => {
    const tampered = Object.entries(manifest.fixtures).filter(([, f]) => !f.expect.ok);
    expect(tampered.map(([n]) => n).sort()).toEqual([
      'bad-chain.json', 'bad-checkpoint.json', 'bad-proof.json', 'bad-root.json',
      'bad-sig.json', 'bad-tally.json', 'dropped-ballot.json', 'dup-nullifier.json',
    ]);
    for (const [name, f] of Object.entries(manifest.fixtures)) {
      expect(createHash('sha256').update(read(name)).digest('hex'), `${name} hash`).toBe(f.sha256);
    }
    const named: Record<string, string> = {
      'bad-chain.json': 'chain', 'bad-checkpoint.json': 'checkpoint', 'bad-proof.json': 'proofs',
      'dup-nullifier.json': 'structure', 'bad-root.json': 'roll', 'bad-tally.json': 'tally',
      'bad-sig.json': 'signatures', 'dropped-ballot.json': 'tally',
    };
    for (const [name, f] of tampered) {
      const r = await verifyBundle(load(name), engine);
      expect(r.ok, name).toBe(false);
      expect(lastStep(r).id, name).toBe(named[name]);
      expect(lastStep(r).ok, name).toBe(false);
      expect(r.steps.filter((s) => !s.ok), name).toHaveLength(1);
      expect(r.steps.map((s) => s.id), name).toEqual(f.expect.steps);
    }
  });

  it('a ballot that uses a root from the future is refused', async () => {
    const r = await verifyBundle(load('bad-root.json'), engine);
    expect(r.ok).toBe(false);
    expect(lastStep(r).id).toBe('roll');
    expect(lastStep(r).detail).toMatch(/did not exist yet/);
    // the same ballot with the root it was made against is fine for the roll step
    const honest = await verifyBundle(load('single-5.json'), engine);
    expect(honest.steps.find((s) => s.id === 'roll')?.ok).toBe(true);
  });

  it('a wrong seal key is refused at seal_key', async () => {
    const other = deriveAdmin(new Uint8Array(32).fill(3), load('single-5.json').poll_id).sealSk;
    const b = edited('single-5.json', (es) => {
      const u = es.find((e) => e.type === 'unseal')!;
      (u.body as { seal_sk: string }).seal_sk = toB64u(other);
    });
    const r = await verifyBundle(b, engine);
    expect(r.ok).toBe(false);
    expect(lastStep(r).id).toBe('seal_key');
  });

  it('expectedServerPk mismatch fails at checkpoint', async () => {
    const b = load('single-5.json');
    const good = await verifyBundle(b, engine, { expectedServerPk: b.server_key.pk });
    expect(good.ok).toBe(true);
    const r = await verifyBundle(b, engine, { expectedServerPk: toB64u(newServerKey().pk) });
    expect(r.ok).toBe(false);
    expect(lastStep(r).id).toBe('checkpoint');
  });

  it('verifyBundle returns a failed report for arbitrary json instead of throwing', async () => {
    const base = read('single-5.json');
    // a small deterministic generator, so a failure can be replayed
    let s = 12345;
    const rnd = (n: number) => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s % n;
    };
    const junk: unknown[] = [null, 5, 'x', [], {}, [1, 2], { format: 'sealed-bundle/v1' }, true];
    for (const j of junk) {
      const r = await verifyBundle(j, engine);
      expect(r.ok).toBe(false);
      expect(r.steps[0]?.id).toBe('format');
    }
    for (let i = 0; i < 200; i++) {
      const doc = JSON.parse(base) as Record<string, unknown>;
      const paths: (string | number)[][] = [];
      const walk = (v: unknown, p: (string | number)[]) => {
        paths.push(p);
        if (Array.isArray(v)) v.forEach((x, k) => walk(x, [...p, k]));
        else if (v && typeof v === 'object') for (const k of Object.keys(v)) walk((v as Record<string, unknown>)[k], [...p, k]);
      };
      // keep the walk small: top level, the checkpoint, the key and a few entries
      const slim = { ...doc, entries: (doc.entries as unknown[]).slice(0, 4) };
      walk(slim, []);
      const p = paths[1 + rnd(paths.length - 1)]!;
      let parent: Record<string | number, unknown> = doc as Record<string, unknown>;
      for (const k of p.slice(0, -1)) parent = parent[k] as Record<string | number, unknown>;
      const key = p[p.length - 1]!;
      const how = rnd(6);
      if (how === 0) delete parent[key];
      else if (how === 1) parent[key] = null;
      else if (how === 2) parent[key] = rnd(1000);
      else if (how === 3) parent[key] = 'zz';
      else if (how === 4) parent[key] = typeof parent[key] === 'string' ? `${parent[key] as string}A` : [parent[key]];
      else parent[key] = { a: 1 };
      let r: Report | undefined;
      await expect(
        (async () => {
          r = await verifyBundle(doc, engine);
        })(),
      ).resolves.toBeUndefined();
      expect(r?.ok, `mutation ${i} at ${p.join('.')}`).toBe(false);
      expect(r!.steps.length).toBeGreaterThan(0);
      expect(r!.steps.filter((x) => !x.ok)).toHaveLength(1);
    }
  });

  it('computeTally spoils a ballot that decrypts to an out of range answer', () => {
    const admin = deriveAdmin(new Uint8Array(32).fill(9), '0123456789abcdef');
    const def = makePollDef();
    const bk = newBallotKey();
    const mk = (answers: number[]) => {
      const ct = seal(encodeAnswers(answers), admin.sealPk);
      return makeBallot({
        nullifier: `0x${(answers[0]! + 1).toString(16).padStart(64, '0')}`,
        bk_pk: toB64u(bk.bkPk),
        ct: toB64u(ct),
        sig: toB64u(signBallot(bk.bkSk, '0123456789abcdef', ct)),
      });
    };
    const entries: LogEntry[] = [];
    const add = (type: LogEntry['type'], body: unknown) => entries.push(makeEntry(entries[entries.length - 1] ?? null, type, body));
    add('poll', {
      v: 1, poll_id: '0123456789abcdef', def, seal_pk: toB64u(admin.sealPk), admin_hash: 'c'.repeat(64),
      created: '2026-01-01T12:00Z', key_id: '0123456789abcdef',
      circuit: { noir: '1', bb: '5', bytecode_sha256: 'd'.repeat(64), vk_sha256: 'e'.repeat(64) },
    });
    add('join', { commitment: `0x${'1'.padStart(64, '0')}` });
    add('join', { commitment: `0x${'2'.padStart(64, '0')}` });
    add('ballot', mk([1]));
    add('ballot', mk([7])); // the poll has three options
    const t = computeTally(entries, admin.sealSk);
    expect(t.ballots).toBe(2);
    expect(t.counted).toBe(1);
    expect(t.spoiled).toBe(1);
    expect(t.roll).toBe(2);
    expect(t.questions[0]?.counts).toEqual([0, 1, 0]);
  });

  it('progress is reported once per proof', async () => {
    const events: { step: string; done: number; total: number }[] = [];
    const r = await verifyBundle(load('single-5.json'), engine, { onProgress: (p) => events.push(p) });
    expect(r.ok).toBe(true);
    const proofs = events.filter((e) => e.step === 'proofs');
    expect(proofs.map((e) => e.done)).toEqual([1, 2, 3, 4, 5]);
    expect(proofs.every((e) => e.total === 5)).toBe(true);
    const order = [...new Set(events.map((e) => e.step))];
    expect(order[0]).toBe('format');
    expect(order.at(-1)).toBe('tally');
  });

  it('protocol package does not import the zk package', () => {
    const srcDir = fileURLToPath(new URL('../', import.meta.url));
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = `${dir}${e.name}`;
        if (e.isDirectory()) walk(`${p}/`);
        else if (p.endsWith('.ts') && !p.endsWith('.test.ts')) files.push(p);
      }
    };
    walk(srcDir);
    expect(files.length).toBeGreaterThan(10);
    for (const f of files) {
      expect(readFileSync(f, 'utf8'), f).not.toMatch(/@sealed\/zk|packages\/zk|\.\.\/zk\//);
    }
    void fromB64u;
  });
});
