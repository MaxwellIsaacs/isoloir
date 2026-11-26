// Gate driver for task 5.c. Polls, joins and casting belong to other tasks, so this goes through
// ctx.ledger and the 4.a test harness, then exercises the 5.c routes with createApp(ctx).request.
import { toB64u } from '@sealed/protocol/core';
import { verifyBundle, type Engine } from '@sealed/protocol/bundle';
import { MerkleTree } from '@sealed/zk/node';
import { createApp } from '../packages/server/src/app.js';
import { closeSharedVerifier, createTestPoll, makeTestCtx, makeVoter } from '../packages/server/src/testing/harness.js';

function check(cond: unknown, what: string): asserts cond {
  if (!cond) throw new Error(`5.c drive failed: ${what}`);
}

const ctx = await makeTestCtx();
try {
  const app = createApp(ctx);
  const poll = await createTestPoll(ctx, { results: 'sealed', unseal: 'organiser' });
  const id = poll.pollId;
  for (const pick of [0, 2]) {
    const voter = await makeVoter(ctx, id);
    await ctx.ledger.append(id, 'join', { commitment: voter.commitment }, { join: { commitment: voter.commitment } });
    const cred = await voter.credential(await ctx.ledger.roll(id));
    await ctx.ledger.append(id, 'ballot', voter.ballot(cred, [pick]), { ballot: { nullifier: cred.nullifier } });
  }

  const before = (await (await app.request(`/api/polls/${id}/results`)).json()) as Record<string, unknown>;
  check(!('tally' in before), 'results show a tally before unsealing');
  check(before.ballot_count === 2, 'two ballots expected');

  const closed = await app.request(`/api/polls/${id}/close`, {
    method: 'POST',
    headers: { authorization: `Bearer ${poll.adminToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ seal_sk: toB64u(poll.sealSk) }),
  });
  check(closed.status === 200, `close answered ${closed.status}`);

  const after = (await (await app.request(`/api/polls/${id}/results`)).json()) as { tally?: { counted: number } };
  check(after.tally?.counted === 2, 'results after close do not show counted 2');

  const res = await app.request(`/api/polls/${id}/bundle`);
  check(res.status === 200, 'bundle status');
  const bundle = await res.json();
  const engine: Engine = {
    verifyProof: (proof, pub) => ctx.zk.verify(proof, pub as never),
    rootsOf: async (c) => (await MerkleTree.fromLeaves(ctx.zk, c as never)).roots,
    circuit: ctx.verifier.circuit,
  };
  const report = await verifyBundle(bundle, engine);
  check(report.ok, `verifyBundle: ${JSON.stringify(report.steps.filter((s) => !s.ok))}`);
  console.log('5.c drive ok: counted 2, bundle verifies');
} finally {
  await ctx.dispose();
  await closeSharedVerifier();
}
