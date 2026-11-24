import { LIMITS, minuteStamp, newPollId, toB64u, CreatePollRequest, type PollDef } from '@sealed/protocol/core';
import { deriveAdmin, newAdminSecret, newInviteToken } from '@sealed/protocol/crypto';
import { copy } from './copy';
import type { CreateFormState } from './model';

/** Where the randomness comes from. Tests pass a fixed source. */
export interface CreateRandom {
  pollId(): string;
  adminSecret(): Uint8Array;
  inviteToken(): { token: Uint8Array; hash: string };
}

export const systemRandom: CreateRandom = { pollId: newPollId, adminSecret: newAdminSecret, inviteToken: newInviteToken };

/** The form cannot be turned into a poll. The message is meant to be shown as is. */
export class FormProblem extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FormProblem';
  }
}

export interface BuiltRequest {
  request: CreatePollRequest;
  /** base64url. Goes in the manage link fragment and the vault, never in the request. */
  adminSecret: string;
  /** base64url, one per invite, in invite order. */
  inviteTokens: string[];
  /** Private names for the invites, same order, only when the organiser typed some. */
  labels?: string[];
}

export function parseInviteCount(text: string): number | null {
  const t = text.trim();
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t);
  return n >= LIMITS.votersMin && n <= LIMITS.invitesMax ? n : null;
}

/** Local date and time (datetime-local value) to the minute stamp the protocol uses. */
export function closesStamp(local: string, now: Date): string {
  if (!local) throw new FormProblem(copy.errors.needDate);
  const when = new Date(local);
  if (Number.isNaN(when.getTime())) throw new FormProblem(copy.errors.needDate);
  if (when.getTime() <= now.getTime()) throw new FormProblem(copy.errors.pastDate);
  return minuteStamp(when);
}

export function buildCreateRequest(form: CreateFormState, random: CreateRandom = systemRandom, now: Date = new Date()): BuiltRequest {
  const questions = form.questions.map((q, i) => {
    const prompt = q.prompt.trim();
    if (!prompt) throw new FormProblem(i === 0 ? copy.errors.needQuestion : `${copy.questionN(i + 1)}: ${copy.errors.needQuestion}`);
    const options = q.options.map((o) => o.trim()).filter((o) => o !== '');
    if (options.length < LIMITS.optionsMin) throw new FormProblem(copy.errors.needOptions);
    const out: PollDef['questions'][number] = { kind: q.kind, prompt, options };
    if (q.kind === 'multi' && q.maxPicks.trim() !== '') {
      const n = Number(q.maxPicks.trim());
      if (!Number.isInteger(n) || n < 1 || n > options.length) throw new FormProblem(copy.errors.badPicks);
      out.max_picks = n;
    }
    return out;
  });

  const invite = form.eligibility === 'invite';
  let count: number = LIMITS.votersDefaultLink;
  if (invite) {
    const n = parseInviteCount(form.inviteCount);
    if (n === null) throw new FormProblem(copy.errors.badCount);
    count = n;
  }

  const def: PollDef = {
    questions,
    eligibility: form.eligibility,
    max_voters: count,
    results: form.results,
    unseal: form.closing === 'date' && form.autoOpen ? 'auto' : 'organiser',
    revote: form.revote,
  };
  if (form.closing === 'date') def.closes = closesStamp(form.closesLocal, now);

  const pollId = random.pollId();
  const secret = random.adminSecret();
  const admin = deriveAdmin(secret, pollId);
  const needsKey = def.results === 'live' || def.unseal === 'auto';

  const tokens: string[] = [];
  const hashes: string[] = [];
  if (invite) {
    for (let i = 0; i < count; i++) {
      const t = random.inviteToken();
      tokens.push(toB64u(t.token));
      hashes.push(t.hash);
    }
  }

  const candidate: CreatePollRequest = {
    poll_id: pollId,
    def,
    seal_pk: toB64u(admin.sealPk),
    admin_hash: admin.adminHash,
    ...(needsKey ? { seal_sk: toB64u(admin.sealSk) } : {}),
    ...(invite ? { invites: hashes } : {}),
  };
  const checked = CreatePollRequest.safeParse(candidate);
  if (!checked.success) throw new FormProblem(copy.errors.invalid);

  const built: BuiltRequest = { request: checked.data, adminSecret: toB64u(secret), inviteTokens: tokens };
  if (invite) {
    const lines = form.labels.split(/\r\n|\r|\n/).map((l) => l.trim());
    if (lines.some((l) => l !== '')) built.labels = Array.from({ length: count }, (_, i) => lines[i] ?? '');
  }
  return built;
}
