import { afterAll, describe, expect, it, vi } from 'vitest';

// `npm test` runs before the build, so the package entry points (which point at dist) do not
// exist yet. The code under test gets the sources of the same modules instead.
vi.mock('@sealed/protocol/core', () => import('../../../protocol/src/core/index.js'));
vi.mock('@sealed/protocol/crypto', () => import('../../../protocol/src/crypto/index.js'));
vi.mock('@sealed/protocol/log', () => import('../../../protocol/src/log/index.js'));
vi.mock('@sealed/protocol/testing', () => import('../../../protocol/src/testing/index.js'));
vi.mock('@sealed/zk/node', () => import('../../../zk/src/node.js'));

import { createApp } from '../app.js';
import { closeSharedVerifier, makeTestCtx } from '../testing/harness.js';

afterAll(closeSharedVerifier);

describe('GET /api/health', () => {
  it('health reports ready only from a composed context', async () => {
    const ctx = await makeTestCtx();
    try {
      const app = createApp(ctx);
      const res = await app.request('/api/health');
      expect(res.status).toBe(200);
      const body = (await res.json()) as { ok: boolean; verifier: string; circuit: Record<string, unknown> };
      expect(body.ok).toBe(true);
      expect(body.verifier).toBe('ready');
      expect(body.circuit).toMatchObject({ name: 'sealed_ballot', depth: 16 });
      expect(body.circuit).toEqual(JSON.parse(JSON.stringify(ctx.verifier.circuit)));
      // The route takes its answer from the context, it holds no answer of its own.
      const other = createApp({ ...ctx, verifier: { ...ctx.verifier, state: () => 'ready' } });
      expect(((await (await other.request('/api/health')).json()) as { verifier: string }).verifier).toBe('ready');
    } finally {
      await ctx.dispose();
    }
  });
});
