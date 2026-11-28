// Response compression for the static files (task 9.a). Text assets and wasm compress well and
// are sent as brotli or gzip when the client accepts it. Random-looking bytes (the CRS `.dat`
// files, fonts, images) are sent as they are: compressing them costs time and saves nothing.
import { brotliCompress, constants, gzip } from 'node:zlib';

export type Encoding = 'br' | 'gzip' | null;

/** Extensions whose bytes are worth compressing. Everything else is served raw. */
export const COMPRESSIBLE = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.wasm', '.txt', '.map', '.vk']);

/** Picks br, then gzip, from an Accept-Encoding header. Quality values of 0 opt out. */
export function pickEncoding(acceptEncoding: string | undefined): Encoding {
  if (!acceptEncoding) return null;
  const accepted = new Map<string, number>();
  for (const part of acceptEncoding.split(',')) {
    const [name, ...params] = part.trim().toLowerCase().split(';');
    if (!name) continue;
    let q = 1;
    for (const p of params) {
      const m = /^\s*q=([0-9.]+)/.exec(p);
      if (m) q = Number(m[1]);
    }
    accepted.set(name, q);
  }
  const q = (name: string): number => accepted.get(name) ?? accepted.get('*') ?? 0;
  if (q('br') > 0) return 'br';
  if (q('gzip') > 0) return 'gzip';
  return null;
}

/** Above this size the slower, denser settings are not worth the first request's wait. */
const BIG = 512 * 1024;

export function compress(body: Uint8Array, encoding: 'br' | 'gzip'): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const done = (err: Error | null, out: Buffer): void => (err ? reject(err) : resolve(out));
    if (encoding === 'br') {
      const quality = body.byteLength > BIG ? 5 : 11;
      brotliCompress(body, { params: { [constants.BROTLI_PARAM_QUALITY]: quality, [constants.BROTLI_PARAM_SIZE_HINT]: body.byteLength } }, done);
    } else {
      gzip(body, { level: body.byteLength > BIG ? 6 : 9 }, done);
    }
  });
}

interface Entry {
  key: string;
  br?: Promise<Buffer>;
  gzip?: Promise<Buffer>;
}

/**
 * Compressed bodies of files, keyed by path and the file's version (its modification time). One
 * compression per file and encoding; concurrent requests share the pending promise.
 */
export class CompressedCache {
  private readonly entries = new Map<string, Entry>();
  constructor(private readonly max = 512) {}

  get(path: string, version: string, encoding: 'br' | 'gzip', body: () => Uint8Array): Promise<Buffer> {
    const key = `${path}\u0000${version}`;
    let entry = this.entries.get(path);
    if (!entry || entry.key !== key) {
      entry = { key };
      this.entries.set(path, entry);
      if (this.entries.size > this.max) {
        const oldest = this.entries.keys().next().value;
        if (oldest !== undefined) this.entries.delete(oldest);
      }
    }
    const have = entry[encoding];
    if (have) return have;
    const pending = compress(body(), encoding);
    entry[encoding] = pending;
    pending.catch(() => {
      if (entry && entry[encoding] === pending) delete entry[encoding];
    });
    return pending;
  }
}
