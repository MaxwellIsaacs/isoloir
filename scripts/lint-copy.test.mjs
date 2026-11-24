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
    expect(checkText('Sealed is not a blockchain.')).toEqual([]);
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
