import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Noir } from '@noir-lang/noir_js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { b64uDecode, b64uEncode } from './common/field.js';
import { createZk, MerkleTree, selfTest, ZkInitError, ZkSelfTestError, type FieldHex, type Zk } from './node.js';

const pkgDir = fileURLToPath(new URL('..', import.meta.url));
const repoRoot = join(pkgDir, '../..');
const artifacts = join(pkgDir, 'artifacts');
const hex = (n: number | bigint): FieldHex => `0x${BigInt(n).toString(16).padStart(64, '0')}`;

let zk: Zk;
beforeAll(async () => {
  zk = await createZk({ threads: 2 });
}, 120000);
afterAll(async () => {
  await zk?.destroy();
}, 120000);

/** A one-voter roll plus a valid proof for it, built once and reused. */
let fixture: { secret: FieldHex; scope: FieldHex; root: FieldHex; nullifier: FieldHex; signal: FieldHex; path: FieldHex[]; proof: Uint8Array } | undefined;
async function good() {
  if (fixture) return fixture;
  const secret = hex(987654321n);
  const scope = hex(42n);
  const signal = hex(7n);
  const { tree } = await MerkleTree.fromLeaves(zk, [hex(5), await zk.commitment(secret), hex(6)]);
  const root = tree.root();
  const nullifier = await zk.nullifier(secret, scope);
  const path = tree.path(1);
  const proof = await zk.prove({ secret, leafIndex: 1, path, root, scope, nullifier, signal });
  fixture = { secret, scope, root, nullifier, signal, path, proof };
  return fixture;
}

describe('zk', () => {
  it('compiled artifact matches the committed artifact byte for byte', () => {
    const r = spawnSync(process.execPath, ['scripts/compile-circuit.mjs', '--check'], { cwd: repoRoot, encoding: 'utf8' });
    expect(r.stderr + r.stdout).toContain('matches');
    expect(r.status).toBe(0);
  });

  it('pedersen from bb.js satisfies the circuit, so it equals noir pedersen_hash', async () => {
    const program = JSON.parse(readFileSync(join(artifacts, 'sealed_ballot.json'), 'utf8'));
    const secret = hex(123456789n);
    const scope = hex(42n);
    const zeros: FieldHex[] = [hex(0)];
    for (let i = 0; i < 16; i++) zeros.push(await zk.pedersen([zeros[i]!, zeros[i]!]));
    let cur = await zk.commitment(secret);
    for (let i = 0; i < 16; i++) cur = await zk.pedersen([cur, zeros[i]!]);
    const { witness } = await new Noir(program).execute({
      secret,
      leaf_index: 0,
      merkle_path: zeros.slice(0, 16),
      voter_root: cur,
      scope,
      nullifier: await zk.nullifier(secret, scope),
      signal: hex(1),
    });
    expect(witness.length).toBeGreaterThan(0);
  });

  it('merkle tree: incremental insert equals rebuild from leaves for 1, 2, 3, 17 leaves', async () => {
    for (const n of [1, 2, 3, 17]) {
      const leaves = Array.from({ length: n }, (_, i) => hex(i + 1));
      const inc = await MerkleTree.create(zk);
      const seen: FieldHex[] = [];
      for (const l of leaves) seen.push((await inc.insert(l)).root);
      const { tree, roots } = await MerkleTree.fromLeaves(zk, leaves);
      expect(roots).toEqual(seen);
      expect(inc.root()).toBe(tree.root());
      expect(inc.size()).toBe(n);
      expect(inc.indexOf(leaves[n - 1]!)).toBe(n - 1);
      expect(inc.has(hex(999))).toBe(false);
    }
    // Reference: a full, non-incremental recomputation of the 3 leaf root.
    const z: FieldHex[] = [hex(0)];
    for (let i = 0; i < 16; i++) z.push(await zk.pedersen([z[i]!, z[i]!]));
    const l0 = await zk.pedersen([hex(1), hex(2)]);
    const l1 = await zk.pedersen([hex(3), z[0]!]);
    let cur = await zk.pedersen([l0, l1]);
    for (let i = 2; i < 16; i++) cur = await zk.pedersen([cur, z[i]!]);
    const { tree } = await MerkleTree.fromLeaves(zk, [hex(1), hex(2), hex(3)]);
    expect(tree.root()).toBe(cur);
  });

  it('merkle path for every leaf of a 9 leaf tree proves against the root', async () => {
    const leaves = Array.from({ length: 9 }, (_, i) => hex(100 + i));
    const { tree } = await MerkleTree.fromLeaves(zk, leaves);
    for (let i = 0; i < 9; i++) {
      let cur = leaves[i]!;
      const path = tree.path(i);
      expect(path).toHaveLength(16);
      for (let l = 0; l < 16; l++) {
        cur = await zk.pedersen(((i >> l) & 1) === 0 ? [cur, path[l]!] : [path[l]!, cur]);
      }
      expect(cur).toBe(tree.root());
    }
  });

  it('a valid proof verifies', async () => {
    const f = await good();
    expect(f.proof.length).toBe(14656);
    expect(await zk.verify(f.proof, { root: f.root, scope: f.scope, nullifier: f.nullifier, signal: f.signal })).toBe(true);
  });

  it('the same proof with a different signal is rejected', async () => {
    const f = await good();
    expect(await zk.verify(f.proof, { root: f.root, scope: f.scope, nullifier: f.nullifier, signal: hex(8) })).toBe(false);
  });

  it('the same proof with a different root, scope or nullifier is rejected', async () => {
    const f = await good();
    const pub = { root: f.root, scope: f.scope, nullifier: f.nullifier, signal: f.signal };
    expect(await zk.verify(f.proof, { ...pub, root: hex(1) })).toBe(false);
    expect(await zk.verify(f.proof, { ...pub, scope: hex(43) })).toBe(false);
    expect(await zk.verify(f.proof, { ...pub, nullifier: hex(1) })).toBe(false);
  });

  it('a proof for a secret that is not on the roll cannot be generated', async () => {
    const f = await good();
    const stranger = hex(555);
    await expect(
      zk.prove({
        secret: stranger,
        leafIndex: 1,
        path: f.path,
        root: f.root,
        scope: f.scope,
        nullifier: await zk.nullifier(stranger, f.scope),
        signal: f.signal,
      }),
    ).rejects.toThrow();
  });

  it('garbage bytes and an empty proof are rejected without throwing', async () => {
    const f = await good();
    const pub = { root: f.root, scope: f.scope, nullifier: f.nullifier, signal: f.signal };
    const garbage = new Uint8Array(14656).map((_, i) => (i * 31 + 7) & 255);
    expect(await zk.verify(new Uint8Array(0), pub)).toBe(false);
    expect(await zk.verify(new Uint8Array(100).fill(1), pub)).toBe(false);
    expect(await zk.verify(garbage, pub)).toBe(false);
    expect(await zk.verify(new Uint8Array(14656), pub)).toBe(false);
    expect(await zk.verify('nope' as unknown as Uint8Array, pub)).toBe(false);
    expect(await zk.verify(null as unknown as Uint8Array, pub)).toBe(false);
    // A real proof with one byte flipped, and the backend still works afterwards.
    const flipped = f.proof.slice();
    flipped[5000]! ^= 1;
    expect(await zk.verify(flipped, pub)).toBe(false);
    expect(await zk.verify(f.proof, pub)).toBe(true);
  });

  it('a public input at or above the field modulus is rejected without throwing', async () => {
    const f = await good();
    const modulus = '0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001';
    const aboveAll = `0x${'ff'.repeat(32)}`;
    const pub = { root: f.root, scope: f.scope, nullifier: f.nullifier, signal: f.signal };
    for (const key of ['root', 'scope', 'nullifier', 'signal'] as const) {
      expect(await zk.verify(f.proof, { ...pub, [key]: modulus })).toBe(false);
      expect(await zk.verify(f.proof, { ...pub, [key]: aboveAll })).toBe(false);
      expect(await zk.verify(f.proof, { ...pub, [key]: 'not hex' })).toBe(false);
    }
    // 0 + modulus would alias 0 if the backend reduced silently: signal 0 is not signal modulus.
    expect(await zk.verify(f.proof, { ...pub, signal: modulus })).toBe(false);
  });

  it('selfTest passes on the real backend and throws when the committed vector is tampered with', async () => {
    await selfTest(zk);
    const vec = JSON.parse(readFileSync(join(artifacts, 'selftest.json'), 'utf8')) as { pub: Record<string, FieldHex>; proof_b64u: string };
    await selfTest(zk, vec as never);
    const bytes = b64uDecode(vec.proof_b64u);
    bytes[3000]! ^= 1;
    await expect(selfTest(zk, { ...vec, proof_b64u: b64uEncode(bytes) } as never)).rejects.toBeInstanceOf(ZkSelfTestError);
    await expect(selfTest(zk, { ...vec, pub: { ...vec.pub, signal: hex(1234) } } as never)).rejects.toBeInstanceOf(ZkSelfTestError);
    await expect(selfTest(zk, { ...vec, proof_b64u: '' } as never)).rejects.toBeInstanceOf(ZkSelfTestError);
  });

  it('createZk throws ZkInitError when the artifact does not match the manifest', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zk-artifact-'));
    cpSync(artifacts, dir, { recursive: true });
    await expect(createZk({ artifactDir: join(dir, 'missing') })).rejects.toBeInstanceOf(ZkInitError);
    const circuit = join(dir, 'sealed_ballot.json');
    writeFileSync(circuit, `${readFileSync(circuit, 'utf8')} `);
    await expect(createZk({ threads: 1, artifactDir: dir })).rejects.toBeInstanceOf(ZkInitError);
    cpSync(join(artifacts, 'sealed_ballot.json'), circuit);
    const vk = join(dir, 'sealed_ballot.vk');
    const vkBytes = readFileSync(vk);
    vkBytes[0]! ^= 1;
    writeFileSync(vk, vkBytes);
    await expect(createZk({ threads: 1, artifactDir: dir })).rejects.toBeInstanceOf(ZkInitError);
  });

  it('the verifier source has no bypass switch', () => {
    const files: string[] = [];
    const walk = (d: string) => {
      for (const e of readdirSync(d)) {
        const p = join(d, e);
        if (statSync(p).isDirectory()) walk(p);
        else if (p.endsWith('.ts') && !p.endsWith('.test.ts')) files.push(p);
      }
    };
    walk(join(pkgDir, 'src'));
    expect(files.length).toBeGreaterThan(5);
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      for (const bad of ['SKIP', 'MOCK', 'INSECURE', 'NODE_ENV', 'process.env']) {
        expect(text.includes(bad), `${f} contains ${bad}`).toBe(false);
      }
    }
  });
});
