import type { Hono } from 'hono';
import { SealedError, toB64u } from '@sealed/protocol/core';
import type { Ctx } from '../context.js';
import { completeTally, liveTally, tallyOf } from '../services/lifecycle/index.js';

const PAGE = 500;

function notFound(): SealedError {
  return new SealedError('not_found', 'No such poll.');
}

export function register(app: Hono, ctx: Ctx): void {
  app.get('/api/polls/:id/results', async (c) => {
    const id = c.req.param('id');
    let view = ctx.ledger.poll(id);
    if (!view) throw notFound();
    const base = { status: view.status, ballot_count: view.ballotCount, roll_size: view.rollSize };
    // Nothing below this line is derived from a ciphertext unless the seal key is already public.
    if (view.sealSk === undefined) return c.json(base);
    if (view.status !== 'open' && !tallyOf(ctx, id)) {
      await completeTally(ctx, id);
      view = ctx.ledger.poll(id) ?? view;
    }
    const tally = view.status === 'open' ? await liveTally(ctx, id) : tallyOf(ctx, id);
    const head = ctx.store.getHead(id);
    if (!tally || !head) return c.json({ ...base, status: view.status });
    return c.json({ status: view.status, ballot_count: view.ballotCount, roll_size: view.rollSize, tally, checkpoint: head.checkpoint });
  });

  app.get('/api/polls/:id/bundle', async (c) => {
    const id = c.req.param('id');
    if (!ctx.ledger.poll(id)) throw notFound();
    const head = ctx.store.getHead(id);
    if (!head) throw notFound();
    const size = head.size;
    const { buildBundle } = await import('@sealed/protocol/bundle');
    const frame = buildBundle(id, [], head.checkpoint, { key_id: ctx.signer.keyId, pk: toB64u(ctx.signer.pk) });
    const enc = new TextEncoder();
    const j = JSON.stringify;
    let next = 0;
    let started = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (!started) {
          started = true;
          controller.enqueue(enc.encode(`{"format":${j(frame.format)},"poll_id":${j(frame.poll_id)},"entries":[`));
        }
        if (next < size) {
          const rows = ctx.store.getEntries(id, next, Math.min(PAGE, size - next));
          if (rows.length === 0) throw new Error('the log ended early');
          controller.enqueue(enc.encode((next > 0 ? ',' : '') + rows.map((e) => j(e)).join(',')));
          next += rows.length;
          return;
        }
        controller.enqueue(enc.encode(`],"checkpoint":${j(frame.checkpoint)},"server_key":${j(frame.server_key)}}`));
        controller.close();
      },
    });
    return new Response(body, {
      headers: {
        'content-type': 'application/json; charset=UTF-8',
        'content-disposition': `attachment; filename="sealed-${id.replace(/[^A-Za-z0-9_-]/g, '')}.json"`,
        'cache-control': 'no-store',
      },
    });
  });
}
