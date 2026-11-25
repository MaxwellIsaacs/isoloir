import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// `npm test` runs before the build, so the package entry points (which point at dist) do not
// exist yet. The code under test gets the sources of the same modules instead.
vi.mock('@sealed/protocol/core', () => import('../../../protocol/src/core/index.js'));
vi.mock('@sealed/protocol/crypto', () => import('../../../protocol/src/crypto/index.js'));
vi.mock('@sealed/protocol/log', () => import('../../../protocol/src/log/index.js'));
vi.mock('@sealed/protocol/testing', () => import('../../../protocol/src/testing/index.js'));
vi.mock('@sealed/zk/node', () => import('../../../zk/src/node.js'));

import { keyIdOf, toB64u } from '@sealed/protocol/core';
import { newServerKey } from '@sealed/protocol/crypto';
import { verifyCheckpoint } from '@sealed/protocol/log';
import { KEY_FILE, loadSigner } from './index.js';

const dirs: string[] = [];
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'sealed-signer-'));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const clock = () => new Date('2026-01-15T10:30:00Z');

describe('signer', () => {
  it('the server key is created once with mode 0600 and reused on restart', () => {
    const dir = join(tmp(), 'data');
    const first = loadSigner({ dataDir: dir, clock });
    const path = join(dir, KEY_FILE);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    const bytes = readFileSync(path, 'utf8');
    const second = loadSigner({ dataDir: dir, clock });
    expect(readFileSync(path, 'utf8')).toBe(bytes);
    expect(second.keyId).toBe(first.keyId);
    expect(second.keyId).toMatch(/^[0-9a-f]{16}$/);
    expect(toB64u(second.pk)).toBe(toB64u(first.pk));
    const cp = first.checkpoint('0123456789abcdef', 3, 'a'.repeat(64));
    expect(cp).toMatchObject({ poll_id: '0123456789abcdef', size: 3, at: '2026-01-15T10Z', key_id: first.keyId });
    expect(verifyCheckpoint(cp, second.pk)).toBe(true);
  });

  it('a malformed key file stops startup instead of creating a new key', () => {
    const dir = tmp();
    const path = join(dir, KEY_FILE);
    const good = loadSigner({ dataDir: dir, clock });
    const original = readFileSync(path, 'utf8');
    const parsed = JSON.parse(original) as Record<string, string>;
    const stranger = newServerKey();
    const cases: Record<string, string> = {
      'not json': 'garbage',
      empty: '',
      'wrong shape': '[]',
      'missing secret': JSON.stringify({ ...parsed, sk: undefined }),
      'short secret': JSON.stringify({ ...parsed, sk: 'AAAA' }),
      'key id lies': JSON.stringify({ ...parsed, key_id: '0'.repeat(16) }),
      'public key from another pair': JSON.stringify({ ...parsed, pk: toB64u(stranger.pk), key_id: keyIdOf(stranger.pk) }),
    };
    for (const [name, text] of Object.entries(cases)) {
      writeFileSync(path, text, { mode: 0o600 });
      expect(() => loadSigner({ dataDir: dir, clock }), name).toThrow(/server key file/);
      expect(readFileSync(path, 'utf8'), name).toBe(text);
    }
    writeFileSync(path, original, { mode: 0o600 });
    expect(loadSigner({ dataDir: dir, clock }).keyId).toBe(good.keyId);
  });

  it('an unreadable key file stops startup', () => {
    if (process.getuid?.() === 0) return; // root reads everything
    const dir = tmp();
    loadSigner({ dataDir: dir, clock });
    chmodSync(join(dir, KEY_FILE), 0o000);
    expect(() => loadSigner({ dataDir: dir, clock })).toThrow(/cannot be read/);
  });
});
