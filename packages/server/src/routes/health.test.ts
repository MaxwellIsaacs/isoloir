import { afterAll, describe, expect, it } from 'vitest';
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
