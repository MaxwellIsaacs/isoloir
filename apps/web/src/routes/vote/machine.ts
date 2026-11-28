// The ballot page as a state machine: a pure reducer that returns effects, plus the async
// functions that perform them. The component only wires the two together.
import { fromB64u, toB64u, type ClientErrorCode, type GetPollResponse, type PollStatus } from '@sealed/protocol/core';
import { encodeAnswers, newBallotKey, newVoterSecret, seal, signBallot, type Answer } from '@sealed/protocol/crypto';
import type { Api } from '../../lib/api';
import type { createVault, VaultKinds } from '../../lib/vault';
import type { Keep } from './keep';
import type { NoticeKey, PhaseCopyKey } from './copy';
import type { ProverPort } from './prover-port';

export type Poll = GetPollResponse['poll'];
export type Vault = ReturnType<typeof createVault>;

export type Phase =
  | 'loading'
  | 'ready'
  | 'chosen'
  | 'sending'
  | 'cast'
  | 'closed'
  | 'not_found'
  | 'roll_full'
  | 'invite_needed'
  | 'invite_used'
  | 'unsupported'
  | 'offline';
export type CredState = 'joining' | 'proving' | 'prepared' | 'failed';
/** Where a chosen ballot is: in the undo window, waiting for the credential, in flight, waiting to retry, or refused. */
export type Stage = 'window' | 'waiting' | 'posting' | 'retrying' | 'refused';
export type ProverCode = 'not_on_roll' | 'unsupported' | 'out_of_memory' | 'failed';
export type FailCode = ClientErrorCode | ProverCode | 'storage';

export interface Retry {
  target: 'send' | 'cred';
  seconds: number;
}

export interface State {
  phase: Phase;
  cred: CredState;
  answers: Answer[] | null;
  stage: Stage | null;
  retry: Retry | null;
  notice: NoticeKey | null;
  revoting: boolean;
  already: boolean;
  refreshed: boolean;
  attempts: number;
  /** Which copy the `unsupported` phase shows. */
  unsupported: 'unsupported' | 'storage';
}

export const initialState: State = {
  phase: 'loading',
  cred: 'joining',
  answers: null,
  stage: null,
  retry: null,
  notice: null,
  revoting: false,
  already: false,
  refreshed: false,
  attempts: 0,
  unsupported: 'unsupported',
};

export type Effect =
  | { type: 'startUndo' }
  | { type: 'cancelUndo' }
  | { type: 'send' }
  | { type: 'cred' }
  | { type: 'refresh' }
  | { type: 'load' };

export type Event =
  | { type: 'loaded'; status: PollStatus; cast: boolean; hasCredential: boolean; joined: boolean }
  | { type: 'loadFailed'; code: FailCode }
  | { type: 'credStep'; cred: 'joining' | 'proving' }
  | { type: 'credReady' }
  | { type: 'credFailed'; code: FailCode; retryAfter?: number }
  | { type: 'choose'; answers: Answer[]; instant: boolean }
  | { type: 'undo' }
  | { type: 'windowEnded' }
  | { type: 'submit'; answers: Answer[] }
  | { type: 'sent' }
  | { type: 'sendFailed'; code: FailCode; retryAfter?: number }
  | { type: 'tick' }
  | { type: 'retryNow' }
  | { type: 'changeVote' }
  | { type: 'keepVote' };

export interface Result {
  state: State;
  effects: Effect[];
}

// ---- error codes ---------------------------------------------------------------------------

export type Disposition =
  | { kind: 'phase'; phase: PhaseCopyKey & Phase }
  | { kind: 'cast' }
  | { kind: 'retry'; notice: 'offline' | 'verifier_unavailable' | 'rate_limited' }
  | { kind: 'refresh' }
  | { kind: 'failed'; notice: NoticeKey }
  | { kind: 'unsupported'; why: 'unsupported' | 'storage' };

const DISPOSITIONS: Record<FailCode, Disposition> = {
  bad_request: { kind: 'failed', notice: 'refused' },
  invalid_proof: { kind: 'failed', notice: 'proof' },
  invalid_signature: { kind: 'failed', notice: 'refused' },
  unknown_root: { kind: 'refresh' },
  unauthorized: { kind: 'failed', notice: 'refused' },
  not_found: { kind: 'phase', phase: 'not_found' },
  poll_exists: { kind: 'failed', notice: 'refused' },
  duplicate_nullifier: { kind: 'cast' },
  duplicate_commitment: { kind: 'failed', notice: 'refused' },
  invite_used: { kind: 'phase', phase: 'invite_used' },
  invite_required: { kind: 'phase', phase: 'invite_needed' },
  roll_full: { kind: 'phase', phase: 'roll_full' },
  closed: { kind: 'phase', phase: 'closed' },
  not_closed: { kind: 'failed', notice: 'refused' },
  too_large: { kind: 'failed', notice: 'refused' },
  rate_limited: { kind: 'retry', notice: 'rate_limited' },
  verifier_unavailable: { kind: 'retry', notice: 'verifier_unavailable' },
  offline: { kind: 'retry', notice: 'offline' },
  not_on_roll: { kind: 'refresh' },
  unsupported: { kind: 'unsupported', why: 'unsupported' },
  out_of_memory: { kind: 'unsupported', why: 'unsupported' },
  failed: { kind: 'failed', notice: 'proof' },
  storage: { kind: 'unsupported', why: 'storage' },
};

export function dispositionFor(code: FailCode): Disposition {
  return DISPOSITIONS[code] ?? { kind: 'failed', notice: 'generic' };
}

/** Seconds to wait before the next automatic try. */
export function backoffSeconds(notice: 'offline' | 'verifier_unavailable' | 'rate_limited', attempts: number, retryAfter?: number): number {
  if (notice === 'rate_limited') return Math.min(60, Math.max(1, Math.ceil(retryAfter || 5)));
  return Math.min(30, 2 ** Math.min(attempts + 1, 5));
}

// ---- reducer -------------------------------------------------------------------------------

const out = (state: State, ...effects: Effect[]): Result => ({ state, effects });

function endWindow(s: State): Result {
  if (s.cred === 'prepared') return out({ ...s, phase: 'sending', stage: 'posting', notice: null, retry: null }, { type: 'send' });
  return out({ ...s, phase: 'sending', stage: 'waiting', notice: null, retry: null });
}

function fail(s: State, target: 'send' | 'cred', code: FailCode, retryAfter: number | undefined): Result {
  const d = dispositionFor(code);
  const stopped: Partial<State> = { retry: null, stage: s.stage === 'window' ? 'waiting' : s.stage };
  switch (d.kind) {
    case 'phase':
      return out({ ...s, ...stopped, phase: d.phase, notice: null }, { type: 'cancelUndo' });
    case 'unsupported':
      return out({ ...s, ...stopped, phase: 'unsupported', unsupported: d.why, notice: null }, { type: 'cancelUndo' });
    case 'cast':
      return out({ ...s, ...stopped, phase: 'cast', already: true, stage: null, notice: null }, { type: 'cancelUndo' });
    case 'refresh':
      if (!s.refreshed) return out({ ...s, refreshed: true, cred: 'proving', notice: null, retry: null, stage: target === 'send' ? 'waiting' : s.stage }, { type: 'refresh' });
      return out({ ...s, cred: target === 'cred' ? 'failed' : s.cred, stage: target === 'send' ? 'refused' : s.stage, notice: 'refused', retry: null });
    case 'retry': {
      const retry: Retry = { target, seconds: backoffSeconds(d.notice, s.attempts, retryAfter) };
      return out({
        ...s,
        cred: target === 'cred' ? 'failed' : s.cred,
        stage: target === 'send' ? 'retrying' : s.stage,
        retry,
        notice: d.notice,
        attempts: s.attempts + 1,
      });
    }
    case 'failed':
      return out({ ...s, cred: target === 'cred' ? 'failed' : s.cred, stage: target === 'send' ? 'refused' : s.stage, retry: null, notice: d.notice });
  }
}

function retryNow(s: State): Result {
  const target = s.retry?.target ?? (s.stage === 'refused' ? 'send' : s.cred === 'failed' ? 'cred' : null);
  if (target === 'send') return out({ ...s, stage: 'posting', retry: null, notice: null }, { type: 'send' });
  if (target === 'cred') return out({ ...s, cred: 'proving', retry: null, notice: null }, { type: 'cred' });
  return out(s);
}

export function reduce(s: State, e: Event): Result {
  switch (e.type) {
    case 'loaded':
      if (e.cast) return out({ ...s, phase: 'cast', cred: 'prepared' });
      if (e.status !== 'open') return out({ ...s, phase: 'closed' });
      return out({ ...s, phase: 'ready', cred: e.hasCredential ? 'prepared' : e.joined ? 'proving' : 'joining' });
    case 'loadFailed': {
      const d = dispositionFor(e.code);
      if (d.kind === 'phase') return out({ ...s, phase: d.phase });
      if (d.kind === 'unsupported') return out({ ...s, phase: 'unsupported', unsupported: d.why });
      return out({ ...s, phase: 'offline' });
    }
    case 'credStep':
      return out({ ...s, cred: e.cred, retry: s.retry?.target === 'cred' ? null : s.retry });
    case 'credReady': {
      const next: State = { ...s, cred: 'prepared', notice: s.stage === 'waiting' || s.stage === 'window' ? null : s.notice, retry: s.retry?.target === 'cred' ? null : s.retry };
      if (s.phase === 'sending' && s.stage === 'waiting') return out({ ...next, stage: 'posting' }, { type: 'send' });
      return out(next);
    }
    case 'credFailed':
      if (s.phase === 'cast') return out(s);
      return fail(s, 'cred', e.code, e.retryAfter);
    case 'choose': {
      if ((s.phase !== 'ready' && s.phase !== 'chosen') || e.answers.length === 0) return out(s);
      const next: State = { ...s, phase: 'chosen', stage: 'window', answers: e.answers, notice: s.cred === 'failed' ? s.notice : null };
      if (e.instant) return endWindow(next);
      return out(next, { type: 'cancelUndo' }, { type: 'startUndo' });
    }
    case 'undo':
      if (s.phase !== 'chosen') return out(s);
      return out({ ...s, phase: 'ready', stage: null, answers: null }, { type: 'cancelUndo' });
    case 'windowEnded':
      if (s.phase !== 'chosen' || !s.answers) return out(s);
      return endWindow(s);
    case 'submit':
      if (s.phase !== 'ready' || e.answers.length === 0) return out(s);
      return endWindow({ ...s, answers: e.answers });
    case 'sent':
      return out({ ...s, phase: 'cast', stage: null, retry: null, notice: null, revoting: false, already: false });
    case 'sendFailed':
      if (s.phase !== 'sending') return out(s);
      return fail(s, 'send', e.code, e.retryAfter);
    case 'tick': {
      if (!s.retry) return out(s);
      const seconds = s.retry.seconds - 1;
      if (seconds > 0) return out({ ...s, retry: { ...s.retry, seconds } });
      return retryNow(s);
    }
    case 'retryNow':
      if (s.phase === 'offline') return out({ ...s, phase: 'loading' }, { type: 'load' });
      return retryNow(s);
    case 'changeVote':
      if (s.phase !== 'cast') return out(s);
      return out({ ...s, phase: 'ready', cred: 'prepared', revoting: true, answers: null, stage: null, notice: null, already: false });
    case 'keepVote':
      if (s.phase !== 'ready' || !s.revoting) return out(s);
      return out({ ...s, phase: 'cast', revoting: false, answers: null });
  }
}

// ---- effects -------------------------------------------------------------------------------

export interface Deps {
  api: Pick<Api, 'getPoll' | 'getRoll' | 'join' | 'castBallot' | 'revote'>;
  vault: Vault;
  prover: ProverPort;
  keep: Keep;
  now?: () => Date;
}

export interface Io {
  emit(e: Event): void;
  onPoll?(poll: Poll): void;
}

interface Failure {
  code: FailCode;
  retryAfter?: number;
}

/** Turns anything thrown by the api, the prover or the vault into a code the machine understands. */
export function failureOf(e: unknown): Failure {
  const x = e as { name?: string; code?: string; retryAfterSeconds?: number } | null;
  if (x && (x.name === 'SealedError' || x.name === 'ProverError') && typeof x.code === 'string') {
    return { code: x.code as FailCode, retryAfter: x.retryAfterSeconds };
  }
  if (x && x.name === 'VaultUnavailable') return { code: 'storage' };
  return { code: 'failed' };
}

type Voter = VaultKinds['voter'];

function ensureVoter(deps: Deps, id: string): Voter {
  const existing = deps.vault.get('voter', id);
  if (existing) return existing;
  // Written before any request that uses it, so a crash cannot lose a secret the server has seen.
  const { bkSk, bkPk } = newBallotKey();
  const record = { secret: newVoterSecret(), bk_sk: toB64u(bkSk), bk_pk: toB64u(bkPk) };
  deps.vault.set('voter', id, record);
  return record;
}

/** Steps 1 to 4 of the page load. */
export async function runLoad(deps: Deps, id: string, io: Io & { invite?: string }): Promise<void> {
  let poll: Poll;
  try {
    poll = (await deps.api.getPoll(id)).poll;
  } catch (e) {
    io.emit({ type: 'loadFailed', code: failureOf(e).code });
    return;
  }
  let voter: Voter | undefined;
  try {
    voter = deps.vault.get('voter', id);
  } catch (e) {
    io.emit({ type: 'loadFailed', code: failureOf(e).code });
    return;
  }
  const invite = io.invite ?? deps.keep.getInvite(id);
  if (io.invite) deps.keep.setInvite(id, io.invite);
  io.onPoll?.(poll);
  io.emit({ type: 'loaded', status: poll.status, cast: !!voter?.cast, hasCredential: !!voter?.credential, joined: !!voter?.joined });
  if (voter?.cast || poll.status !== 'open') return;
  if (poll.def.eligibility === 'invite' && !voter?.joined && !invite) {
    io.emit({ type: 'loadFailed', code: 'invite_required' });
    return;
  }
  // The prover (bb.js, the circuit, the reference string) is fetched only when a proof is needed:
  // a returning voter with a stored credential loads none of it (task 9.a).
  if (!voter?.credential) deps.prover.warm().catch(() => undefined);
  await runCredential(deps, id, io, invite, false);
}

/** Join the roll if needed, download the roll, prepare the credential. Reuses whatever the vault holds. */
export async function runCredential(deps: Deps, id: string, io: Io, invite: string | undefined, fresh: boolean): Promise<void> {
  try {
    let voter = ensureVoter(deps, id);
    if (fresh && voter.credential) {
      voter = deps.vault.update('voter', id, (v) => ({ ...v!, credential: undefined }));
    }
    if (voter.credential) {
      io.emit({ type: 'credReady' });
      return;
    }
    if (!voter.joined) {
      const commitment = await deps.prover.commitment(voter.secret);
      try {
        const r = await deps.api.join(id, { commitment, ...(invite ? { invite_token: invite } : {}) });
        voter = deps.vault.update('voter', id, (v) => ({ ...v!, joined: { index: r.index, receipt: r.receipt } }));
      } catch (e) {
        // A commitment the server already holds (the first attempt died after the write) is fine.
        if (failureOf(e).code !== 'duplicate_commitment') throw e;
      }
    }
    io.emit({ type: 'credStep', cred: 'proving' });
    const roll = await deps.api.getRoll(id);
    const credential = await deps.prover.prepareCredential({
      pollId: id,
      secret: voter.secret,
      bkPk: fromB64u(voter.bk_pk),
      commitments: roll.commitments,
    });
    deps.vault.update('voter', id, (v) => ({ ...v!, credential }));
    io.emit({ type: 'credReady' });
  } catch (e) {
    const f = failureOf(e);
    io.emit({ type: 'credFailed', ...f });
  }
}

/** Encrypt, sign and post a ballot (or a revote), then record the receipt. */
export async function runSend(deps: Deps, poll: Poll, answers: Answer[], revoting: boolean, io: Io): Promise<void> {
  const id = poll.poll_id;
  try {
    const voter = deps.vault.get('voter', id);
    const cred = voter?.credential;
    if (!voter || !cred) throw new Error('no credential');
    const ct = seal(encodeAnswers(answers), fromB64u(poll.seal_pk));
    const sig = signBallot(fromB64u(voter.bk_sk), id, ct);
    const res = revoting
      ? await deps.api.revote(id, { nullifier: cred.nullifier, ct: toB64u(ct), sig: toB64u(sig) })
      : await deps.api.castBallot(id, { root: cred.root, nullifier: cred.nullifier, bk_pk: cred.bk_pk, proof: cred.proof, ct: toB64u(ct), sig: toB64u(sig) });
    const at = (deps.now?.() ?? new Date()).toISOString();
    deps.vault.update('voter', id, (v) => ({ ...v!, cast: { receipt: res.receipt, at } }));
    deps.keep.setChoice(id, answers);
    io.emit({ type: 'sent' });
  } catch (e) {
    io.emit({ type: 'sendFailed', ...failureOf(e) });
  }
}

/** unknown_root: forget the credential, fetch the roll again and prove again. */
export function runRefresh(deps: Deps, id: string, io: Io): Promise<void> {
  return runCredential(deps, id, io, deps.keep.getInvite(id), true);
}
