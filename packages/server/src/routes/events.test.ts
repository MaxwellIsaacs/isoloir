import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// `npm test` runs before the build, so the package entry points (which point at dist) do not
// exist yet. The code under test gets the sources of the same modules instead.
vi.mock('@sealed/protocol/core', () => import('../../../protocol/src/core/index.js'));
vi.mock('@sealed/protocol/crypto', () => import('../../../protocol/src/crypto/index.js'));
vi.mock('@sealed/protocol/log', () => import('../../../protocol/src/log/index.js'));
vi.mock('@sealed/protocol/tally', () => import('../../../protocol/src/tally/index.js'));
vi.mock('@sealed/protocol/bundle', () => import('../../../protocol/src/bundle/index.js'));
vi.mock('@sealed/protocol/testing', () => import('../../../protocol/src/testing/index.js'));
vi.mock('@sealed/zk/node', () => import('../../../zk/src/node.js'));

import { createApp } from '../app.js';
import { closeSharedVerifier, createTestPoll, makeTestCtx, type TestCtx } from '../testing/harness.js';
import { cast } from '../services/lifecycle/support.js';
import { MAX_STREAMS, openStreams } from './events.js';

let ctx: TestCtx;
beforeAll(async () => {
  ctx = await makeTestCtx();
}, 120000);
afterAll(async () => {
  await ctx.dispose();
  await closeSharedVerifier();
});

type State = { status: string; roll_size: number; ballot_count: number };

describe('GET /api/polls/:id/events', () => {
  it('events send state on connect and after a ballot, and never include option counts', async () => {
    const p = await createTestPoll(ctx, { results: 'live' });
    const res = await createApp(ctx).request(`/api/polls/${p.pollId}/events`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let text = '';
    const pump = (async () => {
      for (;;) {
        const r = await reader.read();
        if (r.done) return;
        text += dec.decode(r.value);
      }
    })();
    const waitFor = async (n: number) => {
      const end = Date.now() + 5000;
      while ((text.match(/event: state/g) ?? []).length < n && Date.now() < end) await new Promise((r) => setTimeout(r, 25));
    };
    await waitFor(1);
    expect(text).toContain('event: state\ndata: {"status":"open","roll_size":0,"ballot_count":0}');
    await cast(ctx, p.pollId, [1]);
    await waitFor(2);
    const states = [...text.matchAll(/event: state\ndata: (.*)\n/g)].map((m) => JSON.parse(m[1]!) as State);
    expect(states.at(-1)).toEqual({ status: 'open', roll_size: 1, ballot_count: 1 });
    // Many emits inside one second are coalesced into at most one event.
    const seen = states.length;
    for (let i = 0; i < 20; i++) ctx.bus.emit(p.pollId);
    await new Promise((r) => setTimeout(r, 1300));
    expect((text.match(/event: state/g) ?? []).length - seen).toBeLessThanOrEqual(2);
    expect(text).not.toContain('counts');
    await reader.cancel();
    await pump;
    expect(openStreams()).toBe(0);
  });

  it('the stream limit is enforced', async () => {
    const p = await createTestPoll(ctx);
    const app = createApp(ctx);
    process.env.SEALED_LIMIT_READ = '1000000'; // 2,000 reads in a second would hit the read limit first
    const open: Response[] = [];
    try {
      for (let i = 0; i < MAX_STREAMS; i++) {
        const res = await app.request(`/api/polls/${p.pollId}/events`);
        expect(res.status).toBe(200);
        open.push(res);
      }
      expect(openStreams()).toBe(MAX_STREAMS);
      const over = await app.request(`/api/polls/${p.pollId}/events`);
      expect(over.status).toBe(503);
      // A stream that goes away frees its place.
      await open.pop()!.body!.cancel();
      expect((await app.request(`/api/polls/${p.pollId}/events`)).status).toBe(200);
    } finally {
      delete process.env.SEALED_LIMIT_READ;
      await Promise.all(open.map((r) => r.body!.cancel().catch(() => undefined)));
    }
  }, 120000);
});
