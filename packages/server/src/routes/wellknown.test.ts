import { afterAll, describe, expect, it, vi } from 'vitest';

// `npm test` runs before the build, so the package entry points (which point at dist) do not
// exist yet. The code under test gets the sources of the same modules instead.
vi.mock('@sealed/protocol/core', () => import('../../../protocol/src/core/index.js'));
vi.mock('@sealed/protocol/crypto', () => import('../../../protocol/src/crypto/index.js'));
vi.mock('@sealed/protocol/log', () => import('../../../protocol/src/log/index.js'));
vi.mock('@sealed/protocol/testing', () => import('../../../protocol/src/testing/index.js'));
vi.mock('@sealed/zk/node', () => import('../../../zk/src/node.js'));

import { fromB64u, keyIdOf } from '@sealed/protocol/core';
import { createApp } from '../app.js';
import { closeSharedVerifier, makeTestCtx } from '../testing/harness.js';

afterAll(closeSharedVerifier);

describe('GET /.well-known/sealed-key.json', () => {
  it('publishes the key id and public key of the server signer', async () => {
    const ctx = await makeTestCtx();
    try {
      const res = await createApp(ctx).request('/.well-known/sealed-key.json');
      expect(res.status).toBe(200);
      const body = (await res.json()) as { key_id: string; pk: string; alg: string };
      expect(body.alg).toBe('ed25519');
      expect(body.key_id).toMatch(/^[0-9a-f]{16}$/);
      expect(body.key_id).toBe(ctx.signer.keyId);
      expect(keyIdOf(fromB64u(body.pk))).toBe(body.key_id);
    } finally {
      await ctx.dispose();
    }
  });
});
