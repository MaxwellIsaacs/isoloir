// Gate driver for task 5.b. Goes through ctx.ledger and the 4.a test harness (the creating, joining
// and casting routes belong to other tasks), then drives the ballot routes with createApp(ctx).request.
// Run with: npx tsx scripts/5.b-drive.mts
import { toB64u } from '@sealed/protocol/core';
import { newBallotKey, signBallot } from '@sealed/protocol/crypto';
import { createApp } from '../packages/server/src/app.js';
import { closeSharedVerifier, createTestPoll, makeTestCtx, makeVoter } from '../packages/server/src/testing/harness.js';
import { proofLength } from '../packages/server/src/services/ballots/proof-length.js';

function check(ok: boolean, what: string): void {
  if (!ok) {
    process.stderr.write(`5.b driver FAILED: ${what}\n`);
    process.exit(1);
  }
  process.stdout.write(`ok: ${what}\n`);
}

async function main(): Promise<void> {
  const ctx = await makeTestCtx();
  try {
    const app = createApp(ctx);
    const poll = await createTestPoll(ctx);
    const voter = await makeVoter(ctx, poll.pollId);
    await ctx.ledger.append(poll.pollId, 'join', { commitment: voter.commitment }, { join: { commitment: voter.commitment } });
    const roll = await ctx.ledger.roll(poll.pollId);
    const credential = await voter.credential(roll);
    const real = voter.ballot(credential, [0]);
    const url = `/api/polls/${poll.pollId}/ballots`;
    const post = async (body: unknown) => {
      const res = await app.request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      return { status: res.status, json: (await res.json()) as { error?: { code?: string }; receipt?: unknown } };
    };

    // Random bytes of the real proof length, a real ballot key and a signature that verifies.
    const random = new Uint8Array(proofLength());
    for (let i = 0; i < random.length; i++) random[i] = Math.floor(Math.random() * 256);
    const key = newBallotKey();
    const ct = real.ct;
    const sig = signBallot(key.bkSk, poll.pollId, Uint8Array.from(Buffer.from(ct, 'base64url')));
    const garbage = await post({ ...real, bk_pk: toB64u(key.bkPk), sig: toB64u(sig), proof: toB64u(random) });
    check(garbage.status === 400 && garbage.json.error?.code === 'invalid_proof', `garbage proof answers 400 invalid_proof (got ${garbage.status} ${garbage.json.error?.code})`);
    check(ctx.ledger.poll(poll.pollId)?.ballotCount === 0, 'ballotCount is still 0 after the garbage proof');

    const good = await post(real);
    check(good.status === 201 && good.json.receipt !== undefined, `real ballot answers 201 (got ${good.status})`);
    check(ctx.ledger.poll(poll.pollId)?.ballotCount === 1, 'ballotCount is 1 after the real ballot');
  } finally {
    await ctx.dispose();
    await closeSharedVerifier();
  }
}

main().then(
  () => process.exit(0),
  (e) => {
    process.stderr.write(`5.b driver FAILED: ${e instanceof Error ? e.stack : String(e)}\n`);
    process.exit(1);
  },
);
