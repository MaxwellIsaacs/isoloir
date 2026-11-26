import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadLimits, type Limits } from './middleware/limits.js';

export interface Config {
  port: number;
  host: string;
  dataDir: string;
  publicOrigin: string | null;
  trustProxy: boolean;
  /** How many proof verifications run at once (1 to 8). */
  verifyConcurrency: number;
  /** How many verifications may wait before the server answers 503. */
  verifyQueueMax: number;
  /** Directory of the built web app. */
  webDist: string;
  /** Same value as `webDist`; the static file handler reads this name. */
  webDir: string;
  limits: Limits;
  /** Test facility. Always 0 unless SEALED_ALLOW_TEST_CLOCK=1 and SEALED_CLOCK_OFFSET_MS is set. */
  clockOffsetMs: number;
}

function int(env: Record<string, string | undefined>, name: string, fallback: number, min: number, max: number): number {
  const value = env[name];
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!/^\d+$/.test(value.trim()) || !Number.isInteger(n) || n < min || n > max) {
    throw new Error(`${name} must be an integer from ${min} to ${max}`);
  }
  return n;
}

function flag(env: Record<string, string | undefined>, name: string): boolean {
  const value = env[name];
  if (value === undefined || value === '' || value === '0') return false;
  if (value === '1') return true;
  throw new Error(`${name} must be 0 or 1`);
}

function origin(env: Record<string, string | undefined>, name: string): string | null {
  const value = env[name];
  if (value === undefined || value === '') return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} must be an http or https origin`);
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.pathname !== '/' || url.search !== '' || url.hash !== '') {
    throw new Error(`${name} must be an http or https origin`);
  }
  return url.origin;
}

/** SEALED_CLOCK_OFFSET_MS is honoured only together with SEALED_ALLOW_TEST_CLOCK=1. Otherwise it is ignored. */
function clockOffset(env: Record<string, string | undefined>): number {
  if (!flag(env, 'SEALED_ALLOW_TEST_CLOCK')) return 0;
  const value = env.SEALED_CLOCK_OFFSET_MS;
  if (value === undefined || value === '') return 0;
  const n = Number(value);
  if (!/^-?\d+$/.test(value.trim()) || !Number.isSafeInteger(n)) throw new Error('SEALED_CLOCK_OFFSET_MS must be an integer');
  return n;
}

/** Reads the variables of spec section 7. Nothing secret is read from the environment. */
export function loadConfig(env: Record<string, string | undefined>): Config {
  const here = dirname(fileURLToPath(import.meta.url));
  const webDist = resolve(env.SEALED_WEB_DIR || resolve(here, '../../../apps/web/dist'));
  return {
    port: int(env, 'SEALED_PORT', 8830, 0, 65535),
    host: env.SEALED_HOST || '127.0.0.1',
    dataDir: resolve(env.SEALED_DATA_DIR || './data'),
    publicOrigin: origin(env, 'SEALED_PUBLIC_ORIGIN'),
    trustProxy: flag(env, 'SEALED_TRUST_PROXY'),
    verifyConcurrency: int(env, 'SEALED_VERIFY_CONCURRENCY', 2, 1, 8),
    verifyQueueMax: int(env, 'SEALED_VERIFY_QUEUE_MAX', 200, 0, 100000),
    webDist,
    webDir: webDist,
    limits: loadLimits(env),
    clockOffsetMs: clockOffset(env),
  };
}
