import type { Hono } from 'hono';
import { HttpError } from '../middleware/index.js';
import { SealedError } from '@sealed/protocol/core';
import type { Ctx } from '../context.js';

export const MAX_STREAMS = 2000;
export const HEARTBEAT_MS = 25_000;
export const COALESCE_MS = 1000;

let open = 0;

export function openStreams(): number {
  return open;
}

export function register(app: Hono, ctx: Ctx): void {
  app.get('/api/polls/:id/events', (c) => {
    const id = c.req.param('id');
    if (!ctx.ledger.poll(id)) throw new SealedError('not_found', 'No such poll.');
    if (open >= MAX_STREAMS) {
      throw new HttpError(503, 'unavailable', 'Too many live connections. Try again later.');
    }
    open++;
    const enc = new TextEncoder();
    let cleanup = (): void => {};
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        let done = false;
        let pending: ReturnType<typeof setTimeout> | null = null;
        const send = (text: string): void => {
          if (done) return;
          try {
            controller.enqueue(enc.encode(text));
          } catch {
            cleanup();
          }
        };
        const state = (): void => {
          pending = null;
          const v = ctx.ledger.poll(id);
          if (!v) return;
          // Counts of people, never of options.
          send(`event: state\ndata: ${JSON.stringify({ status: v.status, roll_size: v.rollSize, ballot_count: v.ballotCount })}\n\n`);
        };
        const unsubscribe = ctx.bus.on(id, () => {
          if (done || pending) return;
          // One event per whole second at most, sent on the second boundary (task 9.a): a listener
          // learns that something was appended, not when within the second it arrived.
          pending = setTimeout(state, COALESCE_MS - (Date.now() % COALESCE_MS));
          pending.unref?.();
        });
        const heartbeat = setInterval(() => send(': keepalive\n\n'), HEARTBEAT_MS);
        heartbeat.unref?.();
        cleanup = () => {
          if (done) return;
          done = true;
          open--;
          unsubscribe();
          clearInterval(heartbeat);
          if (pending) clearTimeout(pending);
          try {
            controller.close();
          } catch {
            /* already closed */
          }
        };
        c.req.raw.signal.addEventListener('abort', () => cleanup());
        send('retry: 3000\n\n');
        state();
      },
      cancel() {
        cleanup();
      },
    });
    return new Response(body, {
      headers: { 'content-type': 'text/event-stream; charset=UTF-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' },
    });
  });
}
