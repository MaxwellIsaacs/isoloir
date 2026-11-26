import { afterAll, describe, expect, it, vi } from 'vitest';

// `npm test` runs before the build: map the package entry points to their sources.
vi.mock('@sealed/protocol/core', () => import('../../../protocol/src/core/index.js'));
vi.mock('@sealed/protocol/crypto', () => import('../../../protocol/src/crypto/index.js'));
vi.mock('@sealed/protocol/log', () => import('../../../protocol/src/log/index.js'));
vi.mock('@sealed/protocol/testing', () => import('../../../protocol/src/testing/index.js'));
vi.mock('@sealed/zk/node', () => import('../../../zk/src/node.js'));

import { randomBytes } from 'node:crypto';
import { newPollId, toB64u } from '@sealed/protocol/core';
import { deriveAdmin, newAdminSecret } from '@sealed/protocol/crypto';
import { makePollDef } from '@sealed/protocol/testing';
import { MerkleTree } from '@sealed/zk/node';
import { createApp } from '../app.js';
import { closeSharedVerifier, makeTestCtx } from '../testing/harness.js';

afterAll(closeSharedVerifier);

describe('the roll', () => {
  async function pollWithJoins(n: number) {
    const ctx = await makeTestCtx();
    const app = createApp(ctx);
    const pollId = newPollId();
    const admin = deriveAdmin(newAdminSecret(), pollId);
    await ctx.ledger.createPoll({ pollId, def: makePollDef(), sealPk: toB64u(admin.sealPk), adminHash: admin.adminHash });
    const commitments: string[] = [];
    for (let i = 0; i < n; i++) {
      const commitment = '0x00' + randomBytes(31).toString('hex');
      commitments.push(commitment);
      const res = await app.request(`/api/polls/${pollId}/join`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.9.0.${i + 1}` },
        body: JSON.stringify({ commitment }),
      });
      expect(res.status).toBe(201);
    }
    return { ctx, app, pollId, commitments };
  }

  it('the roll returns every commitment in order and its root equals a rebuilt tree', async () => {
    const { ctx, app, pollId, commitments } = await pollWithJoins(5);
    try {
      const res = await app.request(`/api/polls/${pollId}/roll`);
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('no-store');
      const body = (await res.json()) as { commitments: string[]; root: string };
      expect(body.commitments).toEqual(commitments);
      const { tree } = await MerkleTree.fromLeaves(ctx.zk, commitments);
      expect(body.root).toBe(tree.root());
      // An empty roll is a valid answer too.
      const empty = await pollWithJoins(0);
      try {
        const e = (await (await empty.app.request(`/api/polls/${empty.pollId}/roll`)).json()) as { commitments: string[] };
        expect(e.commitments).toEqual([]);
      } finally {
        await empty.ctx.dispose();
      }
    } finally {
      await ctx.dispose();
    }
  });

  it('the roll endpoint takes no index and there is no path endpoint', async () => {
    const { ctx, app, pollId, commitments } = await pollWithJoins(3);
    try {
      const path = await app.request(`/api/polls/${pollId}/path/0`);
      expect(path.status).toBe(404);
      expect(((await path.json()) as { error: { code: string } }).error.code).toBe('not_found');
      // A query parameter changes nothing: the whole roll comes back.
      const asked = (await (await app.request(`/api/polls/${pollId}/roll?index=1&leaf=1`)).json()) as { commitments: string[] };
      expect(asked.commitments).toEqual(commitments);
      expect((await app.request(`/api/polls/${pollId}/roll/1`)).status).toBe(404);
    } finally {
      await ctx.dispose();
    }
  });
});
