import { describe, expect, it, vi } from 'vitest';

// `npm test` runs before the build: map the package entry points to their sources.
vi.mock('@sealed/protocol/core', () => import('../../../../protocol/src/core/index.js'));
vi.mock('@sealed/protocol/crypto', () => import('../../../../protocol/src/crypto/index.js'));
vi.mock('@sealed/protocol/log', () => import('../../../../protocol/src/log/index.js'));
vi.mock('@sealed/protocol/testing', () => import('../../../../protocol/src/testing/index.js'));
vi.mock('@sealed/zk/node', () => import('../../../../zk/src/node.js'));

import { randomBytes } from 'node:crypto';
import { newPollId, toB64u, type CreatePollRequest } from '@sealed/protocol/core';
import { deriveAdmin, newAdminSecret, newInviteToken } from '@sealed/protocol/crypto';
import { makePollDef } from '@sealed/protocol/testing';
import { checkCommitment, checkCreate, hashInviteToken } from './validate.js';

const NOW = new Date('2026-01-15T10:30:00Z');

function req(over: Partial<CreatePollRequest> = {}): CreatePollRequest {
  const pollId = newPollId();
  const a = deriveAdmin(newAdminSecret(), pollId);
  return { poll_id: pollId, def: makePollDef(), seal_pk: toB64u(a.sealPk), admin_hash: a.adminHash, ...over };
}

describe('create checks', () => {
  it('accepts a plain link poll and a deadline between one minute and 366 days', () => {
    expect(() => checkCreate(req(), NOW)).not.toThrow();
    expect(() => checkCreate(req({ def: makePollDef({ closes: '2026-01-15T10:31Z' }) }), NOW)).not.toThrow();
    expect(() => checkCreate(req({ def: makePollDef({ closes: '2027-01-16T10:30Z' }) }), NOW)).not.toThrow();
  });

  it('refuses a deadline under a minute away or over 366 days away', () => {
    expect(() => checkCreate(req({ def: makePollDef({ closes: '2026-01-15T10:30Z' }) }), NOW)).toThrow();
    expect(() => checkCreate(req({ def: makePollDef({ closes: '2027-01-16T10:31Z' }) }), NOW)).toThrow();
  });

  it('refuses invite counts that differ from max_voters', () => {
    const hashes = [newInviteToken().hash, newInviteToken().hash];
    expect(() => checkCreate(req({ def: makePollDef({ eligibility: 'invite', max_voters: 2 }), invites: hashes }), NOW)).not.toThrow();
    expect(() => checkCreate(req({ def: makePollDef({ eligibility: 'invite', max_voters: 3 }), invites: hashes }), NOW)).toThrow();
  });
});

describe('join checks', () => {
  it('a token hashes to the sha256 of its bytes and bad tokens hash to nothing', () => {
    const t = newInviteToken();
    expect(hashInviteToken(toB64u(t.token))).toBe(t.hash);
    expect(hashInviteToken(undefined)).toBeNull();
    expect(hashInviteToken('***')).toBeNull();
    expect(hashInviteToken(toB64u(randomBytes(16)))).not.toBe(t.hash);
  });

  it('a commitment of one is fine and zero is not', () => {
    expect(() => checkCommitment('0x' + '0'.repeat(63) + '1')).not.toThrow();
    expect(() => checkCommitment('0x' + '0'.repeat(64))).toThrow();
  });
});
