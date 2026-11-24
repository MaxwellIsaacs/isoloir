import { describe, expect, it, vi } from 'vitest';
import { makeReceipt } from '../../../../packages/protocol/src/testing/index.js';
import { buildAdminFragment, buildInviteFragment, parseFragment } from './fragment.js';
import { VaultUnavailable, createVault } from './vault.js';

// `npm test` runs before the build, so the package entry points (which point at dist) do not
// exist yet. Tests read the protocol sources directly, and the module under test gets the
// same source module for '@sealed/protocol/core'.
vi.mock('@sealed/protocol/core', () => import('../../../../packages/protocol/src/core/index.js'));

class MemoryStorage implements Storage {
  private m = new Map<string, string>();
  get length() { return this.m.size; }
  clear() { this.m.clear(); }
  getItem(k: string) { return this.m.get(k) ?? null; }
  key(i: number) { return [...this.m.keys()][i] ?? null; }
  removeItem(k: string) { this.m.delete(k); }
  setItem(k: string, v: string) { this.m.set(k, v); }
}

const ID = '0123456789abcdef';
const F = (n: number) => `0x${n.toString(16).padStart(64, '0')}`;

describe('vault', () => {
  it('vault round-trips each kind and treats corrupt values as absent', () => {
    const storage = new MemoryStorage();
    const vault = createVault(() => storage);
    expect(vault.get('admin', ID)).toBeUndefined();

    const admin = { admin_secret: 'abc_-', labels: ['a'], invite_tokens: ['tok'] };
    vault.set('admin', ID, admin);
    expect(vault.get('admin', ID)).toEqual(admin);
    expect(storage.getItem(`sealed/v1/${ID}/admin`)).toBeTruthy();

    const voter = {
      secret: F(5), bk_sk: 'sk', bk_pk: 'pk',
      joined: { index: 3, receipt: makeReceipt() },
      credential: { root: F(1), nullifier: F(2), bk_pk: 'pk', proof: 'pp' },
      cast: { receipt: makeReceipt({ seq: 9 }), at: '2026-01-01T00:00Z' },
    };
    vault.set('voter', ID, voter);
    expect(vault.get('voter', ID)).toEqual(voter);

    vault.set('receipts', ID, [makeReceipt()]);
    expect(vault.get('receipts', ID)).toEqual([makeReceipt()]);

    const next = vault.update('admin', ID, (cur) => ({ ...cur!, labels: ['b'] }));
    expect(next.labels).toEqual(['b']);
    expect(vault.get('admin', ID)?.labels).toEqual(['b']);

    expect(vault.listPolls()).toEqual([ID]);
    storage.setItem('sealed/v1/notapollid/admin', '{}');
    storage.setItem('other', '1');
    expect(vault.listPolls()).toEqual([ID]);

    storage.setItem(`sealed/v1/${ID}/admin`, '{not json');
    expect(vault.get('admin', ID)).toBeUndefined();
    storage.setItem(`sealed/v1/${ID}/admin`, JSON.stringify({ admin_secret: 5 }));
    expect(vault.get('admin', ID)).toBeUndefined();
    storage.setItem(`sealed/v1/${ID}/voter`, '"x"');
    expect(vault.get('voter', ID)).toBeUndefined();

    vault.remove('voter', ID);
    expect(storage.getItem(`sealed/v1/${ID}/voter`)).toBeNull();
  });

  it('surfaces storage failures as VaultUnavailable', () => {
    const broken = createVault(() => { throw new Error('denied'); });
    expect(() => broken.get('admin', ID)).toThrow(VaultUnavailable);
    expect(() => broken.listPolls()).toThrow(VaultUnavailable);
    const full = new MemoryStorage();
    full.setItem = () => { throw new Error('quota'); };
    expect(() => createVault(() => full).set('admin', ID, { admin_secret: 'a' })).toThrow(VaultUnavailable);
  });

  it('parses and builds fragments', () => {
    expect(parseFragment('#k=abc_-')).toEqual({ k: 'abc_-' });
    expect(parseFragment('#i=tok&k=sec')).toEqual({ i: 'tok', k: 'sec' });
    expect(parseFragment('#k=bad value')).toEqual({});
    expect(parseFragment('')).toEqual({});
    expect(buildAdminFragment('x')).toBe('#k=x');
    expect(buildInviteFragment('y')).toBe('#i=y');
  });
});
