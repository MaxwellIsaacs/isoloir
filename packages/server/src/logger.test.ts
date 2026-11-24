import { afterEach, describe, expect, it, vi } from 'vitest';
import { log } from './logger.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('logger', () => {
  it('writes one JSON line to stderr', () => {
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    log.info('hello', { n: 1, ok: true, s: 'x' });
    expect(spy).toHaveBeenCalledTimes(1);
    const text = String(spy.mock.calls[0]?.[0]);
    expect(text.endsWith('\n')).toBe(true);
    const parsed = JSON.parse(text);
    expect(parsed).toMatchObject({ level: 'info', event: 'hello', n: 1, ok: true, s: 'x' });
  });

  it.each(['ip', 'address', 'remote', 'ua', 'user_agent', 'x-forwarded-for'])('refuses field %s in tests', (field) => {
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    expect(() => log.warn('bad', { [field]: 'x' })).toThrow(/not allowed/);
    expect(spy).not.toHaveBeenCalled();
  });

  it('drops forbidden fields outside tests', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('VITEST', '');
    delete process.env.VITEST;
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    log.error('dropped', { ip: '1.2.3.4', keep: 'yes' });
    const parsed = JSON.parse(String(spy.mock.calls[0]?.[0]));
    expect(parsed.ip).toBeUndefined();
    expect(parsed.keep).toBe('yes');
  });
});
