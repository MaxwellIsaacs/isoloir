// Driver for gates/5.e.gate.sh: creates a poll through the ledger, then reads it back through the routes.
import type { Checkpoint } from '../packages/protocol/src/core/index.ts';
import { createApp } from '../packages/server/src/app.ts';
import { closeSharedVerifier, createTestPoll, makeTestCtx } from '../packages/server/src/testing/harness.ts';
import { verifyCheckpoint } from '../packages/protocol/src/log/index.ts';

const fail = (m: string): never => {
  console.error(`5.e drive FAILED: ${m}`);
  process.exit(1);
};

const ctx = await makeTestCtx();
try {
  const app = createApp(ctx);
  const { pollId } = await createTestPoll(ctx);

  const r1 = await app.request(`/api/polls/${pollId}/entries`);
  if (r1.status !== 200) fail(`entries status ${r1.status}`);
  const b1 = (await r1.json()) as { entries: { type: string }[]; checkpoint: Checkpoint };
  if (b1.entries.length !== 1 || b1.entries[0]!.type !== 'poll') fail('expected exactly one poll entry');
  if (!verifyCheckpoint(b1.checkpoint, ctx.signer.pk)) fail('checkpoint signature does not verify');

  const r2 = await app.request('/api/log');
  if (r2.status !== 200) fail(`log status ${r2.status}`);
  const text = await r2.text();
  const b2 = JSON.parse(text) as { entries: { type: string }[] };
  if (!b2.entries.some((e) => e.type === 'head')) fail('no head entry in the server log');
  if (text.includes(pollId)) fail('the server log contains the poll id');

  if ((await app.request('/api/polls/0000000000000000/entries')).status !== 404) fail('unknown poll is not 404');
  console.log('5.e drive ok');
} finally {
  await ctx.dispose();
  await closeSharedVerifier();
}
