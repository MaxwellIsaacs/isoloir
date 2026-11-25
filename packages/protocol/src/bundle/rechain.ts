import { makeEntry } from '../log/index.js';
import type { LogEntry } from '../core/index.js';

/** Rebuilds seq, prev and hash for entries whose bodies were edited, added or removed. */
export function rechain(entries: LogEntry[]): LogEntry[] {
  const out: LogEntry[] = [];
  for (const e of entries) out.push(makeEntry(out[out.length - 1] ?? null, e.type, e.body));
  return out;
}
