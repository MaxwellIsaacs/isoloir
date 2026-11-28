import { describe, expect, it } from 'vitest';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { COMPRESSIBLE, CompressedCache, compress, pickEncoding } from '../compress.js';

describe('9.a response compression', () => {
  it('picks brotli first, then gzip, and nothing when the client refuses both', () => {
    expect(pickEncoding('gzip, deflate, br')).toBe('br');
    expect(pickEncoding('gzip, deflate, br, zstd')).toBe('br');
    expect(pickEncoding('gzip')).toBe('gzip');
    expect(pickEncoding('br;q=0, gzip')).toBe('gzip');
    expect(pickEncoding('identity')).toBeNull();
    expect(pickEncoding('*')).toBe('br');
    expect(pickEncoding('')).toBeNull();
    expect(pickEncoding(undefined)).toBeNull();
  });

  it('compresses text and wasm, never the reference string or fonts', () => {
    for (const ext of ['.html', '.js', '.css', '.json', '.wasm', '.svg']) expect(COMPRESSIBLE.has(ext), ext).toBe(true);
    for (const ext of ['.dat', '.woff2', '.png', '.jpeg', '.ico']) expect(COMPRESSIBLE.has(ext), ext).toBe(false);
  });

  it('round trips bytes through both encodings', async () => {
    const body = Buffer.from('function f() { return "sealed"; }\n'.repeat(200));
    const br = await compress(body, 'br');
    const gz = await compress(body, 'gzip');
    expect(br.length).toBeLessThan(body.length / 5);
    expect(gz.length).toBeLessThan(body.length / 5);
    expect(brotliDecompressSync(br).equals(body)).toBe(true);
    expect(gunzipSync(gz).equals(body)).toBe(true);
  });

  it('compresses a file version once and shares the result between requests', async () => {
    const cache = new CompressedCache(2);
    let reads = 0;
    const body = () => {
      reads++;
      return Buffer.from('a'.repeat(4000));
    };
    const [a, b] = await Promise.all([cache.get('/x.js', 'v1', 'br', body), cache.get('/x.js', 'v1', 'br', body)]);
    expect(a).toBe(b);
    expect(reads).toBe(1);
    await cache.get('/x.js', 'v1', 'gzip', body);
    expect(reads).toBe(2);
    // A new version of the same path is compressed again.
    await cache.get('/x.js', 'v2', 'br', body);
    expect(reads).toBe(3);
    // The cache is bounded.
    await cache.get('/y.js', 'v1', 'br', body);
    await cache.get('/z.js', 'v1', 'br', body);
    await cache.get('/x.js', 'v2', 'br', body);
    expect(reads).toBe(6);
  });
});
