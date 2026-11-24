// Deterministic, schema-valid builders for tests and mocked interfaces. Proofs are fake.
// Production code must never import this module.
import { canonical, toB64u, toHex, utf8, sha256 } from '../core/index.js';
import type {
  Ballot,
  Checkpoint,
  GetPollResponse,
  LogEntry,
  PollDef,
  Receipt,
  ResultsResponse,
  Tally,
  PollStatus,
} from '../core/index.js';

export const FAKE_PROOF = toB64u(utf8('not-a-proof'));
export const FAKE_POLL_ID = '0123456789abcdef';
export const FAKE_KEY = toB64u(new Uint8Array(32).fill(7));
export const FAKE_SIG = toB64u(new Uint8Array(64).fill(9));

const ZERO = '0'.repeat(64);
const fieldOf = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;

/** mulberry32: a small deterministic generator returning floats in [0, 1). */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function makePollDef(overrides: Partial<PollDef> = {}): PollDef {
  return {
    questions: [{ kind: 'single', prompt: 'Where shall we eat?', options: ['Noodles', 'Tacos', 'Pizza'] }],
    eligibility: 'link',
    max_voters: 500,
    results: 'sealed',
    unseal: 'organiser',
    revote: false,
    ...overrides,
  };
}

export function makeCheckpoint(overrides: Partial<Checkpoint> = {}): Checkpoint {
  return {
    poll_id: FAKE_POLL_ID,
    size: 1,
    head: 'a'.repeat(64),
    at: '2026-01-01T12Z',
    key_id: '0123456789abcdef',
    sig: FAKE_SIG,
    ...overrides,
  };
}

export function makeReceipt(overrides: Partial<Receipt> = {}): Receipt {
  const poll_id = overrides.poll_id ?? FAKE_POLL_ID;
  return {
    poll_id,
    seq: 1,
    hash: 'b'.repeat(64),
    checkpoint: makeCheckpoint({ poll_id }),
    ...overrides,
  };
}

export function makePoll(overrides: Partial<GetPollResponse['poll']> = {}): GetPollResponse {
  const poll_id = overrides.poll_id ?? FAKE_POLL_ID;
  return {
    poll: {
      poll_id,
      def: makePollDef(),
      seal_pk: FAKE_KEY,
      status: 'open',
      roll_size: 0,
      ballot_count: 0,
      ...overrides,
    },
    checkpoint: makeCheckpoint({ poll_id }),
  };
}

/** counts[i] is the per-option count of question i. winner is the option(s) with the most votes. */
export function makeTally(def: PollDef, counts: number[][]): Tally {
  const questions = def.questions.map((q, i) => {
    const c = counts[i] ?? q.options.map(() => 0);
    const top = Math.max(...c);
    return {
      kind: q.kind,
      counts: c,
      winner: top > 0 ? c.flatMap((n, idx) => (n === top ? [idx] : [])) : [],
    };
  });
  const first = questions[0]?.counts ?? [];
  const counted = first.reduce((a, b) => a + b, 0);
  return { roll: counted, ballots: counted, counted, spoiled: 0, questions };
}

export function makeResults(status: PollStatus = 'open', overrides: Partial<ResultsResponse> = {}): ResultsResponse {
  if (status !== 'unsealed') {
    return { status, ballot_count: 3, roll_size: 5, ...overrides };
  }
  const def = makePollDef();
  return {
    status,
    ballot_count: 6,
    roll_size: 8,
    tally: makeTally(def, [[3, 1, 2]]),
    checkpoint: makeCheckpoint({ size: 12 }),
    ...overrides,
  };
}

export function makeBallot(overrides: Partial<Ballot> = {}): Ballot {
  return {
    root: fieldOf(1),
    nullifier: fieldOf(2),
    bk_pk: FAKE_KEY,
    proof: FAKE_PROOF,
    ct: toB64u(new Uint8Array(96).fill(5)),
    sig: FAKE_SIG,
    ...overrides,
  };
}

/** A well-formed chain of n entries: a `poll` entry, then joins. Hashes are real; proofs are fake. */
export function makeEntries(n: number): LogEntry[] {
  const out: LogEntry[] = [];
  let prev = ZERO;
  for (let seq = 0; seq < n; seq++) {
    const base =
      seq === 0
        ? {
            type: 'poll' as const,
            body: {
              v: 1 as const,
              poll_id: FAKE_POLL_ID,
              def: makePollDef(),
              seal_pk: FAKE_KEY,
              admin_hash: 'c'.repeat(64),
              created: '2026-01-01T12:00Z',
              key_id: '0123456789abcdef',
              circuit: { noir: '1.0.0', bb: '5.3.0', bytecode_sha256: 'd'.repeat(64), vk_sha256: 'e'.repeat(64) },
            },
          }
        : { type: 'join' as const, body: { commitment: fieldOf(seq) } };
    const hash = toHex(sha256(utf8(canonical({ seq, type: base.type, body: base.body, prev }))));
    out.push({ seq, prev, hash, ...base } as LogEntry);
    prev = hash;
  }
  return out;
}
