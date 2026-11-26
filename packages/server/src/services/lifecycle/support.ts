// Test support for the lifecycle tests: voters join and cast through ctx.ledger (the casting
// route belongs to another task). `real` voters carry a real proof; the others carry a
// placeholder proof, which the tally never reads, so most tests stay fast.
import { scopeOf, toB64u } from '@sealed/protocol/core';
import type { Answer } from '@sealed/protocol/crypto';
import type { Composed } from '../../compose.js';
import { makeVoter, type Credential } from '../../testing/harness.js';

export async function cast(ctx: Composed, pollId: string, answers: Answer[], opts: { real?: boolean } = {}): Promise<{ nullifier: string }> {
  const voter = await makeVoter(ctx, pollId);
  await ctx.ledger.append(pollId, 'join', { commitment: voter.commitment }, { join: { commitment: voter.commitment } });
  const roll = await ctx.ledger.roll(pollId);
  let credential: Credential;
  if (opts.real) {
    credential = await voter.credential(roll);
  } else {
    const scope = scopeOf(pollId);
    const nullifier = await ctx.zk.nullifier(voter.secret, scope);
    credential = { root: roll.root, scope, nullifier, signal: '0x0', bkPk: voter.bkPk, proof: new Uint8Array(16).fill(7) };
  }
  const body = voter.ballot(credential, answers);
  await ctx.ledger.append(pollId, 'ballot', body, { ballot: { nullifier: credential.nullifier } });
  return { nullifier: credential.nullifier };
}

export function entryTypes(ctx: Composed, pollId: string): string[] {
  const head = ctx.store.getHead(pollId);
  return head ? ctx.store.getEntries(pollId, 0, head.size).map((e) => e.type) : [];
}

export function bearer(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
}

export const b64 = toB64u;
