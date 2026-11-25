// A fetch wrapper for the prover worker. bb.js downloads its reference string from two CDN hosts
// (hard-coded in @aztec/bb.js/dest/browser/crs/net_crs.js). A voting page must not call a third
// party, so those two hosts are mapped to the vendored files under /crs/ on our own origin, and
// any other cross-origin request is refused.

export const CRS_HOSTS: readonly string[] = ['crs.aztec-cdn.foundation', 'crs.aztec-labs.com'];

type FetchLike = typeof fetch;

function headerOf(input: RequestInfo | URL, init: RequestInit | undefined, name: string): string | null {
  const fromInit = init?.headers === undefined ? null : new Headers(init.headers).get(name);
  if (fromInit !== null) return fromInit;
  return typeof Request !== 'undefined' && input instanceof Request ? input.headers.get(name) : null;
}

/** Parses `bytes=a-b`, `bytes=a-` and `bytes=-n` against a file of `size` bytes. */
export function parseRange(header: string, size: number): { start: number; end: number } | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === '' && m[2] === '')) return null;
  let start: number;
  let end: number;
  if (m[1] === '') {
    const n = Number(m[2]);
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start > end || start >= size) return null;
  return { start, end };
}

/**
 * bb.js carries its own wasm as a base64 data URL and fetches it. The page's CSP (`connect-src 'self'`)
 * refuses fetch on data: URLs, so decode them here instead of asking the network stack.
 */
function dataResponse(raw: string): Response {
  const m = /^data:([^,;]*)((?:;[^,;]*)*),(.*)$/s.exec(raw);
  if (!m) throw new TypeError('prover: refusing malformed data url');
  const type = m[1] || 'text/plain';
  const payload = m[3] ?? '';
  let bytes: Uint8Array;
  if (/;base64/i.test(m[2] ?? '')) {
    const bin = atob(payload);
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  } else {
    bytes = new TextEncoder().encode(decodeURIComponent(payload));
  }
  return new Response(bytes as BodyInit, { status: 200, headers: { 'content-type': type } });
}

/**
 * Returns a fetch that serves the two CDN hosts from `${origin}/crs/<file>` (whole files are
 * fetched once and sliced here, so Range works whatever the static server supports), passes
 * same-origin requests through, and throws on everything else.
 */
export function createCrsFetch(base: FetchLike, origin: string): FetchLike {
  const files = new Map<string, Promise<Uint8Array | null>>();
  const load = (name: string): Promise<Uint8Array | null> => {
    let p = files.get(name);
    if (!p) {
      p = (async () => {
        const res = await base(`${origin}/crs/${name}`);
        if (!res.ok) return null;
        return new Uint8Array(await res.arrayBuffer());
      })();
      p.catch(() => files.delete(name));
      files.set(name, p);
    }
    return p;
  };

  return async (input, init) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    let url: URL;
    try {
      url = new URL(raw, origin);
    } catch {
      throw new TypeError(`prover: refusing malformed url ${raw}`);
    }
    if (url.protocol === 'data:') return dataResponse(raw);
    if (url.protocol === 'blob:' || url.origin === origin) return base(input, init);
    if (url.protocol === 'https:' && CRS_HOSTS.includes(url.hostname)) {
      const name = url.pathname.slice(1);
      if (!/^[A-Za-z0-9_.]+$/.test(name) || name.startsWith('.')) return new Response(null, { status: 404 });
      const data = await load(name);
      if (data === null) return new Response(null, { status: 404 });
      const range = headerOf(input, init, 'range');
      if (range === null) {
        return new Response(data as BodyInit, { status: 200, headers: { 'content-length': String(data.length) } });
      }
      const r = parseRange(range, data.length);
      if (r === null) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${data.length}` } });
      const slice = data.subarray(r.start, r.end + 1);
      return new Response(slice as BodyInit, {
        status: 206,
        headers: {
          'content-length': String(slice.length),
          'content-range': `bytes ${r.start}-${r.end}/${data.length}`,
        },
      });
    }
    throw new TypeError(`prover: refusing cross-origin request to ${url.origin}`);
  };
}
