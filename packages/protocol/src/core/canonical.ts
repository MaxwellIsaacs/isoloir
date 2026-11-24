import { utf8 } from './bytes.js';

function hasLoneSurrogate(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) i++;
      else return true;
    } else if (c >= 0xdc00 && c <= 0xdfff) return true;
  }
  return false;
}

function str(s: string): string {
  if (hasLoneSurrogate(s)) throw new Error('canonical: lone surrogate');
  return JSON.stringify(s);
}

function enc(v: unknown): string {
  if (v === null) return 'null';
  switch (typeof v) {
    case 'string':
      return str(v);
    case 'boolean':
      return v ? 'true' : 'false';
    case 'number':
      if (!Number.isSafeInteger(v)) throw new Error('canonical: only safe integers are allowed');
      return Object.is(v, -0) ? '0' : String(v);
    case 'bigint':
      throw new Error('canonical: bigint is not allowed');
    case 'object': {
      if (Array.isArray(v)) {
        const parts: string[] = [];
        for (let i = 0; i < v.length; i++) {
          if (!(i in v)) throw new Error('canonical: sparse array');
          parts.push(enc(v[i]));
        }
        return `[${parts.join(',')}]`;
      }
      const proto = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null) throw new Error('canonical: non-plain object');
      const keys = Object.keys(v as object).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      const parts = keys.map((k) => {
        const val = (v as Record<string, unknown>)[k];
        if (val === undefined) throw new Error('canonical: undefined value');
        return `${str(k)}:${enc(val)}`;
      });
      return `{${parts.join(',')}}`;
    }
    default:
      throw new Error(`canonical: unsupported ${typeof v}`);
  }
}

export function canonical(value: unknown): string {
  return enc(value);
}

export function canonicalBytes(value: unknown): Uint8Array {
  return utf8(canonical(value));
}
