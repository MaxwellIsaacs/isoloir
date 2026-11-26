import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@sealed/protocol/core', () => import('../../../protocol/src/core/index.js'));
vi.mock('@sealed/protocol/crypto', () => import('../../../protocol/src/crypto/index.js'));
vi.mock('@sealed/protocol/log', () => import('../../../protocol/src/log/index.js'));
vi.mock('@sealed/protocol/testing', () => import('../../../protocol/src/testing/index.js'));
vi.mock('@sealed/zk/node', () => import('../../../zk/src/node.js'));

import { pollIdDigest } from '@sealed/protocol/core';
import type { Checkpoint, LogEntry } from '@sealed/protocol/core';
import { SERVER_LOG_ID, verifyChain, verifyCheckpoint } from '@sealed/protocol/log';
import { makeTally } from '@sealed/protocol/testing';
import { createApp } from '../app.js';
import { closeSharedVerifier, createTestPoll, makeTestCtx, type TestCtx } from '../testing/harness.js';

let ctx: TestCtx;
let app: ReturnType<typeof createApp>;
beforeAll(async () => {
  ctx = await makeTestCtx();
  app = createApp(ctx);
}, 120000);
afterAll(async () => {
  await ctx.dispose();
  await closeSharedVerifier();
});

type Page = { entries: LogEntry[]; checkpoint: Checkpoint };

describe('server log route', () => {
  it('the server log lists head entries for poll, close and tally', async () => {
    const { pollId, def } = await createTestPoll(ctx);
    await ctx.ledger.append(pollId, 'close', { closed: '2026-01-15T10:30Z', reason: 'organiser' }, { status: 'closed' });
    await ctx.ledger.append(pollId, 'tally', makeTally(def, def.questions.map((q) => q.options.map(() => 0))), { status: 'unsealed' });
    const res = await app.request('/api/log');
    expect(res.status).toBe(200);
    const body = (await res.json()) as Page;
    expect(body.entries.length).toBeGreaterThanOrEqual(3);
    for (const e of body.entries) expect(e.type).toBe('head');
    const mine = body.entries.filter((e) => (e.body as unknown as { poll: string }).poll === pollIdDigest(pollId));
    expect(mine).toHaveLength(3);
    expect(verifyChain(body.entries).ok).toBe(true);
    expect(body.checkpoint.poll_id).toBe(SERVER_LOG_ID);
    expect(body.checkpoint.size).toBe(body.entries.length);
    expect(verifyCheckpoint(body.checkpoint, ctx.signer.pk)).toBe(true);
    const etag = res.headers.get('etag')!;
    expect(res.headers.get('cache-control')).toBe('no-cache');
    expect((await app.request('/api/log', { headers: { 'If-None-Match': etag } })).status).toBe(304);
    expect((await app.request('/api/log?limit=0')).status).toBe(400);
  });

  it('the server log response contains no poll id and no question text', async () => {
    const { pollId, def } = await createTestPoll(ctx);
    const res = await app.request('/api/log?limit=500');
    const text = await res.text();
    expect(text).not.toContain(pollId);
    for (const q of def.questions) {
      expect(text).not.toContain(q.prompt);
      for (const o of q.options) expect(text).not.toContain(o);
    }
    expect(text).toContain(pollIdDigest(pollId));
  });
});
