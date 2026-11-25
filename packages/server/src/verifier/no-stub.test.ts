import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const src = join(dirname(fileURLToPath(import.meta.url)), '..');

function sources(path: string): string[] {
  if (statSync(path).isFile()) return [path];
  return readdirSync(path).flatMap((n) => sources(join(path, n)));
}

describe('verifier source', () => {
  it('no stub verifier exists in server source', () => {
    const files = [...sources(join(src, 'verifier')), ...sources(join(src, 'ledger')), ...sources(join(src, 'signer')), join(src, 'compose.ts'), join(src, 'routes/health.ts')].filter(
      (f) => f.endsWith('.ts') && !f.endsWith('.test.ts'),
    );
    expect(files.length).toBeGreaterThan(4);
    const banned = /stub|always.?true|skip.?verif|insecure|NODE_ENV/i;
    for (const f of files) {
      const hits = readFileSync(f, 'utf8')
        .split('\n')
        .filter((l) => banned.test(l));
      expect(hits, f).toEqual([]);
    }
    // The only `true` a verifier call can return comes from the backend's own answer.
    const verifier = readFileSync(join(src, 'verifier/index.ts'), 'utf8');
    expect(verifier).toMatch(/return await zk\.verify\(/);
    expect(verifier).not.toMatch(/return true|=> true|process\.env/);
  });
});
