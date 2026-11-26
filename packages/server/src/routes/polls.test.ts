import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// `npm test` runs before the build: map the package entry points to their sources.
vi.mock('@sealed/protocol/core', () => import('../../../protocol/src/core/index.js'));
vi.mock('@sealed/protocol/crypto', () => import('../../../protocol/src/crypto/index.js'));
vi.mock('@sealed/protocol/log', () => import('../../../protocol/src/log/index.js'));
vi.mock('@sealed/protocol/testing', () => import('../../../protocol/src/testing/index.js'));
vi.mock('@sealed/zk/node', () => import('../../../zk/src/node.js'));

import { randomBytes } from 'node:crypto';
import { BN254_R, newPollId, toB64u, type PollDef, type Receipt } from '@sealed/protocol/core';
import { deriveAdmin, newAdminSecret, newInviteToken } from '@sealed/protocol/crypto';
import { checkReceipt, verifyCheckpoint } from '@sealed/protocol/log';
import { makePollDef } from '@sealed/protocol/testing';
import { createApp } from '../app.js';
import { closeSharedVerifier, makeTestCtx } from '../testing/harness.js';

process.env.SEALED_TRUST_PROXY = '1';
const ENV = { ...process.env };
beforeAll(() => {
  process.env.SEALED_LIMIT_CREATE = '100000';
  process.env.SEALED_LIMIT_JOIN = '1000000';
  process.env.SEALED_LIMIT_JOIN_PER_POLL = '1000000';
  process.env.SEALED_LIMIT_ADMIN = '1000000';
  process.env.SEALED_LIMIT_READ = '1000000';
});
afterAll(async () => {
  for (const k of ['SEALED_LIMIT_CREATE', 'SEALED_LIMIT_JOIN', 'SEALED_LIMIT_JOIN_PER_POLL', 'SEALED_LIMIT_ADMIN', 'SEALED_LIMIT_READ']) {
    if (ENV[k] === undefined) delete process.env[k];
    else process.env[k] = ENV[k];
  }
  await closeSharedVerifier();
});

const JSON_HDR = { 'content-type': 'application/json' };
let xff = 0;
const freshClient = () => ({ ...JSON_HDR, 'x-forwarded-for': `10.1.${Math.floor(++xff / 250)}.${xff % 250}` });

function randomField(): string {
  return '0x00' + randomBytes(31).toString('hex');
}

function makeBody(overrides: Partial<PollDef> = {}, extra: Record<string, unknown> = {}) {
  const pollId = newPollId();
  const admin = deriveAdmin(newAdminSecret(), pollId);
  const def = makePollDef(overrides);
  const needsKey = def.results === 'live' || def.unseal === 'auto';
  const body = {
    poll_id: pollId,
    def,
    seal_pk: toB64u(admin.sealPk),
    admin_hash: admin.adminHash,
    ...(needsKey ? { seal_sk: toB64u(admin.sealSk) } : {}),
    ...extra,
  };
  return { body, admin, pollId };
}

async function setup() {
  const ctx = await makeTestCtx();
  const app = createApp(ctx);
  const post = (path: string, body: unknown, headers: Record<string, string> = freshClient()) =>
    app.request(path, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) });
  const create = (b: Record<string, unknown>) => post('/api/polls', b);
  return { ctx, app, post, create };
}

async function withApp(fn: (s: Awaited<ReturnType<typeof setup>>) => Promise<void>): Promise<void> {
  const s = await setup();
  try {
    await fn(s);
  } finally {
    await s.ctx.dispose();
  }
}

type Err = { error: { code: string } };

describe('POST /api/polls', () => {
  it('a default poll is created and entry 0 carries the definition, seal key, admin hash and circuit hashes', () =>
    withApp(async ({ ctx, create }) => {
      const { body, admin, pollId } = makeBody();
      const res = await create(body);
      expect(res.status).toBe(201);
      const out = (await res.json()) as { poll_id: string; checkpoint: { size: number; poll_id: string } };
      expect(out.poll_id).toBe(pollId);
      expect(out.checkpoint).toMatchObject({ size: 1, poll_id: pollId });
      const e0 = ctx.store.getEntries(pollId, 0, 5)[0]!;
      expect(e0.seq).toBe(0);
      expect(e0.type).toBe('poll');
      const b = e0.body as { def: unknown; seal_pk: string; admin_hash: string; circuit: unknown };
      expect(b.def).toEqual(body.def);
      expect(b.seal_pk).toBe(body.seal_pk);
      expect(b.admin_hash).toBe(admin.adminHash);
      expect(b.circuit).toEqual({
        noir: ctx.verifier.circuit.noir,
        bb: ctx.verifier.circuit.bb,
        bytecode_sha256: ctx.verifier.circuit.bytecode_sha256,
        vk_sha256: ctx.verifier.circuit.vk_sha256,
      });
    }));

  it('create rejects every out of limit definition with bad_request', () =>
    withApp(async ({ ctx, create }) => {
      const q = (o: Record<string, unknown> = {}) => ({ kind: 'single', prompt: 'p', options: ['a', 'b'], ...o });
      const now = ctx.clock().getTime();
      const stamp = (ms: number) => new Date(now + ms).toISOString().slice(0, 16) + 'Z';
      const invites = (n: number) => Array.from({ length: n }, () => newInviteToken().hash);
      const table: [string, Partial<PollDef> | Record<string, unknown>, Record<string, unknown>?][] = [
        ['no questions', { questions: [] }],
        ['eleven questions', { questions: Array.from({ length: 11 }, () => q()) }],
        ['empty prompt', { questions: [q({ prompt: '' })] }],
        ['281 character prompt', { questions: [q({ prompt: 'x'.repeat(281) })] }],
        ['one option', { questions: [q({ options: ['a'] })] }],
        ['21 options', { questions: [q({ options: Array.from({ length: 21 }, (_, i) => 'o' + i) })] }],
        ['121 character option', { questions: [q({ options: ['a', 'x'.repeat(121)] })] }],
        ['max_voters 1', { max_voters: 1 }],
        ['max_voters 65537', { max_voters: 65537 }],
        ['max_voters fractional', { max_voters: 2.5 }],
        ['unknown eligibility', { eligibility: 'open' }],
        ['invite poll over 2000', { eligibility: 'invite', max_voters: 2001 }],
        ['closes in the past', { closes: stamp(-3_600_000) }],
        ['closes in 30 seconds', { closes: stamp(30_000) }],
        ['closes in 367 days', { closes: stamp(367 * 86_400_000) }],
        ['closes malformed', { closes: 'tomorrow' }],
        ['invite poll without invites', { eligibility: 'invite', max_voters: 3 }],
        ['invite count differs from max_voters', { eligibility: 'invite', max_voters: 3 }, { invites: invites(2) }],
        ['duplicate invite hashes', { eligibility: 'invite', max_voters: 2 }, (() => { const h = newInviteToken().hash; return { invites: [h, h] }; })()],
        ['invites on a link poll', {}, { invites: invites(500) }],
        ['invite hash not hex', { eligibility: 'invite', max_voters: 2 }, { invites: ['zz', 'yy'] }],
        ['admin_hash short', {}, { admin_hash: 'abc' }],
        ['seal_pk wrong length', {}, { seal_pk: toB64u(randomBytes(31)) }],
        ['poll id malformed', {}, { poll_id: 'ABC' }],
        ['unknown field', {}, { extra: 1 }],
      ];
      for (const [name, defPatch, extra] of table) {
        const isDef = !['admin_hash short', 'seal_pk wrong length', 'poll id malformed', 'unknown field', 'invites on a link poll'].includes(name);
        const { body } = makeBody(isDef ? (defPatch as Partial<PollDef>) : {}, extra ?? {});
        const res = await create(body);
        expect(res.status, name).toBe(400);
        expect(((await res.json()) as Err).error.code, name).toBe('bad_request');
      }
      // The table must not hide a poll that was stored anyway.
      expect(ctx.store.listPollIds().length).toBe(0);
    }));

  it('seal_sk is required for live and automatic polls, refused otherwise, and must match seal_pk', () =>
    withApp(async ({ create }) => {
      for (const patch of [{ results: 'live' as const }, { unseal: 'auto' as const }]) {
        const { body } = makeBody(patch);
        const { seal_sk: _drop, ...without } = body as Record<string, unknown>;
        expect((await create(without)).status).toBe(400);
        expect((await create(body)).status).toBe(201);
        const other = deriveAdmin(newAdminSecret(), newPollId());
        const { body: mismatch } = makeBody(patch);
        expect((await create({ ...mismatch, seal_sk: toB64u(other.sealSk) })).status).toBe(400);
      }
      const { body: plain } = makeBody();
      const admin = deriveAdmin(newAdminSecret(), newPollId());
      expect((await create({ ...plain, seal_sk: toB64u(admin.sealSk) })).status).toBe(400);
      expect((await create(plain)).status).toBe(201);
    }));

  it('a live poll has its unseal entry at seq 1 and get poll returns the public seal key', () =>
    withApp(async ({ ctx, app, create }) => {
      const { body, pollId } = makeBody({ results: 'live' });
      expect((await create(body)).status).toBe(201);
      const e1 = ctx.store.getEntries(pollId, 1, 1)[0]!;
      expect(e1.type).toBe('unseal');
      const got = (await (await app.request(`/api/polls/${pollId}`)).json()) as { poll: { seal_sk?: string; status: string } };
      expect(got.poll.seal_sk).toBe(body.seal_sk);
      expect(got.poll.status).toBe('open');
      // An automatic poll keeps its key private until it is unsealed.
      const auto = makeBody({ unseal: 'auto' });
      await create(auto.body);
      const hidden = (await (await app.request(`/api/polls/${auto.pollId}`)).json()) as { poll: Record<string, unknown> };
      expect('seal_sk' in hidden.poll).toBe(false);
    }));

  it('get poll never returns admin_hash, invite hashes or an escrowed key', () =>
    withApp(async ({ app, create }) => {
      const hashes = Array.from({ length: 3 }, () => newInviteToken().hash);
      const { body, admin, pollId } = makeBody({ eligibility: 'invite', max_voters: 3, unseal: 'auto' }, { invites: hashes });
      expect((await create(body)).status).toBe(201);
      const res = await app.request(`/api/polls/${pollId}`);
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).not.toContain('admin_hash');
      expect(text).not.toContain(admin.adminHash);
      expect(text).not.toContain('invites');
      for (const h of hashes) expect(text).not.toContain(h);
      expect(text).not.toContain(body.seal_sk as string);
      expect(text).not.toContain('seal_sk');
    }));

  it('a duplicate poll id is refused', () =>
    withApp(async ({ create }) => {
      const { body } = makeBody();
      expect((await create(body)).status).toBe(201);
      const again = await create(body);
      expect(again.status).toBe(409);
      expect(((await again.json()) as Err).error.code).toBe('poll_exists');
    }));

  it('an unknown poll is not_found on every route', () =>
    withApp(async ({ app, post }) => {
      const id = newPollId();
      for (const id2 of [id, 'short']) {
        for (const [m, p] of [['GET', ''], ['GET', '/roll'], ['GET', '/admin'], ['POST', '/join']] as const) {
          const res = m === 'GET' ? await app.request(`/api/polls/${id2}${p}`) : await post(`/api/polls/${id2}${p}`, { commitment: randomField() });
          expect(res.status, m + p).toBe(404);
          expect(((await res.json()) as Err).error.code).toBe('not_found');
        }
      }
    }));
});

async function joined(s: Awaited<ReturnType<typeof setup>>, overrides: Partial<PollDef> = {}, extra: Record<string, unknown> = {}) {
  const made = makeBody(overrides, extra);
  expect((await s.create(made.body)).status).toBe(201);
  return made;
}

describe('POST /api/polls/:id/join', () => {
  it('join appends a join entry and returns a receipt that verifies under the server key', () =>
    withApp(async (s) => {
      const { pollId } = await joined(s);
      const commitment = randomField();
      const res = await s.post(`/api/polls/${pollId}/join`, { commitment });
      expect(res.status).toBe(201);
      const out = (await res.json()) as { index: number; receipt: Receipt };
      expect(out.index).toBe(0);
      expect(out.receipt.poll_id).toBe(pollId);
      const entries = s.ctx.store.getEntries(pollId, 0, 10);
      expect(entries[out.receipt.seq]).toMatchObject({ type: 'join', body: { commitment } });
      const head = s.ctx.store.getHead(pollId)!;
      expect(verifyCheckpoint(out.receipt.checkpoint, s.ctx.signer.pk)).toBe(true);
      expect(checkReceipt(out.receipt, entries, head.checkpoint, s.ctx.signer.pk)).toEqual({ ok: true });
      const second = (await (await s.post(`/api/polls/${pollId}/join`, { commitment: randomField() })).json()) as { index: number };
      expect(second.index).toBe(1);
    }));

  it('a repeated join with the same commitment is duplicate_commitment', () =>
    withApp(async (s) => {
      const { pollId } = await joined(s);
      const commitment = randomField();
      expect((await s.post(`/api/polls/${pollId}/join`, { commitment })).status).toBe(201);
      const again = await s.post(`/api/polls/${pollId}/join`, { commitment });
      expect(again.status).toBe(409);
      expect(((await again.json()) as Err).error.code).toBe('duplicate_commitment');
    }));

  it('joining a full roll is refused', () =>
    withApp(async (s) => {
      const { pollId } = await joined(s, { max_voters: 2 });
      for (let i = 0; i < 2; i++) expect((await s.post(`/api/polls/${pollId}/join`, { commitment: randomField() })).status).toBe(201);
      const res = await s.post(`/api/polls/${pollId}/join`, { commitment: randomField() });
      expect(res.status).toBe(409);
      expect(((await res.json()) as Err).error.code).toBe('roll_full');
    }));

  it('a commitment at or above the modulus, or zero, is refused', () =>
    withApp(async (s) => {
      const { pollId } = await joined(s);
      const hex = (n: bigint) => '0x' + n.toString(16).padStart(64, '0');
      for (const c of [hex(0n), hex(BN254_R), hex(BN254_R + 1n), '0x' + 'f'.repeat(64), 'nope', '0x12']) {
        const res = await s.post(`/api/polls/${pollId}/join`, { commitment: c });
        expect(res.status, c).toBe(400);
        expect(((await res.json()) as Err).error.code).toBe('bad_request');
      }
      expect((await s.post(`/api/polls/${pollId}/join`, { commitment: hex(BN254_R - 1n) })).status).toBe(201);
      expect(s.ctx.ledger.poll(pollId)!.rollSize).toBe(1);
    }));

  it('invite poll: a valid token joins once, the second use is invite_used, an unknown token is invite_required', () =>
    withApp(async (s) => {
      const a = newInviteToken();
      const b = newInviteToken();
      const { pollId } = await joined(s, { eligibility: 'invite', max_voters: 2 }, { invites: [a.hash, b.hash] });
      const join = (token?: string) => s.post(`/api/polls/${pollId}/join`, { commitment: randomField(), ...(token ? { invite_token: token } : {}) });
      const code = async (r: Response) => ((await r.json()) as Err).error.code;
      const missing = await join();
      expect(missing.status).toBe(403);
      expect(await code(missing)).toBe('invite_required');
      const unknown = await join(toB64u(randomBytes(16)));
      expect(unknown.status).toBe(403);
      expect(await code(unknown)).toBe('invite_required');
      const bad = await join('***');
      expect(bad.status).toBe(400);
      expect((await join(toB64u(a.token))).status).toBe(201);
      const used = await join(toB64u(a.token));
      expect(used.status).toBe(409);
      expect(await code(used)).toBe('invite_used');
      expect(s.ctx.ledger.poll(pollId)!.rollSize).toBe(1);
      expect((await join(toB64u(b.token))).status).toBe(201);
    }));

  it('invite tokens are 128 bits: 10000 guesses of 16 random bytes never join', () =>
    withApp(async (s) => {
      const real = newInviteToken();
      const { pollId } = await joined(s, { eligibility: 'invite', max_voters: 2 }, { invites: [real.hash, newInviteToken().hash] });
      const headers = freshClient();
      const guesses = 10_000;
      let joinedCount = 0;
      for (let i = 0; i < guesses; i += 100) {
        const batch = await Promise.all(
          Array.from({ length: 100 }, () =>
            s.app.request(`/api/polls/${pollId}/join`, {
              method: 'POST',
              headers,
              body: JSON.stringify({ commitment: randomField(), invite_token: toB64u(randomBytes(16)) }),
            }),
          ),
        );
        for (const r of batch) if (r.status === 201) joinedCount++;
      }
      expect(joinedCount).toBe(0);
      expect(s.ctx.ledger.poll(pollId)!.rollSize).toBe(0);
    }), 300_000);

  it('eleven joins to one poll from one client within an hour hit the per poll limit', () =>
    withApp(async (s) => {
      const { pollId } = await joined(s);
      const saved = process.env.SEALED_LIMIT_JOIN_PER_POLL;
      process.env.SEALED_LIMIT_JOIN_PER_POLL = '10';
      try {
        const headers = freshClient();
        const codes: number[] = [];
        for (let i = 0; i < 11; i++) codes.push((await s.post(`/api/polls/${pollId}/join`, { commitment: randomField() }, headers)).status);
        expect(codes.slice(0, 10)).toEqual(Array(10).fill(201));
        expect(codes[10]).toBe(429);
        // Another client is not affected.
        expect((await s.post(`/api/polls/${pollId}/join`, { commitment: randomField() })).status).toBe(201);
      } finally {
        process.env.SEALED_LIMIT_JOIN_PER_POLL = saved;
      }
    }));

  it('joining a closed poll is refused with closed', () =>
    withApp(async (s) => {
      const { pollId } = await joined(s);
      await s.ctx.ledger.append(pollId, 'close', { closed: '2026-01-15T10:30Z', reason: 'organiser' }, { status: 'closed' });
      const res = await s.post(`/api/polls/${pollId}/join`, { commitment: randomField() });
      expect(res.status).toBe(410);
      expect(((await res.json()) as Err).error.code).toBe('closed');
      // A deadline that has passed closes the roll too, even before the close entry exists.
      const ahead = new Date(s.ctx.clock().getTime() + 5 * 60_000).toISOString().slice(0, 16) + 'Z';
      const timed = await joined(s, { closes: ahead });
      expect((await s.post(`/api/polls/${timed.pollId}/join`, { commitment: randomField() })).status).toBe(201);
      s.ctx.testClock.advance(10 * 60_000);
      expect((await s.post(`/api/polls/${timed.pollId}/join`, { commitment: randomField() })).status).toBe(410);
    }));

  it('concurrent joins get distinct consecutive indexes', () =>
    withApp(async (s) => {
      const { pollId } = await joined(s);
      const results = await Promise.all(
        Array.from({ length: 50 }, () => s.post(`/api/polls/${pollId}/join`, { commitment: randomField() }, freshClient())),
      );
      expect(results.map((r) => r.status)).toEqual(Array(50).fill(201));
      const indexes = (await Promise.all(results.map((r) => r.json()))).map((j) => (j as { index: number }).index).sort((x, y) => x - y);
      expect(indexes).toEqual(Array.from({ length: 50 }, (_, i) => i));
    }), 300_000);
});

describe('GET /api/polls/:id/admin', () => {
  it('admin needs the right bearer token and reports joined invites', () =>
    withApp(async (s) => {
      const a = newInviteToken();
      const b = newInviteToken();
      const made = await joined(s, { eligibility: 'invite', max_voters: 2 }, { invites: [a.hash, b.hash] });
      const { pollId, admin } = made;
      await s.post(`/api/polls/${pollId}/join`, { commitment: randomField(), invite_token: toB64u(a.token) });
      const token = toB64u(admin.adminToken);
      const get = (auth?: string) => s.app.request(`/api/polls/${pollId}/admin`, { headers: auth ? { authorization: auth } : {} });
      expect((await get()).status).toBe(401);
      expect((await get('Bearer ' + toB64u(randomBytes(32)))).status).toBe(401);
      expect((await get('Bearer')).status).toBe(401);
      expect((await get(token)).status).toBe(401);
      const ok = await get('Bearer ' + token);
      expect(ok.status).toBe(200);
      const out = (await ok.json()) as { invites: { hash: string; joined: boolean }[]; roll_size: number; ballot_count: number };
      expect(out.roll_size).toBe(1);
      expect(out.ballot_count).toBe(0);
      expect(out.invites.find((i) => i.hash === a.hash)?.joined).toBe(true);
      expect(out.invites.find((i) => i.hash === b.hash)?.joined).toBe(false);
    }));
});
