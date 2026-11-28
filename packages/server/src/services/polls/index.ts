import { SealedError, isPollId, parseMinuteStamp, type AdminResponse, type CreatePollRequest, type GetPollResponse, type JoinResponse } from '@sealed/protocol/core';
import type { Ctx } from '../../context.js';
import { checkCommitment, checkCreate, hashInviteToken } from './validate.js';

export { checkCommitment, checkCreate, hashInviteToken } from './validate.js';

const notFound = (): SealedError => new SealedError('not_found', 'No such poll.');

/**
 * The counts of the poll view are quantised to whole seconds (task 9.a): the first read of a poll
 * in a second takes a snapshot and every read until the next second sees that snapshot, so an
 * observer polling the endpoint cannot bin a ballot's arrival more finely than one second (the
 * same step as the event stream). The status is never cached.
 */
export const COUNTS_BIN_MS = 1000;
interface Counts {
  bin: number;
  roll_size: number;
  ballot_count: number;
}
const counts = new Map<string, Counts>();
const COUNTS_MAX = 10000;

export function quantisedCounts(view: { pollId: string; rollSize: number; ballotCount: number }, now = Date.now()): { roll_size: number; ballot_count: number } {
  const bin = Math.floor(now / COUNTS_BIN_MS);
  const have = counts.get(view.pollId);
  if (have && have.bin === bin) return { roll_size: have.roll_size, ballot_count: have.ballot_count };
  if (counts.size >= COUNTS_MAX) {
    for (const [id, c] of counts) if (c.bin !== bin) counts.delete(id);
  }
  const fresh = { bin, roll_size: view.rollSize, ballot_count: view.ballotCount };
  counts.set(view.pollId, fresh);
  return { roll_size: fresh.roll_size, ballot_count: fresh.ballot_count };
}

/** The id format check comes first, then exactly one lookup. */
export function requirePoll(ctx: Ctx, pollId: string) {
  const view = isPollId(pollId) ? ctx.ledger.poll(pollId) : null;
  if (!view) throw notFound();
  return view;
}

export async function createPoll(ctx: Ctx, req: CreatePollRequest) {
  checkCreate(req, ctx.clock());
  const { checkpoint } = await ctx.ledger.createPoll({
    pollId: req.poll_id,
    def: req.def,
    sealPk: req.seal_pk,
    adminHash: req.admin_hash,
    ...(req.seal_sk === undefined ? {} : { sealSk: req.seal_sk }),
    ...(req.invites ? { invites: req.invites } : {}),
  });
  return { poll_id: req.poll_id, checkpoint };
}

export function readPoll(ctx: Ctx, pollId: string): GetPollResponse {
  const view = requirePoll(ctx, pollId);
  const head = ctx.store.getHead(pollId);
  if (!head) throw notFound();
  return {
    poll: {
      poll_id: view.pollId,
      def: view.def,
      seal_pk: view.sealPk,
      status: view.status,
      ...quantisedCounts(view),
      ...(view.sealSk === undefined ? {} : { seal_sk: view.sealSk }),
    },
    checkpoint: head.checkpoint,
  };
}

export async function joinPoll(ctx: Ctx, pollId: string, req: { commitment: string; invite_token?: string | undefined }): Promise<JoinResponse> {
  const view = requirePoll(ctx, pollId);
  checkCommitment(req.commitment);
  if (view.status !== 'open' || (view.closesAt !== undefined && (parseMinuteStamp(view.closesAt)?.getTime() ?? Infinity) <= ctx.clock().getTime())) {
    throw new SealedError('closed', 'This poll is closed.');
  }
  const body: { commitment: string; invite?: string } = { commitment: req.commitment };
  let inviteHash: string | undefined;
  if (view.def.eligibility === 'invite') {
    // An unknown, malformed or missing token all look the same from outside.
    const hash = hashInviteToken(req.invite_token);
    if (hash === null) throw new SealedError('invite_required', 'This poll needs a valid invite.');
    inviteHash = hash;
    body.invite = hash;
  }
  const { receipt } = await ctx.ledger.append(pollId, 'join', body, {
    join: { commitment: req.commitment, ...(inviteHash === undefined ? {} : { inviteHash }) },
  });
  const index = ctx.store.getCommitments(pollId).indexOf(req.commitment);
  return { index, receipt };
}

export function adminView(ctx: Ctx, pollId: string, bearer: string | undefined): AdminResponse {
  const view = requirePoll(ctx, pollId);
  if (!ctx.ledger.isAdmin(pollId, bearer)) throw new SealedError('unauthorized', 'Missing or wrong admin token.');
  return { invites: ctx.store.getInvites(pollId), roll_size: view.rollSize, ballot_count: view.ballotCount };
}

export async function readRoll(ctx: Ctx, pollId: string) {
  requirePoll(ctx, pollId);
  return ctx.ledger.roll(pollId);
}
