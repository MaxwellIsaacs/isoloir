import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createCrsFetch, parseRange } from './crs-fetch';

const here = dirname(fileURLToPath(import.meta.url));
const crsDir = join(here, '../../public/crs');
const origin = 'http://127.0.0.1:4000';

function fakeNetwork() {
  const seen: string[] = [];
  const base = (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    seen.push(url);
    const u = new URL(url, origin);
    if (u.origin !== origin || !u.pathname.startsWith('/crs/')) return new Response('other', { status: 200 });
    try {
      return new Response(new Uint8Array(readFileSync(join(crsDir, u.pathname.slice(5)))), { status: 200 });
    } catch {
      return new Response(null, { status: 404 });
    }
  }) as typeof fetch;
  return { base, seen };
}

describe('crs fetch wrapper', () => {
  it('crs fetch wrapper maps both CDN hosts to /crs and honours Range', async () => {
    const { base, seen } = fakeNetwork();
    const f = createCrsFetch(base, origin);
    const g1 = readFileSync(join(crsDir, 'g1_compressed.dat'));
    for (const host of ['https://crs.aztec-cdn.foundation', 'https://crs.aztec-labs.com']) {
      const res = await f(`${host}/g1_compressed.dat`, { headers: { Range: 'bytes=32-95' }, cache: 'force-cache' });
      expect(res.status).toBe(206);
      expect(res.headers.get('content-range')).toBe(`bytes 32-95/${g1.length}`);
      expect(Buffer.from(await res.arrayBuffer()).equals(g1.subarray(32, 96))).toBe(true);
    }
    const whole = await f('https://crs.aztec-cdn.foundation/g2.dat');
    expect(whole.status).toBe(200);
    expect((await whole.arrayBuffer()).byteLength).toBe(128);
    const full = await f('https://crs.aztec-cdn.foundation/g1_compressed.dat', { headers: { Range: `bytes=0-${g1.length - 1}` } });
    expect((await full.arrayBuffer()).byteLength).toBe(g1.length);
    const past = await f('https://crs.aztec-cdn.foundation/g2.dat', { headers: { Range: 'bytes=500-600' } });
    expect(past.status).toBe(416);
    expect(seen.every((u) => u.startsWith(`${origin}/crs/`))).toBe(true);
    expect(seen.filter((u) => u.endsWith('g1_compressed.dat'))).toHaveLength(1);
  });

  it('crs fetch wrapper refuses any other cross origin url', async () => {
    const { base, seen } = fakeNetwork();
    const f = createCrsFetch(base, origin);
    await expect(f('https://example.com/x')).rejects.toThrow(/cross-origin/);
    await expect(f('https://crs.aztec-cdn.foundation.evil.test/g2.dat')).rejects.toThrow(/cross-origin/);
    await expect(f('http://crs.aztec-cdn.foundation/g2.dat')).rejects.toThrow(/cross-origin/);
    await expect(f('http://127.0.0.1:9999/crs/g2.dat')).rejects.toThrow(/cross-origin/);
    expect(seen).toEqual([]);
    const same = await f('/crs/g2.dat');
    expect(same.status).toBe(200);
  });

  it('parses ranges', () => {
    expect(parseRange('bytes=0-9', 100)).toEqual({ start: 0, end: 9 });
    expect(parseRange('bytes=90-', 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange('bytes=-10', 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange('bytes=0-999', 100)).toEqual({ start: 0, end: 99 });
    expect(parseRange('nonsense', 100)).toBeNull();
  });
});

describe('vendored crs', () => {
  it('committed crs files match the manifest', () => {
    const manifest = JSON.parse(readFileSync(join(here, '../../../../scripts/crs.manifest.json'), 'utf8')) as {
      files: { name: string; length: number; sha256: string }[];
    };
    expect(manifest.files.map((f) => f.name).sort()).toEqual(['g1_compressed.dat', 'g1_uncompressed.dat', 'g2.dat']);
    for (const f of manifest.files) {
      const buf = readFileSync(join(crsDir, f.name));
      expect(buf.length).toBe(f.length);
      expect(createHash('sha256').update(buf).digest('hex')).toBe(f.sha256);
    }
  });
});

describe('data urls', () => {
  it('crs fetch wrapper decodes data urls locally without touching the network', async () => {
    const { base, seen } = fakeNetwork();
    const f = createCrsFetch(base, origin);
    const res = await f(`data:application/gzip;base64,${Buffer.from([1, 2, 3, 255]).toString('base64')}`);
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([1, 2, 3, 255]);
    expect(seen).toEqual([]);
  });
});
