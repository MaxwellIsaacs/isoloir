import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

describe('loadConfig', () => {
  it('has the defaults of spec section 7', () => {
    const c = loadConfig({});
    expect(c).toMatchObject({ port: 8830, host: '127.0.0.1', publicOrigin: null, trustProxy: false, verifyConcurrency: 2, verifyQueueMax: 200 });
    expect(c.limits.create).toBe(10);
    expect(c.webDist).toBe(c.webDir);
  });

  it('reads every variable', () => {
    const c = loadConfig({
      SEALED_PORT: '9000',
      SEALED_HOST: '0.0.0.0',
      SEALED_DATA_DIR: '/tmp/x',
      SEALED_PUBLIC_ORIGIN: 'https://sealed.example',
      SEALED_TRUST_PROXY: '1',
      SEALED_VERIFY_CONCURRENCY: '4',
      SEALED_VERIFY_QUEUE_MAX: '9',
      SEALED_LIMIT_CREATE: '3',
    });
    expect(c).toMatchObject({ port: 9000, host: '0.0.0.0', dataDir: '/tmp/x', publicOrigin: 'https://sealed.example', trustProxy: true, verifyConcurrency: 4, verifyQueueMax: 9 });
    expect(c.limits.create).toBe(3);
  });

  it('throws with the variable name for an invalid value', () => {
    expect(() => loadConfig({ SEALED_PORT: 'abc' })).toThrow('SEALED_PORT');
    expect(() => loadConfig({ SEALED_PORT: '70000' })).toThrow('SEALED_PORT');
    expect(() => loadConfig({ SEALED_VERIFY_CONCURRENCY: '0' })).toThrow('SEALED_VERIFY_CONCURRENCY');
    expect(() => loadConfig({ SEALED_VERIFY_CONCURRENCY: '9' })).toThrow('SEALED_VERIFY_CONCURRENCY');
    expect(() => loadConfig({ SEALED_VERIFY_QUEUE_MAX: '-1' })).toThrow('SEALED_VERIFY_QUEUE_MAX');
    expect(() => loadConfig({ SEALED_TRUST_PROXY: 'yes' })).toThrow('SEALED_TRUST_PROXY');
    expect(() => loadConfig({ SEALED_PUBLIC_ORIGIN: 'ftp://x' })).toThrow('SEALED_PUBLIC_ORIGIN');
    expect(() => loadConfig({ SEALED_LIMIT_READ: 'many' })).toThrow('SEALED_LIMIT_READ');
  });
});
