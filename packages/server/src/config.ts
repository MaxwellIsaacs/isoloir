import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Config {
  port: number;
  host: string;
  dataDir: string;
  publicOrigin: string | null;
  trustProxy: boolean;
  verifyConcurrency: number;
  /** Directory of the built web app. */
  webDir: string;
  /** SEALED_LIMIT_* overrides, keyed by the lower-case suffix (for example `polls_per_hour`). */
  limits: Record<string, number>;
}

function int(value: string | undefined, fallback: number, name: string): number {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${name} must be a non-negative integer`);
  return n;
}

// Stub from task 1.a. Task 4.a completes the variables of spec section 7.
export function loadConfig(env: Record<string, string | undefined>): Config {
  const here = dirname(fileURLToPath(import.meta.url));
  const limits: Record<string, number> = {};
  for (const [key, value] of Object.entries(env)) {
    if (key.startsWith('SEALED_LIMIT_')) limits[key.slice('SEALED_LIMIT_'.length).toLowerCase()] = int(value, 0, key);
  }
  return {
    port: int(env.SEALED_PORT, 8830, 'SEALED_PORT'),
    host: env.SEALED_HOST || '127.0.0.1',
    dataDir: resolve(env.SEALED_DATA_DIR || './data'),
    publicOrigin: env.SEALED_PUBLIC_ORIGIN || null,
    trustProxy: env.SEALED_TRUST_PROXY === '1',
    verifyConcurrency: int(env.SEALED_VERIFY_CONCURRENCY, 1, 'SEALED_VERIFY_CONCURRENCY'),
    webDir: resolve(env.SEALED_WEB_DIR || resolve(here, '../../../apps/web/dist')),
    limits,
  };
}
