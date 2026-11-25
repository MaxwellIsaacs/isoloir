// The faithful small model behind /how. Pure functions, no DOM, no network.
// SHA-256 stands in for Pedersen. Sealing uses real X25519 and XChaCha20-Poly1305,
// signatures are real Ed25519. Randomness comes in as arguments so tests are exact.
import { x25519, ed25519 } from '@noble/curves/ed25519.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, concatBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';

export const DEPTH = 3;
export const VOTERS = 8;
export const YOU = 5;
export const PADDED = 64;
export const OPTIONS = ['The square', 'The park', 'The hall'] as const;
export const QUESTION = 'Where should the street party be?';
/** What the eight model voters picked, in leaf order. Slot YOU is replaced by the reader's choice. */
const MODEL_CHOICES = [0, 1, 0, 2, 1, 0, 1, 2];

export function hex(b: Uint8Array): string {
  return bytesToHex(b);
}

function u32(n: number): Uint8Array {
  return new Uint8Array([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
}

/** Domain separated hash: H(tag, parts...). */
export function H(tag: string, ...parts: Uint8Array[]): Uint8Array {
  return sha256(concatBytes(utf8ToBytes(tag), ...parts));
}

export function commitment(secret: Uint8Array): Uint8Array {
  return H('commitment', secret);
}

export function scopeOf(pollId: string): Uint8Array {
  return H('scope', utf8ToBytes(pollId));
}

/** Stable for one secret and one poll scope, different for another poll. */
export function nullifier(secret: Uint8Array, scope: Uint8Array): Uint8Array {
  return H('nullifier', secret, scope);
}

export function hashPair(left: Uint8Array, right: Uint8Array): Uint8Array {
  return H('node', left, right);
}

/** levels[0] are the leaves, levels[DEPTH][0] is the root. */
export function buildTree(leaves: Uint8Array[]): Uint8Array[][] {
  if (leaves.length !== VOTERS) throw new Error(`the model tree has ${VOTERS} leaves`);
  const levels = [leaves.slice()];
  for (let d = 0; d < DEPTH; d++) {
    const cur = levels[d]!;
    const next: Uint8Array[] = [];
    for (let i = 0; i < cur.length; i += 2) next.push(hashPair(cur[i]!, cur[i + 1]!));
    levels.push(next);
  }
  return levels;
}

export function rootOf(levels: Uint8Array[][]): Uint8Array {
  return levels[DEPTH]![0]!;
}

export function merklePath(levels: Uint8Array[][], index: number): Uint8Array[] {
  const path: Uint8Array[] = [];
  let i = index;
  for (let d = 0; d < DEPTH; d++) {
    path.push(levels[d]![i ^ 1]!);
    i >>= 1;
  }
  return path;
}

export function rootFromPath(leaf: Uint8Array, index: number, path: Uint8Array[]): Uint8Array {
  let cur = leaf;
  let i = index;
  for (let d = 0; d < DEPTH; d++) {
    cur = i % 2 === 0 ? hashPair(cur, path[d]!) : hashPair(path[d]!, cur);
    i >>= 1;
  }
  return cur;
}

export function equal(a: Uint8Array, b: Uint8Array): boolean {
  return hex(a) === hex(b);
}

function derive(entropy: Uint8Array, ...labels: Array<string | number>): Uint8Array {
  return H('derive', entropy, utf8ToBytes(labels.join('/')));
}

/** The secret of model voter i (not the reader). */
export function modelSecret(entropy: Uint8Array, i: number): Uint8Array {
  return derive(entropy, 'voter', i);
}

const EMPTY_LEAF = H('empty leaf');

/** Leaves of the roll. Pass null for the reader's commitment to see the roll before they join. */
export function leavesFor(entropy: Uint8Array, you: Uint8Array | null): Uint8Array[] {
  return Array.from({ length: VOTERS }, (_, i) => (i === YOU ? (you ?? EMPTY_LEAF) : commitment(modelSecret(entropy, i))));
}

// ---------------------------------------------------------------- sealing

export interface Sealed {
  epk: Uint8Array;
  nonce: Uint8Array;
  ct: Uint8Array;
}

/** Plaintext is the option text, then 0x80, then zeros, to a fixed length. */
export function padPlaintext(option: number): Uint8Array {
  const text = utf8ToBytes(OPTIONS[option] ?? '');
  const out = new Uint8Array(PADDED);
  out.set(text);
  out[text.length] = 0x80;
  return out;
}

export function unpadPlaintext(padded: Uint8Array): number {
  let end = padded.length;
  while (end > 0 && padded[end - 1] === 0) end--;
  if (end === 0 || padded[end - 1] !== 0x80) return -1;
  const text = new TextDecoder().decode(padded.subarray(0, end - 1));
  return OPTIONS.findIndex((o) => o === text);
}

function sealKey(shared: Uint8Array, epk: Uint8Array, pub: Uint8Array): Uint8Array {
  return H('seal key', shared, epk, pub);
}

export function sealKeypair(entropy: Uint8Array): { secret: Uint8Array; pub: Uint8Array } {
  const secret = derive(entropy, 'seal');
  return { secret, pub: x25519.getPublicKey(secret) };
}

export function sealChoice(sealPub: Uint8Array, option: number, ephSecret: Uint8Array, nonce: Uint8Array): Sealed {
  const epk = x25519.getPublicKey(ephSecret);
  const key = sealKey(x25519.getSharedSecret(ephSecret, sealPub), epk, sealPub);
  return { epk, nonce, ct: xchacha20poly1305(key, nonce).encrypt(padPlaintext(option)) };
}

/** Returns the option index, or -1 when the ciphertext does not open. */
export function openChoice(sealSecret: Uint8Array, sealed: Sealed): number {
  try {
    const pub = x25519.getPublicKey(sealSecret);
    const key = sealKey(x25519.getSharedSecret(sealSecret, sealed.epk), sealed.epk, pub);
    return unpadPlaintext(xchacha20poly1305(key, sealed.nonce).decrypt(sealed.ct));
  } catch {
    return -1;
  }
}

/** Sealed length for every option, to show that it does not depend on the choice. */
export function sealedLengths(entropy: Uint8Array): Array<{ option: number; plain: number; padded: number; sealed: number }> {
  const kp = sealKeypair(entropy);
  return OPTIONS.map((label, option) => {
    const s = sealChoice(kp.pub, option, derive(entropy, 'len', option), new Uint8Array(24));
    return { option, plain: utf8ToBytes(label).length, padded: PADDED, sealed: s.ct.length + s.nonce.length + s.epk.length };
  });
}

// ---------------------------------------------------------------- ballots

export interface Ballot {
  nullifier: Uint8Array;
  bkPub: Uint8Array;
  sealed: Sealed;
  signature: Uint8Array;
  proof: Uint8Array;
}

export function fingerprint(pub: Uint8Array): string {
  return hex(H('fingerprint', pub)).slice(0, 16);
}

function signedBytes(b: Pick<Ballot, 'nullifier' | 'sealed'>): Uint8Array {
  return concatBytes(b.nullifier, b.sealed.epk, b.sealed.nonce, b.sealed.ct);
}

/** The stand-in for the zero-knowledge proof: it binds the public inputs and nothing else. */
export function proofStandIn(root: Uint8Array, scope: Uint8Array, nullifierBytes: Uint8Array, bkPub: Uint8Array): Uint8Array {
  return H('proof stand-in', root, scope, nullifierBytes, bkPub);
}

export interface Witness {
  secret: Uint8Array;
  index: number;
  path: Uint8Array[];
}

/** The prover side: refuses unless the secret leads to the root. Returns null when it does not. */
export function prove(witness: Witness, root: Uint8Array, scope: Uint8Array): { nullifier: Uint8Array; bkPub: Uint8Array; proof: Uint8Array } | null {
  const computed = rootFromPath(commitment(witness.secret), witness.index, witness.path);
  if (!equal(computed, root)) return null;
  const bkPub = ed25519.getPublicKey(H('ballot key', witness.secret, scope));
  const n = nullifier(witness.secret, scope);
  return { nullifier: n, bkPub, proof: proofStandIn(root, scope, n, bkPub) };
}

export function makeBallot(
  entropy: Uint8Array,
  voter: number,
  secret: Uint8Array,
  option: number,
  levels: Uint8Array[][],
  scope: Uint8Array,
  sealPub: Uint8Array,
): Ballot {
  const p = prove({ secret, index: voter, path: merklePath(levels, voter) }, rootOf(levels), scope);
  if (!p) throw new Error('the secret is not on the roll');
  const sealed = sealChoice(sealPub, option, derive(entropy, 'eph', voter), derive(entropy, 'nonce', voter).subarray(0, 24));
  const partial = { nullifier: p.nullifier, sealed };
  const signature = ed25519.sign(signedBytes(partial), H('ballot key', secret, scope));
  return { nullifier: p.nullifier, bkPub: p.bkPub, sealed, signature, proof: p.proof };
}

const BALLOT_LEN = 32 + 32 + 32 + 24 + (PADDED + 16) + 64 + 32;

export function encodeBallot(b: Ballot): Uint8Array {
  return concatBytes(b.nullifier, b.bkPub, b.sealed.epk, b.sealed.nonce, b.sealed.ct, b.signature, b.proof);
}

export function decodeBallot(body: Uint8Array): Ballot | null {
  if (body.length !== BALLOT_LEN) return null;
  let o = 0;
  const take = (n: number) => body.slice(o, (o += n));
  const nullifierBytes = take(32);
  const bkPub = take(32);
  const epk = take(32);
  const nonce = take(24);
  const ct = take(PADDED + 16);
  const signature = take(64);
  const proof = take(32);
  return { nullifier: nullifierBytes, bkPub, sealed: { epk, nonce, ct }, signature, proof };
}

// ---------------------------------------------------------------- the log

export type EntryKind = 'poll' | 'roll' | 'ballot';

export interface Entry {
  index: number;
  kind: EntryKind;
  body: Uint8Array;
  prev: string;
  hash: string;
}

const GENESIS = hex(new Uint8Array(32));

function entryHash(index: number, kind: EntryKind, prev: string, body: Uint8Array): string {
  return hex(H('entry', u32(index), utf8ToBytes(kind), utf8ToBytes(prev), body));
}

export function chainEntries(items: Array<{ kind: EntryKind; body: Uint8Array }>): Entry[] {
  const out: Entry[] = [];
  let prev = GENESIS;
  items.forEach((it, index) => {
    const hash = entryHash(index, it.kind, prev, it.body);
    out.push({ index, kind: it.kind, body: it.body, prev, hash });
    prev = hash;
  });
  return out;
}

export interface Link {
  index: number;
  ok: boolean;
  /** The hash recomputed from every entry up to this one. */
  expected: string;
}

/** Recomputes every hash from the first entry on and compares it with the stored one. */
export function verifyChain(entries: Entry[]): Link[] {
  const links: Link[] = [];
  let running = GENESIS;
  for (const e of entries) {
    const expected = entryHash(e.index, e.kind, running, e.body);
    links.push({ index: e.index, ok: e.prev === running && e.hash === expected, expected });
    running = expected;
  }
  return links;
}

/** Flips one bit of one byte in the body of entry `index`. Stored hashes are left as they were. */
export function tamperEntry(entries: Entry[], index: number, byte = 0): Entry[] {
  return entries.map((e) => {
    if (e.index !== index) return e;
    const body = e.body.slice();
    const at = byte % body.length;
    body[at] = body[at]! ^ 1;
    return { ...e, body };
  });
}

export interface Head {
  count: number;
  last: string;
  signature: Uint8Array;
}

function headBytes(count: number, last: string): Uint8Array {
  return concatBytes(u32(count), utf8ToBytes(last));
}

export function signHead(entries: Entry[], logSecret: Uint8Array): Head {
  const last = entries[entries.length - 1]!.hash;
  return { count: entries.length, last, signature: ed25519.sign(headBytes(entries.length, last), logSecret) };
}

export function verifyHead(head: Head, logPub: Uint8Array): boolean {
  return ed25519.verify(head.signature, headBytes(head.count, head.last), logPub);
}

export interface Receipt {
  index: number;
  hash: string;
  nullifier: string;
  headCount: number;
  headSignature: string;
}

export function receiptFor(entries: Entry[], index: number, head: Head): Receipt {
  const e = entries[index]!;
  const b = decodeBallot(e.body);
  return { index, hash: e.hash, nullifier: b ? hex(b.nullifier) : '', headCount: head.count, headSignature: hex(head.signature) };
}

// ---------------------------------------------------------------- the world

export interface World {
  scope: Uint8Array;
  levels: Uint8Array[][];
  root: Uint8Array;
  secrets: Uint8Array[];
  choices: number[];
  seal: { secret: Uint8Array; pub: Uint8Array };
  log: { secret: Uint8Array; pub: Uint8Array };
  ballots: Ballot[];
  entries: Entry[];
  head: Head;
  /** Index in `entries` of the reader's ballot. */
  yourEntry: number;
  /** What the server publishes when it closes the poll. */
  published: { tally: number[] };
}

export const POLL_ID = 'street-party';

/** Builds the whole model: eight voters, the roll, their sealed ballots, the log and its signed head. */
export function buildWorld(entropy: Uint8Array, yourSecret: Uint8Array, yourChoice: number): World {
  const scope = scopeOf(POLL_ID);
  const secrets = Array.from({ length: VOTERS }, (_, i) => (i === YOU ? yourSecret : modelSecret(entropy, i)));
  const levels = buildTree(leavesFor(entropy, commitment(yourSecret)));
  const root = rootOf(levels);
  const seal = sealKeypair(entropy);
  const logSecret = derive(entropy, 'log');
  const log = { secret: logSecret, pub: ed25519.getPublicKey(logSecret) };
  const choices = MODEL_CHOICES.map((c, i) => (i === YOU ? yourChoice : c));
  const ballots = secrets.map((s, i) => makeBallot(entropy, i, s, choices[i]!, levels, scope, seal.pub));
  const pollBody = concatBytes(scope, utf8ToBytes(OPTIONS.join(',')), seal.pub);
  const rollBody = concatBytes(root, ...levels[0]!);
  const entries = chainEntries([
    { kind: 'poll', body: pollBody },
    { kind: 'roll', body: rollBody },
    ...ballots.map((b) => ({ kind: 'ballot' as const, body: encodeBallot(b) })),
  ]);
  const tally = OPTIONS.map((_, o) => choices.filter((c) => c === o).length);
  return { scope, levels, root, secrets, choices, seal, log, ballots, entries, head: signHead(entries, log.secret), yourEntry: 2 + YOU, published: { tally } };
}

// ---------------------------------------------------------------- the recount

export type CheckId = 'chain' | 'signature' | 'proofs' | 'nullifiers' | 'decrypt' | 'totals';
export type CheckStatus = 'pass' | 'fail' | 'skipped';

export interface Check {
  id: CheckId;
  status: CheckStatus;
  detail: string;
}

export interface RecountResult {
  checks: Check[];
  ok: boolean;
  summary: string;
  failedAt: CheckId | null;
  tally: number[];
}

export const CHECK_IDS: CheckId[] = ['chain', 'signature', 'proofs', 'nullifiers', 'decrypt', 'totals'];

/**
 * Anyone can run this from public data: the entries, the signed head, the roll root, the poll scope,
 * the published seal key and the published totals. It stops at the first failed check.
 */
export function recount(world: World, entries: Entry[], sealSecret: Uint8Array): RecountResult {
  const checks: Check[] = [];
  let failedAt: CheckId | null = null;
  let tally: number[] = OPTIONS.map(() => 0);
  const run = (id: CheckId, fn: () => { ok: boolean; pass: string; fail: string }) => {
    if (failedAt) {
      checks.push({ id, status: 'skipped', detail: 'Not run, an earlier check failed.' });
      return;
    }
    const r = fn();
    checks.push({ id, status: r.ok ? 'pass' : 'fail', detail: r.ok ? r.pass : r.fail });
    if (!r.ok) failedAt = id;
  };
  const ballotEntries = entries.filter((e) => e.kind === 'ballot');
  const decoded = ballotEntries.map((e) => decodeBallot(e.body));

  run('chain', () => {
    const links = verifyChain(entries);
    const bad = links.find((l) => !l.ok);
    const last = links[links.length - 1];
    const headOk = !!last && world.head.last === last.expected && world.head.count === entries.length;
    if (bad) return { ok: false, pass: '', fail: `Entry ${bad.index} does not match its hash, and every entry after it fails too.` };
    if (!headOk) return { ok: false, pass: '', fail: 'The last hash does not match the signed head.' };
    return { ok: true, pass: `${entries.length} entries, every hash matches the one before it.`, fail: '' };
  });
  run('signature', () => {
    const headOk = verifyHead(world.head, world.log.pub);
    const bad = decoded.findIndex((b) => !b || !ed25519.verify(b.signature, signedBytes(b), b.bkPub));
    return {
      ok: headOk && bad < 0,
      pass: `The head and ${decoded.length} ballot signatures verify.`,
      fail: headOk ? `The signature on ballot ${bad + 1} does not verify.` : 'The signed head does not verify.',
    };
  });
  run('proofs', () => {
    const bad = decoded.findIndex((b) => !b || !equal(b.proof, proofStandIn(world.root, world.scope, b.nullifier, b.bkPub)));
    return { ok: bad < 0, pass: `${decoded.length} proof stand-ins match their public inputs.`, fail: `The proof stand-in on ballot ${bad + 1} does not match.` };
  });
  run('nullifiers', () => {
    const seen = new Set(decoded.map((b) => hex(b!.nullifier)));
    return { ok: seen.size === decoded.length, pass: `${seen.size} nullifiers, none twice.`, fail: 'A nullifier appears twice.' };
  });
  run('decrypt', () => {
    const opened = decoded.map((b) => openChoice(sealSecret, b!.sealed));
    const bad = opened.findIndex((o) => o < 0);
    if (bad < 0) tally = OPTIONS.map((_, o) => opened.filter((x) => x === o).length);
    return { ok: bad < 0, pass: `${opened.length} ballots open with the published key.`, fail: `Ballot ${bad + 1} does not open.` };
  });
  run('totals', () => {
    const same = tally.length === world.published.tally.length && tally.every((n, i) => n === world.published.tally[i]);
    return { ok: same, pass: `Totals match: ${tally.join(', ')}.`, fail: 'The totals do not match the published ones.' };
  });

  const ok = failedAt === null;
  const names: Record<CheckId, string> = {
    chain: 'the chain',
    signature: 'the signatures',
    proofs: 'the proofs',
    nullifiers: 'the nullifiers',
    decrypt: 'decryption',
    totals: 'the totals',
  };
  return {
    checks,
    ok,
    failedAt,
    tally,
    summary: ok ? `${decoded.length} ballots, recount matches` : `Recount fails at ${names[failedAt!]}`,
  };
}
