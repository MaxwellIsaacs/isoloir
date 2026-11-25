// The bundle verifier of spec 6.7 as a pure library. The proof verifier and the Pedersen tree
// builder are injected (Engine), so this package never imports the zk package.
import {
  Bundle as BundleSchema,
  canonical,
  fromB64u,
  scopeOf,
  sha256,
  toHex,
} from '../core/index.js';
import type { Bundle, Checkpoint, LogEntry, PollDef, Tally } from '../core/index.js';
import { decodeAnswers, open, sealPkOf, signalOf, verifyBallotSig } from '../crypto/index.js';
import type { Answer } from '../crypto/index.js';
import { rollOf, structureErrors, verifyChain, verifyCheckpoint } from '../log/index.js';
import { tally as tallyOf } from '../tally/index.js';

export const MODULE = 'bundle';

export interface Engine {
  verifyProof(
    proof: Uint8Array,
    pub: { root: string; scope: string; nullifier: string; signal: string },
  ): Promise<boolean>;
  /** Root after each leaf; the empty-tree root is not included. */
  rootsOf(commitments: string[]): Promise<string[]>;
  circuit: { noir: string; bb: string; bytecode_sha256: string; vk_sha256: string };
}

export type StepId =
  | 'format'
  | 'chain'
  | 'checkpoint'
  | 'structure'
  | 'circuit'
  | 'roll'
  | 'signatures'
  | 'proofs'
  | 'nullifiers'
  | 'seal_key'
  | 'decrypt'
  | 'tally';

export interface Progress {
  step: StepId;
  done: number;
  total: number;
}

export interface Report {
  ok: boolean;
  steps: { id: StepId; ok: boolean; detail: string }[];
  poll_id: string;
  entries: number;
  roll: number;
  ballots: number;
  tally?: Tally;
  sealed: boolean;
}

export interface VerifyOptions {
  onProgress?: (p: Progress) => void;
  expectedServerPk?: string;
  signal?: AbortSignal;
}

export { rechain } from './rechain.js';

function pollEntry(entries: LogEntry[]): Extract<LogEntry, { type: 'poll' }> {
  const first = entries[0];
  if (!first || first.type !== 'poll') throw new Error('the first entry must be the poll entry');
  return first;
}

/**
 * The ciphertext that counts per nullifier: the one in the `ballot` entry, replaced by the last
 * revote signed by the same ballot key when the poll allows revotes. Order is first-ballot order.
 */
export function countBallots(entries: LogEntry[]): { def: PollDef; cts: { nullifier: string; ct: string }[] } {
  const def = pollEntry(entries).body.def;
  const byNullifier = new Map<string, { bk_pk: string; ct: string }>();
  for (const e of entries) {
    if (e.type === 'ballot') {
      if (!byNullifier.has(e.body.nullifier)) byNullifier.set(e.body.nullifier, { bk_pk: e.body.bk_pk, ct: e.body.ct });
    } else if (e.type === 'revote' && def.revote) {
      const cur = byNullifier.get(e.body.nullifier);
      if (!cur) continue;
      let ok: boolean;
      try {
        ok = verifyBallotSig(fromB64u(cur.bk_pk), pollEntry(entries).body.poll_id, fromB64u(e.body.ct), fromB64u(e.body.sig));
      } catch {
        ok = false;
      }
      if (ok) cur.ct = e.body.ct;
    }
  }
  return { def, cts: [...byNullifier].map(([nullifier, v]) => ({ nullifier, ct: v.ct })) };
}

/** Decrypts, validates and tallies. The server and every recounter call this one function. */
export function computeTally(entries: LogEntry[], sealSk: Uint8Array): Tally {
  const { def, cts } = countBallots(entries);
  const answers: (Answer[] | null)[] = cts.map(({ ct }) => {
    try {
      return decodeAnswers(open(fromB64u(ct), sealSk));
    } catch {
      return null;
    }
  });
  return tallyOf(def.questions, answers, rollOf(entries).length) as Tally;
}

export function buildBundle(
  pollId: string,
  entries: LogEntry[],
  checkpoint: Checkpoint,
  serverKey: { key_id: string; pk: string },
): Bundle {
  return {
    format: 'sealed-bundle/v1',
    poll_id: pollId,
    entries,
    checkpoint,
    server_key: { key_id: serverKey.key_id, pk: serverKey.pk },
  };
}

class Stop extends Error {}

function describe(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export async function verifyBundle(bundle: unknown, engine: Engine, opts: VerifyOptions = {}): Promise<Report> {
  const report: Report = { ok: false, steps: [], poll_id: '', entries: 0, roll: 0, ballots: 0, sealed: false };
  const progress = (step: StepId, done: number, total: number) => {
    try {
      opts.onProgress?.({ step, done, total });
    } catch {
      /* a broken progress callback must not change the verdict */
    }
  };
  const pass = (id: StepId, detail: string) => {
    report.steps.push({ id, ok: true, detail });
    if (id !== 'proofs') progress(id, 1, 1);
  };
  const fail: (id: StepId, detail: string) => never = (id, detail) => {
    report.steps.push({ id, ok: false, detail });
    throw new Stop();
  };
  const aborted: (id: StepId) => void = (id) => {
    if (opts.signal?.aborted) fail(id, 'the check was cancelled');
  };

  try {
    // format
    const parsed = BundleSchema.safeParse(bundle);
    if (!parsed.success) {
      const i = parsed.error.issues[0];
      fail('format', `not a sealed bundle: ${i ? `${i.path.join('.') || 'bundle'}: ${i.message}` : 'invalid'}`);
    }
    const b = (parsed as { data: Bundle }).data;
    const entries = b.entries;
    report.poll_id = b.poll_id;
    report.entries = entries.length;
    report.roll = rollOf(entries).length;
    report.ballots = entries.filter((e) => e.type === 'ballot').length;
    const first = entries[0]!;
    if (first.type !== 'poll') fail('format', 'seq 0 is not the poll entry');
    const poll = pollEntry(entries).body;
    if (poll.poll_id !== b.poll_id) fail('format', 'the poll id of the bundle differs from the poll entry');
    pass('format', `${entries.length} entries`);
    aborted('chain');

    // chain
    const chain = verifyChain(entries);
    if (!chain.ok) fail('chain', chain.reason);
    pass('chain', `${chain.size} entries link up to ${chain.head.slice(0, 12)}`);

    // checkpoint
    const cp = b.checkpoint;
    let pk: Uint8Array;
    try {
      pk = fromB64u(b.server_key.pk);
    } catch {
      return fail('checkpoint', 'the server key is not valid base64url');
    }
    if (opts.expectedServerPk !== undefined && opts.expectedServerPk !== b.server_key.pk) {
      fail('checkpoint', 'the bundle is signed by a different server key than the one expected');
    }
    if (cp.poll_id !== b.poll_id) fail('checkpoint', 'the checkpoint is for another poll');
    if (cp.key_id !== b.server_key.key_id || cp.key_id !== poll.key_id) fail('checkpoint', 'the checkpoint key id does not match the bundle key');
    if (!verifyCheckpoint(cp, pk)) fail('checkpoint', 'the checkpoint signature does not verify');
    if (cp.size !== chain.size) fail('checkpoint', `the checkpoint covers ${cp.size} entries, the bundle has ${chain.size}`);
    if (cp.head !== chain.head) fail('checkpoint', 'the checkpoint head is not the last entry');
    pass('checkpoint', `signed by key ${cp.key_id}`);
    aborted('structure');

    // structure
    const errs = structureErrors(entries);
    if (errs.length > 0) fail('structure', errs[0]!);
    pass('structure', 'the entry order follows the rules');

    // circuit
    const c = poll.circuit;
    const mine = engine.circuit;
    if (
      c.noir !== mine.noir ||
      c.bb !== mine.bb ||
      c.bytecode_sha256 !== mine.bytecode_sha256 ||
      c.vk_sha256 !== mine.vk_sha256
    ) {
      fail('circuit', 'the circuit named in the poll entry is not the circuit of this verifier');
    }
    pass('circuit', `circuit ${c.bytecode_sha256.slice(0, 12)}`);
    aborted('roll');

    // roll
    let roots: string[];
    try {
      roots = await engine.rootsOf(rollOf(entries));
    } catch (e) {
      return fail('roll', `the roll could not be rebuilt: ${describe(e)}`);
    }
    if (!Array.isArray(roots) || roots.length !== report.roll) fail('roll', 'the roll could not be rebuilt');
    const seenRoots = new Set<string>();
    for (const e of entries) {
      if (e.type === 'join') seenRoots.add(roots[seenRoots.size]!);
      else if (e.type === 'ballot' && !seenRoots.has(e.body.root)) {
        fail('roll', `seq ${e.seq}: the ballot uses a roll root that did not exist yet`);
      }
    }
    pass('roll', `${roots.length} joins rebuilt`);
    aborted('signatures');

    // signatures
    const bkOf = new Map<string, Uint8Array>();
    let sigs = 0;
    for (const e of entries) {
      if (e.type !== 'ballot' && e.type !== 'revote') continue;
      let bk: Uint8Array | undefined;
      if (e.type === 'ballot') {
        try {
          bk = fromB64u(e.body.bk_pk);
        } catch {
          bk = undefined;
        }
        if (bk && !bkOf.has(e.body.nullifier)) bkOf.set(e.body.nullifier, bk);
      } else bk = bkOf.get(e.body.nullifier);
      let good = false;
      try {
        good = bk !== undefined && verifyBallotSig(bk, b.poll_id, fromB64u(e.body.ct), fromB64u(e.body.sig));
      } catch {
        good = false;
      }
      if (!good) fail('signatures', `seq ${e.seq}: the ${e.type} signature does not verify`);
      sigs++;
    }
    pass('signatures', `${sigs} signatures verify`);

    // proofs
    const scope = scopeOf(b.poll_id);
    const ballotEntries = entries.filter((e): e is Extract<LogEntry, { type: 'ballot' }> => e.type === 'ballot');
    let done = 0;
    for (const e of ballotEntries) {
      aborted('proofs');
      let ok = false;
      try {
        ok = await engine.verifyProof(fromB64u(e.body.proof), {
          root: e.body.root,
          scope,
          nullifier: e.body.nullifier,
          signal: signalOf(fromB64u(e.body.bk_pk)),
        });
      } catch (err) {
        fail('proofs', `seq ${e.seq}: the proof could not be checked: ${describe(err)}`);
      }
      if (ok !== true) fail('proofs', `seq ${e.seq}: the proof does not verify`);
      done++;
      progress('proofs', done, ballotEntries.length);
    }
    pass('proofs', `${done} proofs verify`);

    // nullifiers
    const nulls = new Set<string>();
    for (const e of ballotEntries) {
      if (nulls.has(e.body.nullifier)) fail('nullifiers', `seq ${e.seq}: the nullifier was already used`);
      nulls.add(e.body.nullifier);
    }
    pass('nullifiers', `${nulls.size} unique nullifiers`);

    const unseal = entries.find((e): e is Extract<LogEntry, { type: 'unseal' }> => e.type === 'unseal');
    if (!unseal) {
      report.sealed = true;
      report.ok = true;
      return report;
    }
    aborted('seal_key');

    // seal_key
    let sealSk: Uint8Array;
    try {
      sealSk = fromB64u(unseal.body.seal_sk);
      const derived = toHex(sealPkOf(sealSk));
      if (derived !== toHex(fromB64u(poll.seal_pk))) throw new Error('mismatch');
    } catch {
      return fail('seal_key', 'the published seal key does not match the poll seal key');
    }
    pass('seal_key', 'the seal key matches the poll');

    // decrypt
    let computed: Tally;
    try {
      computed = computeTally(entries, sealSk);
    } catch (e) {
      return fail('decrypt', `the ballots could not be decrypted: ${describe(e)}`);
    }
    pass('decrypt', `${computed.counted} counted, ${computed.spoiled} spoiled`);

    // tally
    const recorded = entries.find((e): e is Extract<LogEntry, { type: 'tally' }> => e.type === 'tally');
    if (recorded && canonical(computed) !== canonical(recorded.body)) {
      fail('tally', 'the recount differs from the tally the server signed');
    }
    pass('tally', recorded ? 'the recount equals the signed tally' : 'no tally entry yet; the recount is shown');
    report.tally = computed;
    report.ok = true;
    return report;
  } catch (e) {
    if (!(e instanceof Stop)) {
      const id = report.steps[report.steps.length - 1];
      report.steps.push({ id: id && id.ok ? nextStep(id.id) : 'format', ok: false, detail: `unexpected: ${describe(e)}` });
    }
    report.ok = false;
    delete report.tally;
    return report;
  }
}

const ORDER: StepId[] = ['format', 'chain', 'checkpoint', 'structure', 'circuit', 'roll', 'signatures', 'proofs', 'nullifiers', 'seal_key', 'decrypt', 'tally'];
function nextStep(id: StepId): StepId {
  return ORDER[Math.min(ORDER.indexOf(id) + 1, ORDER.length - 1)]!;
}

/** sha256 hex of a bundle's canonical form; handy for pinning a bundle. */
export function bundleDigest(b: Bundle): string {
  return toHex(sha256(new TextEncoder().encode(canonical(b))));
}
