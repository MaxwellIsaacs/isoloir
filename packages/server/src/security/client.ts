// An honest voter and organiser written against the http API only, for the spawned server. It does
// what the browser does: derive admin keys, join, download the whole roll, prove, seal, sign.
// Importing this file needs the vi.mock lines described in testing/harness.ts.
import { fromB64u, newPollId, scopeOf, toB64u } from '@sealed/protocol/core';
import type { PollDef } from '@sealed/protocol/core';
import { deriveAdmin, encodeAnswers, newAdminSecret, newBallotKey, newInviteToken, newVoterSecret, seal, signBallot, signalOf, type Answer } from '@sealed/protocol/crypto';
import { MerkleTree, type Zk } from '@sealed/zk/node';
import { http, type HttpResult } from './spawn.js';

export interface Poll {
  origin: string;
  pollId: string;
  def: PollDef;
  adminToken: string;
  sealSk: Uint8Array;
  sealPk: string;
  /** Raw invite tokens (invite polls only), base64url. */
  invites: string[];
}

export interface PollOptions {
  def?: Partial<PollDef>;
  headers?: Record<string, string>;
}

/** Creates a poll through POST /api/polls. Throws unless the server answers 201. */
export async function createPoll(origin: string, opts: PollOptions = {}): Promise<Poll> {
  const made = await tryCreatePoll(origin, opts);
  if (made.res.status !== 201) throw new Error(`create poll failed: ${made.res.status} ${made.res.text}`);
  return made.poll;
}

/** Like createPoll but returns the response whatever it is. */
export async function tryCreatePoll(origin: string, opts: PollOptions = {}): Promise<{ poll: Poll; res: HttpResult }> {
  const pollId = newPollId();
  const admin = deriveAdmin(newAdminSecret(), pollId);
  const overrides = opts.def ?? {};
  const def: PollDef = {
    questions: [{ kind: 'single', prompt: 'Where shall we eat?', options: ['Noodles', 'Tacos', 'Pizza'] }],
    eligibility: 'link',
    max_voters: 500,
    results: 'sealed',
    unseal: 'organiser',
    revote: false,
    ...overrides,
  };
  const invites = def.eligibility === 'invite' ? Array.from({ length: def.max_voters }, () => newInviteToken()) : [];
  const sealPk = toB64u(admin.sealPk);
  const needsKey = def.results === 'live' || def.unseal === 'auto';
  const body = {
    poll_id: pollId,
    def,
    seal_pk: sealPk,
    admin_hash: admin.adminHash,
    ...(needsKey ? { seal_sk: toB64u(admin.sealSk) } : {}),
    ...(invites.length ? { invites: invites.map((i) => i.hash) } : {}),
  };
  const res = await http(origin, 'POST', '/api/polls', body, opts.headers);
  return {
    res,
    poll: { origin, pollId, def, adminToken: toB64u(admin.adminToken), sealSk: admin.sealSk, sealPk, invites: invites.map((i) => toB64u(i.token)) },
  };
}

export interface Roll {
  commitments: string[];
  root: string;
}

export async function getRoll(poll: Poll): Promise<Roll> {
  const r = await http(poll.origin, 'GET', `/api/polls/${poll.pollId}/roll`);
  if (r.status !== 200) throw new Error(`roll failed: ${r.status}`);
  return r.json as Roll;
}

export function joinRequest(commitment: string, inviteToken?: string): { commitment: string; invite_token?: string } {
  return { commitment, ...(inviteToken === undefined ? {} : { invite_token: inviteToken }) };
}

export function postJoin(poll: Poll, commitment: string, inviteToken?: string, headers?: Record<string, string>): Promise<HttpResult> {
  return http(poll.origin, 'POST', `/api/polls/${poll.pollId}/join`, joinRequest(commitment, inviteToken), headers);
}

export interface Credential {
  root: string;
  scope: string;
  nullifier: string;
  signal: string;
  proof: Uint8Array;
}

export interface BallotBody {
  root: string;
  nullifier: string;
  bk_pk: string;
  proof: string;
  ct: string;
  sig: string;
}

export class Voter {
  readonly bk = newBallotKey();
  private constructor(
    readonly zk: Zk,
    readonly secret: string,
    readonly commitment: string,
  ) {}

  static async make(zk: Zk): Promise<Voter> {
    const secret = newVoterSecret();
    return new Voter(zk, secret, await zk.commitment(secret));
  }

  /** Joins (link poll, or with the given invite) and returns the index. */
  async join(poll: Poll, inviteToken?: string): Promise<number> {
    const r = await postJoin(poll, this.commitment, inviteToken);
    if (r.status !== 201) throw new Error(`join failed: ${r.status} ${r.text}`);
    return (r.json as { index: number }).index;
  }

  /** The real thing: downloads the roll, builds the tree and proves for this voter's ballot key. */
  async credential(poll: Poll, signalOverride?: string): Promise<Credential> {
    const roll = await getRoll(poll);
    const leafIndex = roll.commitments.indexOf(this.commitment);
    if (leafIndex < 0) throw new Error('this voter is not on the roll');
    const { tree } = await MerkleTree.fromLeaves(this.zk, roll.commitments);
    const scope = scopeOf(poll.pollId);
    const nullifier = await this.zk.nullifier(this.secret, scope);
    const signal = signalOverride ?? signalOf(this.bk.bkPk);
    const proof = await this.zk.prove({ secret: this.secret, root: roll.root, scope, nullifier, signal, leafIndex, path: tree.path(leafIndex) });
    return { root: roll.root, scope, nullifier, signal, proof };
  }

  sealed(poll: Poll, answers: Answer[]): { ct: string; sig: string } {
    const ct = seal(encodeAnswers(answers), fromB64u(poll.sealPk));
    return { ct: toB64u(ct), sig: toB64u(signBallot(this.bk.bkSk, poll.pollId, ct)) };
  }

  ballot(poll: Poll, cred: Credential, answers: Answer[]): BallotBody {
    return { root: cred.root, nullifier: cred.nullifier, bk_pk: toB64u(this.bk.bkPk), proof: toB64u(cred.proof), ...this.sealed(poll, answers) };
  }
}

export function postBallot(poll: Poll, body: unknown, headers?: Record<string, string>): Promise<HttpResult> {
  return http(poll.origin, 'POST', `/api/polls/${poll.pollId}/ballots`, body, headers);
}

export async function closeAndUnseal(poll: Poll): Promise<HttpResult> {
  return http(poll.origin, 'POST', `/api/polls/${poll.pollId}/close`, { seal_sk: toB64u(poll.sealSk) }, { authorization: `Bearer ${poll.adminToken}` });
}

/** A field element below the modulus that is not zero, for joins that never prove. */
export function randomCommitment(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  bytes[0] = 0;
  bytes[31] = bytes[31]! | 1;
  return '0x' + [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function fetchEntries(poll: Poll): Promise<{ entries: any[]; checkpoint: any }> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const out: any[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
  let checkpoint: unknown;
  for (;;) {
    const r = await http(poll.origin, 'GET', `/api/polls/${poll.pollId}/entries?from=${out.length}&limit=500`);
    if (r.status !== 200) throw new Error(`entries failed ${r.status}`);
    out.push(...r.json.entries);
    checkpoint = r.json.checkpoint;
    if (r.json.entries.length === 0 || out.length >= r.json.checkpoint.size) break;
  }
  return { entries: out, checkpoint };
}

/** A ballot with a valid signature and an arbitrary proof, nullifier and root: it passes every check except the proof. */
export function forgedBallot(poll: Poll, root: string, proof: Uint8Array, nullifier: string = randomCommitment()): BallotBody {
  const bk = newBallotKey();
  const ct = seal(encodeAnswers([0]), fromB64u(poll.sealPk));
  return { root, nullifier, bk_pk: toB64u(bk.bkPk), proof: toB64u(proof), ct: toB64u(ct), sig: toB64u(signBallot(bk.bkSk, poll.pollId, ct)) };
}

/** The proof length the server expects, read from the committed self-test vector. */
export function expectedProofLength(readFile: (path: string) => string): number {
  const vector = JSON.parse(readFile(new URL('../../../zk/artifacts/selftest.json', import.meta.url).pathname)) as { proof_b64u: string };
  return fromB64u(vector.proof_b64u).length;
}
