import { z } from 'zod';
import { isHourStamp, isMinuteStamp } from './time.js';
import { isPollId } from './ids.js';

// ---- primitives -------------------------------------------------------------------------------

const b64u = (max: number) => z.string().min(1).max(max).regex(/^[A-Za-z0-9_-]+$/, 'base64url without padding');
export const FieldHexSchema = z.string().regex(/^0x[0-9a-f]{64}$/, 'field element');
export const Hex64 = z.string().regex(/^[0-9a-f]{64}$/, 'sha256 hex');
const KeyId = z.string().regex(/^[0-9a-f]{16}$/, 'key id');
const KeyB64 = b64u(128);
const MinuteStamp = z.string().refine(isMinuteStamp, 'YYYY-MM-DDTHH:MMZ');
const HourStamp = z.string().refine(isHourStamp, 'YYYY-MM-DDTHHZ');
const PollIdSchema = z.string().refine(isPollId, 'poll id');
const Count = z.number().int().min(0);

export const LIMITS = {
  questionsMin: 1,
  questionsMax: 10,
  promptMax: 280,
  optionsMin: 2,
  optionsMax: 20,
  optionMax: 120,
  votersMin: 2,
  votersMax: 65536,
  votersDefaultLink: 500,
  invitesMax: 2000,
  entriesPageMax: 500,
} as const;

// ---- poll definition --------------------------------------------------------------------------

export const Question = z
  .strictObject({
    kind: z.enum(['single', 'multi', 'ranked']),
    prompt: z.string().min(1).max(LIMITS.promptMax),
    options: z.array(z.string().min(1).max(LIMITS.optionMax)).min(LIMITS.optionsMin).max(LIMITS.optionsMax),
    max_picks: z.number().int().min(1).optional(),
  })
  .superRefine((q, ctx) => {
    if (q.max_picks !== undefined) {
      if (q.kind !== 'multi') ctx.addIssue({ code: 'custom', path: ['max_picks'], message: 'max_picks only applies to multi questions' });
      else if (q.max_picks > q.options.length) ctx.addIssue({ code: 'custom', path: ['max_picks'], message: 'max_picks exceeds the option count' });
    }
  });
export type Question = z.infer<typeof Question>;

export const PollDef = z
  .strictObject({
    questions: z.array(Question).min(LIMITS.questionsMin).max(LIMITS.questionsMax),
    eligibility: z.enum(['link', 'invite']),
    max_voters: z.number().int().min(LIMITS.votersMin).max(LIMITS.votersMax),
    results: z.enum(['sealed', 'live']),
    unseal: z.enum(['organiser', 'auto']),
    closes: MinuteStamp.optional(),
    revote: z.boolean(),
  })
  .superRefine((d, ctx) => {
    if (d.eligibility === 'invite' && d.max_voters > LIMITS.invitesMax) {
      ctx.addIssue({ code: 'custom', path: ['max_voters'], message: 'invite polls hold at most 2,000 voters' });
    }
  });
export type PollDef = z.infer<typeof PollDef>;

export const PollStatus = z.enum(['open', 'closed', 'unsealed']);
export type PollStatus = z.infer<typeof PollStatus>;

// ---- ballots, checkpoints, receipts -----------------------------------------------------------

export const Ballot = z.strictObject({
  root: FieldHexSchema,
  nullifier: FieldHexSchema,
  bk_pk: KeyB64,
  proof: b64u(60000),
  ct: b64u(24000),
  sig: b64u(128),
});
export type Ballot = z.infer<typeof Ballot>;

export const Revote = z.strictObject({
  nullifier: FieldHexSchema,
  ct: b64u(24000),
  sig: b64u(128),
});
export type Revote = z.infer<typeof Revote>;

export const Checkpoint = z.strictObject({
  poll_id: z.union([PollIdSchema, z.literal('_server')]),
  size: Count,
  head: Hex64,
  at: HourStamp,
  key_id: KeyId,
  sig: b64u(128),
});
export type Checkpoint = z.infer<typeof Checkpoint>;

export const Receipt = z.strictObject({
  poll_id: PollIdSchema,
  seq: Count,
  hash: Hex64,
  checkpoint: Checkpoint,
});
export type Receipt = z.infer<typeof Receipt>;

// ---- tally ------------------------------------------------------------------------------------

export const TallyRound = z.strictObject({
  counts: z.array(Count.nullable()),
  eliminated: Count.nullable(),
  exhausted: Count,
});

export const TallyQuestion = z.strictObject({
  kind: z.enum(['single', 'multi', 'ranked']),
  counts: z.array(Count),
  winner: z.array(Count),
  rounds: z.array(TallyRound).optional(),
});
export type TallyQuestion = z.infer<typeof TallyQuestion>;

export const Tally = z.strictObject({
  roll: Count,
  ballots: Count,
  counted: Count,
  spoiled: Count,
  questions: z.array(TallyQuestion),
});
export type Tally = z.infer<typeof Tally>;

// ---- the log ----------------------------------------------------------------------------------

const Invites = z.array(Hex64).min(1).max(LIMITS.invitesMax);

/** Cross-field rules shared by the creation request and the `poll` log body. */
function checkInvites(
  def: PollDef,
  invites: string[] | undefined,
  ctx: z.RefinementCtx,
): void {
  if (def.eligibility === 'invite') {
    if (!invites) ctx.addIssue({ code: 'custom', path: ['invites'], message: 'invite polls need invite hashes' });
    else {
      if (def.max_voters !== invites.length) ctx.addIssue({ code: 'custom', path: ['def', 'max_voters'], message: 'max_voters must equal the invite count' });
      if (new Set(invites).size !== invites.length) ctx.addIssue({ code: 'custom', path: ['invites'], message: 'invite hashes must be unique' });
    }
  } else if (invites) {
    ctx.addIssue({ code: 'custom', path: ['invites'], message: 'link polls carry no invites' });
  }
}

export const PollBody = z
  .strictObject({
    v: z.literal(1),
    poll_id: PollIdSchema,
    def: PollDef,
    seal_pk: KeyB64,
    admin_hash: Hex64,
    invites: Invites.optional(),
    created: MinuteStamp,
    key_id: KeyId,
    circuit: z.strictObject({
      noir: z.string().min(1).max(64),
      bb: z.string().min(1).max(64),
      bytecode_sha256: Hex64,
      vk_sha256: Hex64,
    }),
  })
  .superRefine((b, ctx) => checkInvites(b.def, b.invites, ctx));

export const JoinBody = z.strictObject({ commitment: FieldHexSchema, invite: Hex64.optional() });
export const CloseBody = z.strictObject({ closed: MinuteStamp, reason: z.enum(['organiser', 'deadline']) });
export const UnsealBody = z.strictObject({ seal_sk: KeyB64 });

const entry = <T extends string, B extends z.ZodType>(type: T, body: B) =>
  z.strictObject({ seq: Count, type: z.literal(type), body, prev: Hex64, hash: Hex64 });

export const LogEntry = z.discriminatedUnion('type', [
  entry('poll', PollBody),
  entry('join', JoinBody),
  entry('ballot', Ballot),
  entry('revote', Revote),
  entry('close', CloseBody),
  entry('unseal', UnsealBody),
  entry('tally', Tally),
]);
export type LogEntry = z.infer<typeof LogEntry>;
export type LogEntryType = LogEntry['type'];

/** The global server log carries `head` entries only and never a poll id or a question. */
export const ServerLogEntry = entry('head', z.strictObject({ poll: Hex64, size: Count, head: Hex64 }));
export type ServerLogEntry = z.infer<typeof ServerLogEntry>;

export const Bundle = z.strictObject({
  format: z.literal('sealed-bundle/v1'),
  poll_id: PollIdSchema,
  entries: z.array(LogEntry).min(1),
  checkpoint: Checkpoint,
  server_key: z.strictObject({ key_id: KeyId, pk: KeyB64 }),
});
export type Bundle = z.infer<typeof Bundle>;

// ---- HTTP bodies (spec section 7) -------------------------------------------------------------

export const CreatePollRequest = z
  .strictObject({
    poll_id: PollIdSchema,
    def: PollDef,
    seal_pk: KeyB64,
    admin_hash: Hex64,
    seal_sk: KeyB64.optional(),
    invites: Invites.optional(),
  })
  .superRefine((r, ctx) => {
    checkInvites(r.def, r.invites, ctx);
    const needsKey = r.def.results === 'live' || r.def.unseal === 'auto';
    if (needsKey && r.seal_sk === undefined) ctx.addIssue({ code: 'custom', path: ['seal_sk'], message: 'seal_sk is required for live results or auto unseal' });
    if (!needsKey && r.seal_sk !== undefined) ctx.addIssue({ code: 'custom', path: ['seal_sk'], message: 'seal_sk is not allowed for this poll' });
  });
export type CreatePollRequest = z.infer<typeof CreatePollRequest>;

export const CreatePollResponse = z.strictObject({ poll_id: PollIdSchema, checkpoint: Checkpoint });
export type CreatePollResponse = z.infer<typeof CreatePollResponse>;

export const GetPollResponse = z.strictObject({
  poll: z.strictObject({
    poll_id: PollIdSchema,
    def: PollDef,
    seal_pk: KeyB64,
    status: PollStatus,
    roll_size: Count,
    ballot_count: Count,
    seal_sk: KeyB64.optional(),
  }),
  checkpoint: Checkpoint,
});
export type GetPollResponse = z.infer<typeof GetPollResponse>;

export const RollResponse = z.strictObject({ commitments: z.array(FieldHexSchema), root: FieldHexSchema });
export type RollResponse = z.infer<typeof RollResponse>;

export const JoinRequest = z.strictObject({ commitment: FieldHexSchema, invite_token: b64u(64).optional() });
export type JoinRequest = z.infer<typeof JoinRequest>;

export const JoinResponse = z.strictObject({ index: Count, receipt: Receipt });
export type JoinResponse = z.infer<typeof JoinResponse>;

export const CastBallotRequest = Ballot;
export type CastBallotRequest = Ballot;

export const CastBallotResponse = z.strictObject({ receipt: Receipt });
export type CastBallotResponse = z.infer<typeof CastBallotResponse>;

export const RevoteRequest = Revote;
export type RevoteRequest = Revote;

export const CloseRequest = z.strictObject({ seal_sk: KeyB64.optional() });
export type CloseRequest = z.infer<typeof CloseRequest>;

export const LifecycleResponse = z.strictObject({ status: PollStatus, checkpoint: Checkpoint });
export type LifecycleResponse = z.infer<typeof LifecycleResponse>;

export const UnsealRequest = z.strictObject({ seal_sk: KeyB64 });
export type UnsealRequest = z.infer<typeof UnsealRequest>;

export const AdminResponse = z.strictObject({
  invites: z.array(z.strictObject({ hash: Hex64, joined: z.boolean() })),
  roll_size: Count,
  ballot_count: Count,
});
export type AdminResponse = z.infer<typeof AdminResponse>;

export const ResultsResponse = z
  .strictObject({
    status: PollStatus,
    ballot_count: Count,
    roll_size: Count,
    tally: Tally.optional(),
    checkpoint: Checkpoint.optional(),
  })
  .superRefine((r, ctx) => {
    if ((r.tally === undefined) !== (r.checkpoint === undefined)) {
      ctx.addIssue({ code: 'custom', path: ['tally'], message: 'tally and checkpoint come together' });
    }
  });
export type ResultsResponse = z.infer<typeof ResultsResponse>;

export const EntriesResponse = z.strictObject({ entries: z.array(LogEntry).max(LIMITS.entriesPageMax), checkpoint: Checkpoint });
export type EntriesResponse = z.infer<typeof EntriesResponse>;

export const ServerEntriesResponse = z.strictObject({
  entries: z.array(ServerLogEntry).max(LIMITS.entriesPageMax),
  checkpoint: Checkpoint,
});
export type ServerEntriesResponse = z.infer<typeof ServerEntriesResponse>;

/** Looser than the rest: the server may add fields to health without breaking clients. */
export const HealthResponse = z.looseObject({ ok: z.boolean(), verifier: z.string(), circuit: z.unknown().optional() });
export type HealthResponse = z.infer<typeof HealthResponse>;

export const ServerKeyResponse = z.strictObject({ key_id: KeyId, pk: KeyB64, alg: z.literal('ed25519') });
export type ServerKeyResponse = z.infer<typeof ServerKeyResponse>;

export const EventsState = z.strictObject({ status: PollStatus, roll_size: Count, ballot_count: Count });
export type EventsState = z.infer<typeof EventsState>;

export const ErrorBody = z.object({ error: z.object({ code: z.string(), message: z.string() }) });
