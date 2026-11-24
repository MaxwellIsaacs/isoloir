import { createHmac, randomBytes } from 'node:crypto';
import type { Context } from 'hono';

// Random per process, never written anywhere, never exported.
const secret = randomBytes(32);

interface NodeEnv {
  incoming?: { socket?: { remoteAddress?: string } };
}

function rawAddress(c: Context): string {
  if (process.env.SEALED_TRUST_PROXY === '1') {
    const forwarded = c.req.header('x-forwarded-for');
    const first = forwarded?.split(',')[0]?.trim();
    if (first) return first;
  }
  const env = c.env as NodeEnv | undefined;
  return env?.incoming?.socket?.remoteAddress ?? 'unknown';
}

/** HMAC-SHA256(k, address) as hex. The address itself never leaves this function. */
export function clientKey(c: Context): string {
  return createHmac('sha256', secret).update(rawAddress(c)).digest('hex');
}
