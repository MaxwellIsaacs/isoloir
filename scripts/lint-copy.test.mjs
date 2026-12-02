import { describe, expect, it } from 'vitest';
import { checkText, lintSource } from './lint-copy.mjs';

const lintTsx = (src) => lintSource('sample.tsx', src);

describe('lint-copy rules', () => {
  it('bar separator: fails on "Fast | simple", passes on plain copy', () => {
    expect(checkText('Fast | simple')).toContain('vertical bar used as a separator');
    expect(checkText('Fast and simple')).toEqual([]);
    expect(checkText('a || b')).toEqual([]);
  });
  it('em dash: fails, passes with a comma', () => {
    expect(checkText('Vote — then wait')).toContain('em dash');
    expect(checkText('Vote, then wait')).toEqual([]);
  });
  it('en dash: fails, passes with a hyphen', () => {
    expect(checkText('2020–2024')).toContain('en dash');
    expect(checkText('2020-2024')).toEqual([]);
  });
  it('emoji: fails, passes without', () => {
    expect(checkText('Done \u{1F389}')).toContain('emoji');
    expect(checkText('Done ©')).toEqual([]);
  });
  it.each(['seamless', 'powerful', 'elevate', 'unleash', 'revolutionary', 'military-grade', 'unhackable', 'trustless'])('banned word %s fails, plain copy passes', (w) => {
    expect(checkText(`A ${w} poll`).length).toBe(1);
    expect(checkText('A plain poll')).toEqual([]);
  });
  it('blockchain: fails alone, passes in "not a blockchain"', () => {
    expect(checkText('Built on a blockchain').length).toBe(1);
    expect(checkText('Isoloir is not a blockchain.')).toEqual([]);
  });
});

describe('lint-copy source scanning', () => {
  it('flags JSX text and string literals with line numbers', () => {
    const found = lintTsx('const a = <p>\n  Fast | simple\n</p>;\nconst b = "Vote — now";');
    expect(found.map((f) => f.line)).toEqual([2, 4]);
  });
  it('ignores imports, class names, data attributes, urls, code elements and copy-ok', () => {
    const src = [
      "import x from 'a | b';",
      'const a = <div className="a | b" data-x="a | b" title={/* copy-ok */ "a | b"}>',
      '  <code>a | b</code><pre>{"a | b"}</pre><a href="https://x.test/a | b">ok</a>',
      '</div>;',
      "const u = 'https://example.test/a';",
      "type T = 'a | b';",
    ].join('\n');
    expect(lintTsx(src)).toEqual([]);
  });
  it('treats non-code files as plain text, line by line', () => {
    expect(lintSource('x.txt', 'ok\nFast | simple').map((f) => f.line)).toEqual([2]);
  });
});

describe('lint-copy jargon rule, keyed by route directory', () => {
  it.each(['zero-knowledge', 'Merkle', 'nullifier', 'Pedersen', 'proof'])('%s fails on the main path and passes on the explainer pages', (w) => {
    const text = `Your ${w} was accepted`;
    for (const route of ['vote', 'home', 'create', 'results', 'manage', 'not-found', 'ui']) {
      expect(checkText(text, { route }).join()).toContain('jargon');
    }
    for (const route of ['how', 'honest', 'log', 'verify']) expect(checkText(text, { route })).toEqual([]);
  });
  it('matches whole words only and leaves a lone state name alone', () => {
    expect(checkText('Your proofing is done', { route: 'vote' })).toEqual([]);
    expect(checkText('proof', { route: 'vote' })).toEqual([]);
    expect(checkText('The proofs are checked', { route: 'vote' }).join()).toContain('jargon');
  });
  it('takes the route from the path of a source file and from the override', () => {
    const src = 'const a = "Your nullifier was accepted";';
    expect(lintSource('/x/apps/web/src/routes/vote/copy.ts', src).length).toBe(1);
    expect(lintSource('/x/apps/web/src/routes/how/copy.ts', src)).toEqual([]);
    expect(lintSource('/tmp/anything.ts', src, { route: 'vote' }).length).toBe(1);
    expect(lintSource('/tmp/anything.ts', src, { route: 'log' })).toEqual([]);
  });
  it('lets the dev aids and workers keep their words', () => {
    const src = 'const a = "The nullifier is a field element";';
    expect(lintSource('/x/apps/web/src/routes/prover-dev/index.tsx', src)).toEqual([]);
    expect(lintSource('/x/apps/web/src/prover/index.ts', src)).toEqual([]);
  });
});

describe('lint-copy length rule', () => {
  const long = 'word '.repeat(40).trim();
  it('fails on a string over 160 characters on the main path, passes at 160', () => {
    expect(long.length).toBeGreaterThan(160);
    expect(checkText(long, { route: 'vote' }).join()).toContain('over 160');
    expect(checkText('a'.repeat(160), { route: 'vote' })).toEqual([]);
  });
  it('passes the same string on the long-form pages', () => {
    for (const route of ['how', 'honest', 'log', 'verify']) expect(checkText(long, { route })).toEqual([]);
  });
  it('counts JSX text too', () => {
    const found = lintSource('/x/apps/web/src/routes/results/index.tsx', `const a = <p>${long}</p>;`);
    expect(found.length).toBe(1);
  });
});
