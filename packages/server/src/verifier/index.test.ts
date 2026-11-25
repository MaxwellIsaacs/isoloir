import { afterAll, describe, expect, it, vi } from 'vitest';

// `npm test` runs before the build, so the package entry points (which point at dist) do not
// exist yet. The code under test gets the sources of the same modules instead.
vi.mock('@sealed/protocol/core', () => import('../../../protocol/src/core/index.js'));
vi.mock('@sealed/protocol/crypto', () => import('../../../protocol/src/crypto/index.js'));
vi.mock('@sealed/protocol/log', () => import('../../../protocol/src/log/index.js'));
vi.mock('@sealed/protocol/testing', () => import('../../../protocol/src/testing/index.js'));
vi.mock('@sealed/zk/node', () => import('../../../zk/src/node.js'));

import { SealedError } from '@sealed/protocol/core';
import { wrapBackend } from './index.js';
import { closeSharedVerifier, createTestPoll, makeTestCtx, makeVoter } from '../testing/harness.js';

const pub = { root: '0x01', scope: '0x02', nullifier: '0x03', signal: '0x04' };
const cred = { ...pub, proof: new Uint8Array(4) };

afterAll(closeSharedVerifier);

describe('verifier', () => {
  it('verifyCredential returns false for garbage and true for a real credential', async () => {
    const ctx = await makeTestCtx();
    try {
      const { pollId } = await createTestPoll(ctx);
      const voter = await makeVoter(ctx, pollId);
      await ctx.ledger.append(pollId, 'join', { commitment: voter.commitment }, { join: { commitment: voter.commitment } });
      const credential = await voter.credential(await ctx.ledger.roll(pollId));
      const good = { root: credential.root, scope: credential.scope, nullifier: credential.nullifier, signal: credential.signal, proof: credential.proof };
      expect(ctx.verifier.state()).toBe('ready');
      expect(await ctx.verifier.verifyCredential(good)).toBe(true);
      expect(await ctx.verifier.verifyCredential({ ...good, proof: new Uint8Array(good.proof.length) })).toBe(false);
      expect(await ctx.verifier.verifyCredential({ ...good, proof: good.proof.slice(0, 100) })).toBe(false);
      expect(await ctx.verifier.verifyCredential({ ...good, proof: crypto.getRandomValues(new Uint8Array(good.proof.length)) })).toBe(false);
      const flipped = good.proof.slice();
      flipped[5000]! ^= 1;
      expect(await ctx.verifier.verifyCredential({ ...good, proof: flipped })).toBe(false);
      expect(await ctx.verifier.verifyCredential({ ...good, signal: '0x' + '00'.repeat(31) + '07' })).toBe(false);
      expect(await ctx.verifier.verifyCredential({ ...good, root: 'not a field element' })).toBe(false);
    } finally {
      await ctx.dispose();
    }
  });

  it('the verify queue runs at most verifyConcurrency at once and refuses beyond the limit', async () => {
    let active = 0;
    let peak = 0;
    const gates: Array<() => void> = [];
    const backend = {
      pedersen: () => Promise.resolve('0x00'),
      verify: async () => {
        active++;
        peak = Math.max(peak, active);
        await new Promise<void>((r) => gates.push(r));
        active--;
        return true;
      },
    };
    const v = wrapBackend(backend, { concurrency: 2, queueMax: 3 });
    const calls = Array.from({ length: 5 }, () => v.verifyCredential(cred));
    await new Promise((r) => setTimeout(r, 20));
    expect(active).toBe(2);
    const refused = await v.verifyCredential(cred).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(SealedError);
    expect(refused).toMatchObject({ code: 'verifier_unavailable', status: 503 });
    // Drain: each release lets one waiter in. The concurrency never exceeds 2.
    for (let i = 0; i < 5; i++) {
      await new Promise((r) => setTimeout(r, 10));
      gates.shift()?.();
    }
    expect(await Promise.all(calls)).toEqual([true, true, true, true, true]);
    expect(peak).toBe(2);
    // The queue is empty again, so a new call is accepted.
    const again = v.verifyCredential(cred);
    await new Promise((r) => setTimeout(r, 10));
    gates.shift()?.();
    expect(await again).toBe(true);
  });

  it('a backend that throws gives verifier_unavailable and returns the backend answer otherwise', async () => {
    let mode: 'throw' | 'false' = 'throw';
    const v = wrapBackend(
      { pedersen: () => Promise.resolve('0x00'), verify: () => (mode === 'throw' ? Promise.reject(new Error('boom')) : Promise.resolve(false)) },
      { concurrency: 1, queueMax: 1 },
    );
    await expect(v.verifyCredential(cred)).rejects.toMatchObject({ code: 'verifier_unavailable' });
    mode = 'false';
    expect(await v.verifyCredential(cred)).toBe(false);
  });
});
