import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { Bundle, Checkpoint, EntriesResponse, GetPollResponse, LogEntry, PollDef, Receipt, ResultsResponse, Tally, canonical, fromB64u, sha256, toHex, utf8 } from '../core/index.js';
import * as factories from './index.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

describe('testing factories', () => {
  it('testing factories are not imported by production code', () => {
    const offenders: string[] = [];
    const scan = (dir: string, skip: (p: string) => boolean) => {
      for (const f of walk(join(root, dir))) {
        if (!/\.(ts|tsx|js|jsx|mjs)$/.test(f) || skip(f)) continue;
        if (/@sealed\/protocol\/testing|protocol\/src\/testing/.test(readFileSync(f, 'utf8'))) offenders.push(f);
      }
    };
    scan('packages/server/src', (f) => /\.test\.[jt]sx?$/.test(f) || f.includes('/testing/'));
    scan('apps/web/src', (f) => /\.test\.[jt]sx?$/.test(f));
    expect(offenders).toEqual([]);
  });

  it('every export is named make*, FAKE_* or seeded*', () => {
    for (const name of Object.keys(factories)) expect(name).toMatch(/^(make|FAKE_|seeded)/);
  });

  it('builds schema-valid objects with a fake proof', () => {
    expect(new TextDecoder().decode(fromB64u(factories.FAKE_PROOF))).toBe('not-a-proof');
    const def = factories.makePollDef();
    expect(PollDef.parse(def)).toEqual(def);
    expect(GetPollResponse.safeParse(factories.makePoll()).success).toBe(true);
    expect(Checkpoint.safeParse(factories.makeCheckpoint()).success).toBe(true);
    expect(Receipt.safeParse(factories.makeReceipt()).success).toBe(true);
    for (const s of ['open', 'closed', 'unsealed'] as const) {
      expect(ResultsResponse.safeParse(factories.makeResults(s)).success).toBe(true);
    }
    const tally = factories.makeTally(def, [[3, 1, 2]]);
    expect(Tally.safeParse(tally).success).toBe(true);
    expect(tally.questions[0]?.winner).toEqual([0]);
    const entries = factories.makeEntries(5);
    expect(entries).toHaveLength(5);
    for (const e of entries) expect(LogEntry.safeParse(e).success).toBe(true);
    for (let i = 1; i < entries.length; i++) expect(entries[i]!.prev).toBe(entries[i - 1]!.hash);
    const e = entries[2]!;
    expect(e.hash).toBe(toHex(sha256(utf8(canonical({ seq: e.seq, type: e.type, body: e.body, prev: e.prev })))));
    expect(EntriesResponse.safeParse({ entries, checkpoint: factories.makeCheckpoint() }).success).toBe(true);
    expect(Bundle.safeParse({ format: 'sealed-bundle/v1', poll_id: factories.FAKE_POLL_ID, entries, checkpoint: factories.makeCheckpoint(), server_key: { key_id: '0123456789abcdef', pk: factories.FAKE_KEY } }).success).toBe(true);
  });

  it('seededRandom is deterministic', () => {
    const a = factories.seededRandom(42);
    const b = factories.seededRandom(42);
    const xs = [a(), a(), a()];
    expect(xs).toEqual([b(), b(), b()]);
    for (const x of xs) expect(x >= 0 && x < 1).toBe(true);
    expect(factories.seededRandom(43)()).not.toBe(xs[0]);
  });
});
