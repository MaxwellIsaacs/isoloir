import { describe, expect, it, vi } from 'vitest';
import { SealedError } from '../../../../packages/protocol/src/core/index.js';
import {
  makeCheckpoint,
  makePoll,
  makeReceipt,
  makeResults,
} from '../../../../packages/protocol/src/testing/index.js';
import { createApi } from './api.js';

// `npm test` runs before the build, so the package entry points (which point at dist) do not
// exist yet. Tests read the protocol sources directly, and the module under test gets the
// same source module for '@sealed/protocol/core'.
vi.mock('@sealed/protocol/core', () => import('../../../../packages/protocol/src/core/index.js'));

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

describe('api client', () => {
  it('api client parses success and maps error bodies to SealedError', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    let next: () => Response | Promise<Response> = () => json(makePoll());
    const fake = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return next();
    }) as unknown as typeof fetch;
    const api = createApi('http://x.test/', { fetch: fake });

    const poll = await api.getPoll('0123456789abcdef');
    expect(poll.poll.status).toBe('open');
    expect(calls[0]?.url).toBe('http://x.test/api/polls/0123456789abcdef');

    next = () => json({ status: 'closed', checkpoint: makeCheckpoint() });
    await api.close('0123456789abcdef', 'TOKEN');
    expect(calls[1]?.init?.method).toBe('POST');
    expect((calls[1]?.init?.headers as Record<string, string>).authorization).toBe('Bearer TOKEN');

    next = () => json(makeResults('open'));
    expect((await api.getResults('0123456789abcdef')).status).toBe('open');

    next = () => json({ entries: [], checkpoint: makeCheckpoint() });
    await api.getEntries('0123456789abcdef', { from: 5, limit: 10 });
    expect(calls.at(-1)?.url).toContain('/entries?from=5&limit=10');

    next = () => json({ index: 0, receipt: makeReceipt() }, 201);
    expect((await api.join('0123456789abcdef', { commitment: `0x${'1'.repeat(64)}` })).index).toBe(0);

    next = () => json({ error: { code: 'duplicate_nullifier', message: 'Already voted.' } }, 409);
    const err = await api.getPoll('0123456789abcdef').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SealedError);
    expect((err as SealedError).code).toBe('duplicate_nullifier');
    expect((err as SealedError).status).toBe(409);
    expect((err as SealedError).message).toBe('Already voted.');

    next = () => json({ error: { code: 'rate_limited', message: 'Slow down.' } }, 429, { 'retry-after': '42' });
    const rl = (await api.getPoll('0123456789abcdef').catch((e: unknown) => e)) as SealedError;
    expect(rl.code).toBe('rate_limited');
    expect(rl.retryAfterSeconds).toBe(42);

    next = () => new Response('<html>', { status: 502 });
    expect(((await api.getHealth().catch((e: unknown) => e)) as SealedError).code).toBe('bad_request');

    next = () => json({ nope: true });
    expect(((await api.getPoll('0123456789abcdef').catch((e: unknown) => e)) as SealedError).code).toBe('bad_request');

    next = () => {
      throw new TypeError('Failed to fetch');
    };
    const off = (await api.getPoll('0123456789abcdef').catch((e: unknown) => e)) as SealedError;
    expect(off).toBeInstanceOf(SealedError);
    expect(off.code).toBe('offline');
    expect(off.status).toBeUndefined();
  });

  it('subscribe parses state events and unsubscribes', () => {
    const handlers: Record<string, (e: unknown) => void> = {};
    let closed = false;
    class FakeES {
      constructor(public url: string) {
        FakeES.last = url;
      }
      static last = '';
      addEventListener(name: string, fn: (e: unknown) => void) {
        handlers[name] = fn;
      }
      close() {
        closed = true;
      }
    }
    const api = createApi('', { EventSource: FakeES as unknown as typeof EventSource });
    const seen: unknown[] = [];
    const stop = api.subscribe('0123456789abcdef', (s) => seen.push(s));
    expect(FakeES.last).toBe('/api/polls/0123456789abcdef/events');
    handlers.state?.({ data: JSON.stringify({ status: 'open', roll_size: 2, ballot_count: 1 }) });
    handlers.state?.({ data: 'garbage' });
    handlers.state?.({ data: JSON.stringify({ status: 'weird' }) });
    expect(seen).toEqual([{ status: 'open', roll_size: 2, ballot_count: 1 }]);
    stop();
    expect(closed).toBe(true);
  });
});
