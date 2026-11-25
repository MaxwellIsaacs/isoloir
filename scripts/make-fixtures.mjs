// Builds the real fixture bundles of task 4.b end to end, without the server: seeded keys, a fixed
// clock, a fixed server key, a real Pedersen tree and real proofs from @sealed/zk/node.
//   node scripts/make-fixtures.mjs           write fixtures/bundles/*.json and manifest.json
//   node scripts/make-fixtures.mjs --check   rebuild in memory and compare sha256 with the committed files
//
// bb.js proofs are randomised, so a rebuild cannot make the same proof bytes. --check therefore
// reuses each committed proof (after verifying it against the rebuilt public inputs) and requires
// every other byte to come out identical, which makes the whole file hash comparable.
// Needs the build output (npm run build, or tsc for packages/protocol and packages/zk).
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { x25519, ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
if (!existsSync(join(root, 'packages/protocol/dist/bundle/index.js')) || !existsSync(join(root, 'packages/zk/dist/node.js'))) {
  console.error('make-fixtures: build output is missing; run `npm run build` first');
  process.exit(2);
}
const core = await import('@sealed/protocol/core');
const crypto = await import('@sealed/protocol/crypto');
const log = await import('@sealed/protocol/log');
const bundleLib = await import('@sealed/protocol/bundle');
const zkLib = await import('@sealed/zk/node');

const check = process.argv.includes('--check');
const outDir = join(root, 'fixtures/bundles');
const NOW = new Date('2026-01-15T12:34:00Z');
const { toHex, toB64u, utf8 } = core;

// ---- seeds -------------------------------------------------------------------------------------
const seed = (label) => sha256(utf8(`sealed-fixtures/v1/${label}`));
const serverSk = seed('server-key');
const serverPk = ed25519.getPublicKey(serverSk);
const otherSk = seed('other-key');
const keyId = core.keyIdOf(serverPk);
const serverKey = { key_id: keyId, pk: toB64u(serverPk) };

/** Same construction as crypto.seal, with the ephemeral key and nonce taken from seeds. */
function sealSeeded(plain, sealPk, label) {
  const eSk = seed(`${label}/eph`);
  const ePk = x25519.getPublicKey(eSk);
  const shared = x25519.getSharedSecret(eSk, sealPk);
  const key = hkdf(sha256, shared, core.concat(ePk, sealPk), utf8('sealed/v1/box'), 32);
  const nonce = seed(`${label}/nonce`).slice(0, 24);
  return core.concat(ePk, nonce, xchacha20poly1305(key, nonce).encrypt(plain));
}

// ---- engine ------------------------------------------------------------------------------------
const zk = await zkLib.createZk({ threads: 2 });
const engine = {
  verifyProof: (proof, pub) => zk.verify(proof, pub),
  async rootsOf(commitments) {
    return (await zkLib.MerkleTree.fromLeaves(zk, commitments)).roots;
  },
  circuit: {
    noir: zkLib.CIRCUIT.noir,
    bb: zkLib.CIRCUIT.bb,
    bytecode_sha256: zkLib.CIRCUIT.bytecode_sha256,
    vk_sha256: zkLib.CIRCUIT.vk_sha256,
  },
};

// ---- committed proofs, for --check ------------------------------------------------------------
const committedProofs = new Map();
function loadCommittedProofs(name) {
  if (!committedProofs.has(name)) {
    const p = join(outDir, `${name}.json`);
    if (!existsSync(p)) throw new Error(`--check: ${name}.json is not committed`);
    const b = JSON.parse(readFileSync(p, 'utf8'));
    committedProofs.set(name, b.entries.filter((e) => e.type === 'ballot').map((e) => e.body.proof));
  }
  return committedProofs.get(name);
}

// ---- building one poll -------------------------------------------------------------------------
const hexOf = (b) => toHex(b);

/**
 * plan items: {join: i} | {vote: i} | {revote: i, answers} | {close: true} | {unseal: true} | {tally: true}
 * voters: [{answers}]
 */
async function buildPoll({ name, pollId, def, voters, plan }) {
  const admin = crypto.deriveAdmin(seed(`${name}/admin`), pollId);
  const scope = core.scopeOf(pollId);
  const tree = await zkLib.MerkleTree.create(zk);
  const people = [];
  for (let i = 0; i < voters.length; i++) {
    const secret = `0x00${hexOf(seed(`${name}/voter/${i}`).slice(0, 31))}`;
    const bkSk = seed(`${name}/bk/${i}`);
    const bkPk = ed25519.getPublicKey(bkSk);
    people.push({
      secret,
      bkSk,
      bkPk,
      commitment: await zk.commitment(secret),
      nullifier: await zk.nullifier(secret, scope),
      index: -1,
      sealCount: 0,
    });
  }
  const entries = [];
  const push = (type, body) => entries.push(log.makeEntry(entries[entries.length - 1] ?? null, type, body));
  push('poll', {
    v: 1,
    poll_id: pollId,
    def,
    seal_pk: toB64u(admin.sealPk),
    admin_hash: admin.adminHash,
    created: core.minuteStamp(NOW),
    key_id: keyId,
    circuit: engine.circuit,
  });
  const sealAnswers = (i, answers) => {
    const p = people[i];
    const ct = sealSeeded(crypto.encodeAnswers(answers), admin.sealPk, `${name}/${i}/${p.sealCount++}`);
    return { ct, sig: crypto.signBallot(p.bkSk, pollId, ct) };
  };
  let ballotNo = 0;
  const proofs = check ? loadCommittedProofs(name) : null;
  for (const step of plan) {
    if ('join' in step) {
      const p = people[step.join];
      p.index = (await tree.insert(p.commitment)).index;
      push('join', { commitment: p.commitment });
    } else if ('vote' in step) {
      const p = people[step.vote];
      const pub = { root: tree.root(), scope, nullifier: p.nullifier, signal: crypto.signalOf(p.bkPk) };
      let proof;
      if (proofs) {
        proof = core.fromB64u(proofs[ballotNo]);
        if ((await zk.verify(proof, pub)) !== true) throw new Error(`${name}: committed proof ${ballotNo} does not verify`);
      } else {
        proof = await zk.prove({ ...pub, secret: p.secret, leafIndex: p.index, path: tree.path(p.index) });
      }
      ballotNo++;
      const { ct, sig } = sealAnswers(step.vote, voters[step.vote].answers);
      push('ballot', {
        root: pub.root,
        nullifier: p.nullifier,
        bk_pk: toB64u(p.bkPk),
        proof: toB64u(proof),
        ct: toB64u(ct),
        sig: toB64u(sig),
      });
    } else if ('revote' in step) {
      const p = people[step.revote];
      const { ct, sig } = sealAnswers(step.revote, step.answers);
      push('revote', { nullifier: p.nullifier, ct: toB64u(ct), sig: toB64u(sig) });
    } else if (step.close) {
      push('close', { closed: core.minuteStamp(NOW), reason: 'organiser' });
    } else if (step.unseal) {
      push('unseal', { seal_sk: toB64u(admin.sealSk) });
    } else if (step.tally) {
      push('tally', bundleLib.computeTally(entries, admin.sealSk));
    }
  }
  return { pollId, entries, sealSk: admin.sealSk };
}

function sign(pollId, entries, sk = serverSk) {
  const last = entries[entries.length - 1];
  return log.signCheckpoint(sk, keyId, pollId, entries.length, last.hash, NOW);
}
function assemble(pollId, entries, sk) {
  return bundleLib.buildBundle(pollId, entries, sign(pollId, entries, sk), serverKey);
}

// ---- the honest fixtures ----------------------------------------------------------------------
const def = (overrides) => ({
  questions: [{ kind: 'single', prompt: 'Where shall we eat?', options: ['Noodles', 'Tacos', 'Pizza'] }],
  eligibility: 'link',
  max_voters: 50,
  results: 'sealed',
  unseal: 'organiser',
  revote: false,
  ...overrides,
});

const specs = {
  'single-5': {
    pollId: 'a1b2c3d4e5f6g7h8',
    def: def({}),
    voters: [{ answers: [0] }, { answers: [0] }, { answers: [1] }, { answers: [2] }, { answers: [0] }],
    // Joins and ballots interleave, so a ballot's root is not the final root.
    plan: [{ join: 0 }, { join: 1 }, { vote: 0 }, { join: 2 }, { vote: 1 }, { join: 3 }, { vote: 2 }, { join: 4 }, { vote: 3 }, { vote: 4 }, { close: true }, { unseal: true }, { tally: true }],
  },
  'ranked-4': {
    pollId: 'b2c3d4e5f6g7h8j9',
    def: def({ questions: [{ kind: 'ranked', prompt: 'Rank the venues', options: ['Hall', 'Barn', 'Park'] }] }),
    // First choices: Hall 1, Barn 1, Park 2. Barn and Hall tie for last; Barn goes (highest index), its voter moves to Park.
    voters: [{ answers: [[0]] }, { answers: [[1, 2]] }, { answers: [[2]] }, { answers: [[2]] }],
    plan: [{ join: 0 }, { join: 1 }, { vote: 0 }, { join: 2 }, { vote: 1 }, { join: 3 }, { vote: 2 }, { vote: 3 }, { close: true }, { unseal: true }, { tally: true }],
  },
  'revote-3': {
    pollId: 'c3d4e5f6g7h8j9k1',
    def: def({ revote: true }),
    voters: [{ answers: [0] }, { answers: [1] }, { answers: [1] }],
    plan: [{ join: 0 }, { join: 1 }, { vote: 0 }, { join: 2 }, { vote: 1 }, { vote: 2 }, { revote: 1, answers: [2] }, { close: true }, { unseal: true }, { tally: true }],
  },
  'sealed-2': {
    pollId: 'd4e5f6g7h8j9k1m2',
    def: def({}),
    voters: [{ answers: [1] }, { answers: [2] }],
    plan: [{ join: 0 }, { vote: 0 }, { join: 1 }, { vote: 1 }, { close: true }],
  },
};

// ---- tampered variants (edited, never re-proved) ----------------------------------------------
const clone = (x) => structuredClone(x);
const ballotIdx = (entries) => entries.flatMap((e, i) => (e.type === 'ballot' ? [i] : []));

function tampered(base) {
  const b0 = ballotIdx(base.entries);
  const out = {};
  const rebuild = (mutate, sk) => {
    const entries = clone(base.entries);
    const next = mutate(entries) ?? entries;
    return assemble(base.pollId, bundleLib.rechain(next), sk);
  };

  // one body byte changed, hashes and checkpoint untouched
  const bc = assemble(base.pollId, clone(base.entries));
  const c = bc.entries[1].body.commitment;
  bc.entries[1].body.commitment = c.slice(0, -1) + (c.endsWith('0') ? '1' : '0');
  out['bad-chain'] = { bundle: bc, fails: 'chain' };

  out['bad-checkpoint'] = { bundle: assemble(base.pollId, clone(base.entries), otherSk), fails: 'checkpoint' };

  out['bad-proof'] = {
    fails: 'proofs',
    bundle: rebuild((es) => {
      const a = es[b0[0]].body;
      const b = es[b0[1]].body;
      [a.proof, b.proof] = [b.proof, a.proof];
    }),
  };
  out['dup-nullifier'] = {
    fails: 'structure',
    bundle: rebuild((es) => {
      es.splice(b0[1] + 1, 0, clone(es[b0[1]]));
    }),
  };
  out['bad-root'] = {
    fails: 'roll',
    bundle: rebuild((es) => {
      // the last ballot's root only exists after the last join
      es[b0[0]].body.root = es[b0[b0.length - 1]].body.root;
    }),
  };
  out['bad-tally'] = {
    fails: 'tally',
    bundle: rebuild((es) => {
      const t = es.find((e) => e.type === 'tally').body.questions[0].counts;
      [t[0], t[1]] = [t[1], t[0]];
    }),
  };
  out['bad-sig'] = {
    fails: 'signatures',
    bundle: rebuild((es) => {
      es[b0[0]].body.ct = es[b0[1]].body.ct;
    }),
  };
  out['dropped-ballot'] = {
    fails: 'tally',
    bundle: rebuild((es) => {
      es.splice(b0[0], 1);
    }),
  };
  return out;
}

// ---- manifest ----------------------------------------------------------------------------------
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const fileText = (b) => `${JSON.stringify(b)}\n`;
function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]));
  return v;
}

async function summarise(bundle) {
  const r = await bundleLib.verifyBundle(JSON.parse(JSON.stringify(bundle)), engine);
  const last = r.steps[r.steps.length - 1];
  const s = {
    ok: r.ok,
    failed_step: r.ok ? null : last.id,
    steps: r.steps.map((x) => x.id),
    poll_id: r.poll_id,
    entries: r.entries,
    roll: r.roll,
    ballots: r.ballots,
    sealed: r.sealed,
  };
  if (r.tally) s.tally = { counted: r.tally.counted, spoiled: r.tally.spoiled, counts: r.tally.questions.map((q) => q.counts) };
  return s;
}

// Hand-written expectations: the build refuses to continue if the verifier disagrees.
const intended = {
  'single-5': { ok: true, counts: [[3, 1, 1]] },
  'ranked-4': { ok: true, counts: [[1, 1, 2]] },
  'revote-3': { ok: true, counts: [[1, 1, 1]] },
  'sealed-2': { ok: true, sealed: true },
};

async function buildAll() {
  const files = {};
  const expect = {};
  const built = {};
  for (const [name, spec] of Object.entries(specs)) {
    built[name] = await buildPoll({ name, ...spec });
    files[name] = assemble(built[name].pollId, built[name].entries);
  }
  const variants = tampered(built['single-5']);
  for (const [name, v] of Object.entries(variants)) files[name] = v.bundle;
  for (const [name, bundle] of Object.entries(files)) {
    const s = await summarise(bundle);
    const want = intended[name];
    if (want) {
      if (s.ok !== true) throw new Error(`${name} should verify but failed at ${s.failed_step}`);
      if (want.sealed !== undefined && s.sealed !== want.sealed) throw new Error(`${name}: sealed flag is ${s.sealed}`);
      if (want.counts && JSON.stringify(s.tally?.counts) !== JSON.stringify(want.counts)) {
        throw new Error(`${name}: counts ${JSON.stringify(s.tally?.counts)} differ from the intended ${JSON.stringify(want.counts)}`);
      }
    } else if (s.ok || s.failed_step !== variants[name].fails) {
      throw new Error(`${name} should fail at ${variants[name].fails} but ${s.ok ? 'verified' : `failed at ${s.failed_step}`}`);
    }
    expect[name] = s;
  }
  const texts = Object.fromEntries(Object.entries(files).map(([n, b]) => [`${n}.json`, fileText(b)]));
  const manifest = {
    format: 'sealed-fixtures/v1',
    clock: NOW.toISOString(),
    server_key: serverKey,
    circuit: engine.circuit,
    fixtures: Object.fromEntries(
      Object.keys(files).map((n) => [`${n}.json`, { sha256: sha(Buffer.from(texts[`${n}.json`])), expect: expect[n] }]),
    ),
  };
  texts['manifest.json'] = `${JSON.stringify(sortKeys(manifest), null, 2)}\n`;
  return texts;
}

let code = 0;
try {
  const texts = await buildAll();
  if (check) {
    const bad = [];
    for (const [file, text] of Object.entries(texts)) {
      const p = join(outDir, file);
      if (!existsSync(p) || readFileSync(p, 'utf8') !== text) bad.push(file);
    }
    const committed = existsSync(outDir) ? readdirSync(outDir).filter((f) => f.endsWith('.json')) : [];
    for (const f of committed) if (!(f in texts)) bad.push(`${f} (not produced by the script)`);
    if (bad.length > 0) {
      console.error(`make-fixtures --check: these files differ from a rebuild: ${bad.join(', ')}`);
      code = 1;
    } else {
      console.log(`make-fixtures --check: ${Object.keys(texts).length} files match a rebuild`);
    }
  } else {
    mkdirSync(outDir, { recursive: true });
    for (const [file, text] of Object.entries(texts)) writeFileSync(join(outDir, file), text);
    console.log(`make-fixtures: wrote ${Object.keys(texts).length} files to fixtures/bundles`);
  }
} catch (e) {
  console.error(`make-fixtures: ${e instanceof Error ? e.stack : String(e)}`);
  code = 1;
} finally {
  await zk.destroy().catch(() => undefined);
}
process.exit(code);
