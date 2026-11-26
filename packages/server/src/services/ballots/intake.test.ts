import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const source = readFileSync(new URL('./intake.ts', import.meta.url), 'utf8');

describe('ballot intake source', () => {
  it('intake has exactly one append call and it follows the verifier check', () => {
    const ballot = source.slice(source.indexOf('export async function acceptBallot'), source.indexOf('export async function acceptRevote'));
    expect(ballot.match(/ledger\.append\(/g)).toHaveLength(1);
    const check = ballot.indexOf('verdict !== true');
    const call = ballot.indexOf('verifyCredential(');
    const append = ballot.indexOf('ledger.append(');
    expect(call).toBeGreaterThan(0);
    expect(check).toBeGreaterThan(call);
    expect(append).toBeGreaterThan(check);
    expect(ballot.slice(check, append)).toContain("throw new SealedError('invalid_proof'");
    // the only other append in the file is the revote one
    expect(source.match(/ledger\.append\(/g)).toHaveLength(2);
    expect(source).not.toMatch(/process\.env|NODE_ENV|skip|bypass|stub/i);
  });
});
