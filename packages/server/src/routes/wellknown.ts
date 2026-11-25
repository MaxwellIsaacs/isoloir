import type { Hono } from 'hono';
import { toB64u } from '@sealed/protocol/core';
import type { Ctx } from '../context.js';

export function register(app: Hono, ctx: Ctx): void {
  const body = { key_id: ctx.signer.keyId, pk: toB64u(ctx.signer.pk), alg: 'ed25519' as const };
  app.get('/.well-known/sealed-key.json', (c) => c.json(body));
}
