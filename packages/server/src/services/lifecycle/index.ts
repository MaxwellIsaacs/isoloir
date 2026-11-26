// The end of a poll's life: close, unseal, tally. All counting is protocol's computeTally.
import { SealedError, fromB64u, minuteStamp, toB64u, toHex } from '@sealed/protocol/core';
import type { LogEntry, Tally } from '@sealed/protocol/core';
import { sealPkOf } from '@sealed/protocol/crypto';
import type { Ctx, PollView } from '../../context.js';
import { log } from '../../logger.js';

export const SCHEDULER_INTERVAL_MS = 20_000;
const PAGE = 500;

// Loaded on first use: the bundle module is only needed once a tally is computed, and a process
// (or a test) that never tallies does not have to resolve it.
async function computeTally(entries: LogEntry[], sealSk: Uint8Array): Promise<Tally> {
  const mod = await import('@sealed/protocol/bundle');
  return mod.computeTally(entries, sealSk);
}

// One chain of promises per poll, so two close requests never both append.
const chains = new WeakMap<Ctx, Map<string, Promise<unknown>>>();
function locked<T>(ctx: Ctx, pollId: string, fn: () => Promise<T>): Promise<T> {
  let m = chains.get(ctx);
  if (!m) chains.set(ctx, (m = new Map()));
  const map = m;
  const prior = map.get(pollId) ?? Promise.resolve();
  const run = prior.then(fn, fn);
  const tail = run.catch(() => undefined);
  map.set(pollId, tail);
  void tail.then(() => {
    if (map.get(pollId) === tail) map.delete(pollId);
  });
  return run;
}

function viewOf(ctx: Ctx, pollId: string): PollView {
  const v = ctx.ledger.poll(pollId);
  if (!v) throw new SealedError('not_found', 'No such poll.');
  return v;
}

function parseKey(sealSk: string): Uint8Array {
  let raw: Uint8Array;
  try {
    raw = fromB64u(sealSk);
  } catch {
    throw new SealedError('bad_request', 'The seal key is not valid.');
  }
  if (raw.length !== 32) throw new SealedError('bad_request', 'The seal key is not valid.');
  return raw;
}

function checkKey(view: PollView, sealSk: string): Uint8Array {
  const raw = parseKey(sealSk);
  let ok: boolean;
  try {
    ok = toHex(sealPkOf(raw)) === toHex(fromB64u(view.sealPk));
  } catch {
    ok = false;
  }
  if (!ok) throw new SealedError('bad_request', 'This is not the seal key of this poll.');
  return raw;
}

/** The entries a recount needs, in pages. Proofs are not read by the tally, so they are dropped to save memory. */
function countingEntries(ctx: Ctx, pollId: string): LogEntry[] {
  const head = ctx.store.getHead(pollId);
  const out: LogEntry[] = [];
  if (!head) return out;
  for (let from = 0; from < head.size; from += PAGE) {
    for (const e of ctx.store.getEntries(pollId, from, Math.min(PAGE, head.size - from))) {
      if (e.type === 'ballot') out.push({ ...e, body: { ...e.body, proof: '' } });
      else if (e.type === 'poll' || e.type === 'join' || e.type === 'revote') out.push(e);
    }
  }
  return out;
}

/** The tally entry body, if one exists. It is the last entry in every normal log. */
export function tallyOf(ctx: Ctx, pollId: string): Tally | null {
  const head = ctx.store.getHead(pollId);
  if (!head || head.size === 0) return null;
  const last = ctx.store.getEntries(pollId, head.size - 1, 1)[0];
  if (last?.type === 'tally') return last.body as Tally;
  for (let from = 0; from < head.size; from += PAGE) {
    for (const e of ctx.store.getEntries(pollId, from, PAGE)) if (e.type === 'tally') return e.body as Tally;
  }
  return null;
}

const liveCache = new WeakMap<Ctx, Map<string, { size: number; tally: Tally }>>();

/** A tally computed on the fly for a live poll that is still open (its key is public). Not written to the log. */
export async function liveTally(ctx: Ctx, pollId: string): Promise<Tally | null> {
  const view = viewOf(ctx, pollId);
  if (view.sealSk === undefined) return null;
  const head = ctx.store.getHead(pollId);
  if (!head) return null;
  let m = liveCache.get(ctx);
  if (!m) liveCache.set(ctx, (m = new Map()));
  const hit = m.get(pollId);
  if (hit && hit.size === head.size) return hit.tally;
  const tally = await computeTally(countingEntries(ctx, pollId), parseKey(view.sealSk));
  m.set(pollId, { size: head.size, tally });
  if (m.size > 100) m.delete(m.keys().next().value as string);
  return tally;
}

/** Appends the tally if the key is public and none exists. Call with the poll lock held. */
async function ensureTally(ctx: Ctx, pollId: string): Promise<void> {
  const view = viewOf(ctx, pollId);
  if (view.sealSk === undefined || view.status === 'open') return;
  if (tallyOf(ctx, pollId)) return;
  const body = await computeTally(countingEntries(ctx, pollId), parseKey(view.sealSk));
  await ctx.ledger.append(pollId, 'tally', body, view.status === 'closed' ? { status: 'unsealed' } : undefined);
}

async function unsealLocked(ctx: Ctx, pollId: string, sealSk: string): Promise<void> {
  const view = viewOf(ctx, pollId);
  if (view.status === 'open') throw new SealedError('not_closed', 'The poll is still open.');
  const raw = checkKey(view, sealSk);
  if (view.sealSk === undefined) {
    const key = toB64u(raw);
    await ctx.ledger.append(pollId, 'unseal', { seal_sk: key }, { status: 'unsealed', revealSealSk: key });
  }
  await ensureTally(ctx, pollId);
}

export function unsealPoll(ctx: Ctx, pollId: string, sealSk: string): Promise<PollView> {
  return locked(ctx, pollId, async () => {
    viewOf(ctx, pollId);
    await unsealLocked(ctx, pollId, sealSk);
    return viewOf(ctx, pollId);
  });
}

export function closePoll(ctx: Ctx, pollId: string, reason: 'organiser' | 'deadline', sealSk?: string): Promise<PollView> {
  return locked(ctx, pollId, async () => {
    let view = viewOf(ctx, pollId);
    if (sealSk !== undefined) checkKey(view, sealSk); // a wrong key changes nothing
    if (view.status === 'open') {
      await ctx.ledger.append(pollId, 'close', { closed: minuteStamp(ctx.clock()), reason }, { status: 'closed' });
      view = viewOf(ctx, pollId);
    }
    if (view.sealSk !== undefined) {
      await ensureTally(ctx, pollId);
    } else if (sealSk !== undefined) {
      await unsealLocked(ctx, pollId, sealSk);
    } else {
      const escrowed = ctx.store.takeEscrowedSealSk(pollId);
      if (escrowed !== null) await unsealLocked(ctx, pollId, escrowed);
    }
    return viewOf(ctx, pollId);
  });
}

/** Completes the tally of a poll whose key is public. Safe to call at any time. */
export function completeTally(ctx: Ctx, pollId: string): Promise<void> {
  return locked(ctx, pollId, () => ensureTally(ctx, pollId));
}

/** Finishes every poll the process left between unseal and tally. */
export async function repair(ctx: Ctx): Promise<void> {
  for (const id of ctx.store.listPollIds()) {
    const v = ctx.ledger.poll(id);
    if (!v || v.sealSk === undefined || v.status === 'open') continue;
    try {
      await completeTally(ctx, id);
    } catch (e) {
      log.warn('tally repair failed', { name: e instanceof Error ? e.name : 'unknown' });
    }
  }
}

/** One scheduler pass: closes every poll whose deadline has passed. */
export async function tick(ctx: Ctx): Promise<void> {
  for (const id of ctx.store.duePolls(minuteStamp(ctx.clock()))) {
    try {
      await closePoll(ctx, id, 'deadline');
    } catch (e) {
      log.warn('deadline close failed', { name: e instanceof Error ? e.name : 'unknown' });
    }
  }
}

/** Repairs, ticks once, then ticks every 20 seconds until the returned stop() is called. */
export async function start(ctx: Ctx): Promise<() => void> {
  await repair(ctx);
  await tick(ctx);
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    void tick(ctx).finally(() => {
      running = false;
    });
  }, SCHEDULER_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
