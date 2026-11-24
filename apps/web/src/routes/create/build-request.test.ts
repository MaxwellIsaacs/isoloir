import { describe, expect, it, vi } from 'vitest';
import { CreatePollRequest, fromB64u, seededBytes } from './test-support';
import { buildCreateRequest, type CreateRandom } from './build-request';
import { emptyForm, type CreateFormState } from './model';
import { sha256, toHex } from '../../../../../packages/protocol/src/core/index.js';

vi.mock('@sealed/protocol/core', () => import('../../../../../packages/protocol/src/core/index.js'));
vi.mock('@sealed/protocol/crypto', () => import('../../../../../packages/protocol/src/crypto/index.js'));

function fixedRandom(): CreateRandom {
  let n = 0;
  return {
    pollId: () => '0123456789abcdef',
    adminSecret: () => seededBytes(32, 1),
    inviteToken: () => {
      const token = seededBytes(16, 100 + n++);
      return { token, hash: toHex(sha256(token)) };
    },
  };
}

function filled(over: Partial<CreateFormState> = {}): CreateFormState {
  const f = emptyForm();
  f.questions[0] = { kind: 'single', prompt: 'Lunch?', options: ['Pizza', 'Ramen', ''], maxPicks: '' };
  return { ...f, ...over };
}

const NOW = new Date('2030-01-01T10:00:00Z');

describe('buildCreateRequest', () => {
  it('buildCreateRequest produces a schema valid default poll', () => {
    const { request, inviteTokens } = buildCreateRequest(filled(), fixedRandom(), NOW);
    expect(CreatePollRequest.safeParse(request).success).toBe(true);
    expect(request.def.questions).toEqual([{ kind: 'single', prompt: 'Lunch?', options: ['Pizza', 'Ramen'] }]);
    expect(request.def).toMatchObject({ eligibility: 'link', results: 'sealed', unseal: 'organiser', revote: false });
    expect(request.def.closes).toBeUndefined();
    expect(request.invites).toBeUndefined();
    expect(inviteTokens).toEqual([]);
  });

  it('buildCreateRequest sends seal_sk only for live results or automatic opening', () => {
    const base = buildCreateRequest(filled(), fixedRandom(), NOW).request;
    expect(base.seal_sk).toBeUndefined();
    expect('seal_sk' in base).toBe(false);

    const live = buildCreateRequest(filled({ results: 'live' }), fixedRandom(), NOW).request;
    expect(live.seal_sk).toBeTypeOf('string');
    expect(CreatePollRequest.safeParse(live).success).toBe(true);

    const auto = buildCreateRequest(filled({ closing: 'date', closesLocal: '2031-06-01T12:00', autoOpen: true }), fixedRandom(), NOW).request;
    expect(auto.def.unseal).toBe('auto');
    expect(auto.def.closes).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\dZ$/);
    expect(auto.seal_sk).toBeTypeOf('string');

    const dated = buildCreateRequest(filled({ closing: 'date', closesLocal: '2031-06-01T12:00', autoOpen: false }), fixedRandom(), NOW).request;
    expect(dated.def.unseal).toBe('organiser');
    expect(dated.seal_sk).toBeUndefined();
  });

  it('buildCreateRequest makes one 128 bit invite token per invite and sends only hashes', () => {
    const built = buildCreateRequest(filled({ eligibility: 'invite', inviteCount: '5', labels: 'Ann\nBo' }), fixedRandom(), NOW);
    expect(built.inviteTokens).toHaveLength(5);
    expect(built.request.invites).toHaveLength(5);
    expect(built.request.def.max_voters).toBe(5);
    built.inviteTokens.forEach((t, i) => {
      expect(fromB64u(t)).toHaveLength(16);
      expect(toHex(sha256(fromB64u(t)))).toBe(built.request.invites![i]);
    });
    expect(new Set(built.inviteTokens).size).toBe(5);
    const body = JSON.stringify(built.request);
    for (const t of built.inviteTokens) expect(body).not.toContain(t);
    expect(body).not.toContain('Ann');
    expect(built.labels).toEqual(['Ann', 'Bo', '', '', '']);
  });

  it('the admin secret never appears in the request', () => {
    for (const form of [filled(), filled({ results: 'live' }), filled({ eligibility: 'invite', inviteCount: '3' })]) {
      const built = buildCreateRequest(form, fixedRandom(), NOW);
      const body = JSON.stringify(built.request);
      expect(body).not.toContain(built.adminSecret);
      expect(body).not.toContain(toHex(fromB64u(built.adminSecret)));
      expect(built.request.seal_sk).not.toBe(built.adminSecret);
    }
  });

  it('buildCreateRequest keeps several questions, max picks and ranked kinds, and rejects bad input', () => {
    const form = filled();
    form.questions = [
      { kind: 'ranked', prompt: 'Order', options: ['a', 'b', 'c'], maxPicks: '' },
      { kind: 'multi', prompt: 'Pick', options: ['x', 'y', 'z'], maxPicks: '2' },
    ];
    const { request } = buildCreateRequest(form, fixedRandom(), NOW);
    expect(request.def.questions.map((q) => q.kind)).toEqual(['ranked', 'multi']);
    expect(request.def.questions[1]!.max_picks).toBe(2);
    expect(() => buildCreateRequest(filled({ questions: [{ kind: 'single', prompt: '', options: ['a', 'b'], maxPicks: '' }] }), fixedRandom(), NOW)).toThrow();
    expect(() => buildCreateRequest(filled({ eligibility: 'invite', inviteCount: '1' }), fixedRandom(), NOW)).toThrow();
    expect(() => buildCreateRequest(filled({ closing: 'date', closesLocal: '2020-01-01T00:00' }), fixedRandom(), NOW)).toThrow();
  });
});
