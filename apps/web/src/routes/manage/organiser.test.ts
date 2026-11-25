import { describe, expect, it, vi } from 'vitest';
import { toB64u } from '../../../../../packages/protocol/src/core/index.js';
import { inviteHash } from '../../../../../packages/protocol/src/crypto/index.js';

// `npm test` runs before the build, so the package entry points do not exist yet.
vi.mock('@sealed/protocol/core', () => import('../../../../../packages/protocol/src/core/index.js'));
vi.mock('@sealed/protocol/crypto', () => import('../../../../../packages/protocol/src/crypto/index.js'));

const { buildInviteRows, buildOrganiserFile, copyAllText, parseOrganiserFile } = await import('./organiser');

const ID = '0123456789abcdef';
const ORIGIN = 'https://sealed.example';
const tokenBytes = (n: number) => new Uint8Array(16).fill(n);
const TOKENS = [1, 2, 3].map((n) => toB64u(tokenBytes(n)));
const SECRET = toB64u(new Uint8Array(32).fill(5));

describe('manage', () => {
  it('invite links are built from vault tokens and matched to joined state by hash', () => {
    // The server lists invites in its own order, so matching must go by hash, not by position.
    const admin = [
      { hash: inviteHash(tokenBytes(3)), joined: true },
      { hash: inviteHash(tokenBytes(1)), joined: false },
      { hash: inviteHash(tokenBytes(2)), joined: true },
    ];
    const rows = buildInviteRows(ID, ORIGIN, TOKENS, ['Ada', ''], admin);
    expect(rows.map((r) => r.link)).toEqual(TOKENS.map((t) => `${ORIGIN}/p/${ID}#i=${t}`));
    expect(rows.map((r) => r.joined)).toEqual([false, true, true]);
    expect(rows.map((r) => r.name)).toEqual(['Ada', 'Invite 2', 'Invite 3']);
    expect(rows[0]!.hash).toBe(inviteHash(tokenBytes(1)));
    // A token the server does not list counts as not joined.
    expect(buildInviteRows(ID, ORIGIN, TOKENS, [], [])[0]!.joined).toBe(false);
    expect(copyAllText(rows).split('\n')[0]).toBe(`Ada\t${ORIGIN}/p/${ID}#i=${TOKENS[0]}`);
  });

  it('organiser file round-trips', () => {
    const rows = buildInviteRows(ID, ORIGIN, TOKENS, ['Ada', 'Bo', 'Cy'], []);
    const file = buildOrganiserFile(ID, ORIGIN, SECRET, rows);
    expect(file.organiser_link).toBe(`${ORIGIN}/p/${ID}/manage#k=${SECRET}`);
    const restored = parseOrganiserFile(JSON.stringify(file, null, 2));
    expect(restored).toEqual({ pollId: ID, secret: SECRET, tokens: TOKENS, labels: ['Ada', 'Bo', 'Cy'] });
    expect(parseOrganiserFile('not json')).toBeUndefined();
    expect(parseOrganiserFile(JSON.stringify({ ...file, format: 'other' }))).toBeUndefined();
    expect(parseOrganiserFile(JSON.stringify({ ...file, organiser_link: `${ORIGIN}/p/${ID}/manage` }))).toBeUndefined();
  });
});
