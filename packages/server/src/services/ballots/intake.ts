// Ballot intake (spec 6.6). Every refusal is a SealedError. The ledger is only reached after the
// verifier has answered exactly `true` for this ballot.
import { SealedError, fromB64u, isBelowModulus, minuteStamp, scopeOf } from '@sealed/protocol/core';
import type { Ballot, FieldHex, Receipt } from '@sealed/protocol/core';
import { signalOf, verifyBallotSig } from '@sealed/protocol/crypto';
import { proofLength } from './proof-length.js';
import type { Ctx, PollView } from '../../context.js';

const SEAL_OVERHEAD = 56 + 16;
const CT_MIN = 512 + SEAL_OVERHEAD;
const CT_MAX = 8192 + SEAL_OVERHEAD;

const bad = (message: string): SealedError => new SealedError('bad_request', message);

function decode(value: unknown, field: string, length?: number): Uint8Array {
  if (typeof value !== 'string') throw bad(`${field} is missing.`);
  let bytes: Uint8Array;
  try {
    bytes = fromB64u(value);
  } catch {
    throw bad(`${field} is not base64url.`);
  }
  if (length !== undefined && bytes.length !== length) throw bad(`${field} has the wrong length.`);
  return bytes;
}

function field(value: unknown, name: string): FieldHex {
  if (typeof value !== 'string' || !isBelowModulus(value as FieldHex)) throw bad(`${name} is not a field element.`);
  return value as FieldHex;
}

function checkCt(value: unknown): Uint8Array {
  const ct = decode(value, 'ct');
  if (ct.length < CT_MIN || ct.length > CT_MAX || (ct.length - SEAL_OVERHEAD) % 512 !== 0) throw bad('ct has the wrong size.');
  return ct;
}

function requireOpen(ctx: Ctx, pollId: string): PollView {
  const poll = ctx.ledger.poll(pollId);
  if (!poll) throw new SealedError('not_found', 'No such poll.');
  if (poll.status !== 'open') throw new SealedError('closed', 'This poll is closed.');
  const closes = poll.closesAt ?? poll.def.closes;
  if (closes !== undefined && minuteStamp(ctx.clock()) >= closes) throw new SealedError('closed', 'This poll is closed.');
  return poll;
}

export async function acceptBallot(ctx: Ctx, pollId: string, body: Ballot): Promise<Receipt> {
  // 1. the poll
  requireOpen(ctx, pollId);

  // 2. shapes and sizes
  if (typeof body !== 'object' || body === null) throw bad('The ballot is not an object.');
  const proof = decode(body.proof, 'proof', proofLength());
  const bkPk = decode(body.bk_pk, 'bk_pk', 32);
  const sig = decode(body.sig, 'sig', 64);
  const ct = checkCt(body.ct);
  const root = field(body.root, 'root');
  const nullifier = field(body.nullifier, 'nullifier');

  // 3. the root
  const history = await ctx.ledger.rootHistory(pollId);
  if (!history.has(root)) throw new SealedError('unknown_root', 'This roll root was never current for this poll.');

  // 4. fast duplicate pre-check
  if (ctx.store.hasNullifier(pollId, nullifier)) throw new SealedError('duplicate_nullifier', 'This ballot was already counted.');

  // 5. the ballot signature
  if (!verifyBallotSig(bkPk, pollId, ct, sig)) throw new SealedError('invalid_signature', 'The ballot signature does not verify.');

  // 6. the zero knowledge proof; a throw is "unavailable" and writes nothing
  let verdict: boolean;
  try {
    verdict = await ctx.verifier.verifyCredential({ root, scope: scopeOf(pollId), nullifier, signal: signalOf(bkPk), proof });
  } catch {
    throw new SealedError('verifier_unavailable', 'The proof check is unavailable. Try again shortly.');
  }
  if (verdict !== true) throw new SealedError('invalid_proof', 'The proof does not verify.');

  // 7. append; the database constraint settles races and closing
  const { receipt } = await ctx.ledger.append(pollId, 'ballot', body, { ballot: { nullifier } });
  return receipt;
}

export async function acceptRevote(ctx: Ctx, pollId: string, body: { nullifier: string; ct: string; sig: string }): Promise<Receipt> {
  const poll = requireOpen(ctx, pollId);
  if (!poll.def.revote) throw bad('This poll does not allow changing a vote.');
  const nullifier = field(body.nullifier, 'nullifier');
  const sig = decode(body.sig, 'sig', 64);
  const ct = checkCt(body.ct);

  let bkPk: Uint8Array | null = null;
  for (let from = 0; bkPk === null; ) {
    const page = ctx.store.getEntries(pollId, from, 500);
    if (page.length === 0) break;
    for (const e of page) {
      if (e.type === 'ballot' && e.body.nullifier === nullifier) {
        bkPk = fromB64u(e.body.bk_pk);
        break;
      }
    }
    from += page.length;
  }
  if (!bkPk) throw new SealedError('not_found', 'No ballot with this nullifier exists.');
  if (!verifyBallotSig(bkPk, pollId, ct, sig)) throw new SealedError('invalid_signature', 'The ballot signature does not verify.');

  const { receipt } = await ctx.ledger.append(pollId, 'revote', { nullifier, ct: body.ct, sig: body.sig });
  return receipt;
}
