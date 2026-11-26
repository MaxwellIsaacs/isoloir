// Text scan used by the source audit: finds `return true` (or an arrow that yields `true`) inside any
// function whose name contains "verify". A line may opt out with the annotation `// verified-by-backend`.
// It is deliberately simple and conservative; it works on text, not on a syntax tree.

export const ANNOTATION = '// verified-by-backend';

const HEADS: RegExp[] = [
  /\bfunction\s*\*?\s*(\w*verify\w*)/i,
  /\b(?:const|let|var)\s+(\w*verify\w*)\s*(?::[^=]+)?=/i,
  /^\s*(?:(?:public|private|protected|static|async|get)\s+)*(\w*verify\w*)\s*\([^)]*\)\s*(?::\s*[^{]+)?\{/i,
  /^\s*(\w*verify\w*)\s*:\s*(?:async\s*)?(?:function|\(|\w+\s*=>)/i,
  /^\s*(?:async\s+)?(\w*verify\w*)\s*\(/i,
];

const BAD = /\breturn\s+true\b|=>\s*true\b|\breturn\s+Promise\.resolve\(\s*true\s*\)/;

export interface Hit {
  line: number;
  fn: string;
  text: string;
}

export function scanVerifyTrue(source: string): Hit[] {
  const lines = source.split('\n');
  const hits: Hit[] = [];
  const seen = new Set<number>();
  for (let i = 0; i < lines.length; i++) {
    const head = lines[i]!;
    let name: string | undefined;
    for (const re of HEADS) {
      const m = re.exec(head);
      if (m) {
        name = m[1];
        break;
      }
    }
    if (!name || /^\s*(\/\/|\*)/.test(head)) continue;
    // Walk from the head line until its braces balance (or the statement ends on the same line).
    let depth = 0;
    let opened = false;
    for (let j = i; j < lines.length; j++) {
      const text = lines[j]!;
      if (BAD.test(text) && !text.includes(ANNOTATION) && !seen.has(j)) {
        seen.add(j);
        hits.push({ line: j + 1, fn: name, text: text.trim() });
      }
      for (const ch of text.replace(/\/\/.*$/, '').replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '""')) {
        if (ch === '{') {
          depth++;
          opened = true;
        } else if (ch === '}') depth--;
      }
      if (opened && depth <= 0) break;
      if (!opened && /[;,]\s*$/.test(text) && j > i) break;
      if (!opened && j === i && /;\s*$/.test(text)) break;
      if (j - i > 200) break;
    }
  }
  return hits.sort((a, b) => a.line - b.line);
}
