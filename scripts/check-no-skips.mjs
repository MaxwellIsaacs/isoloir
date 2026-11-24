// AGGREGATOR: written once by task 1.a. Only task 7.a may edit this file.
// Fails if any test file contains a skip, focus, todo, snapshot or the forbidden phrase.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', 'legacy', 'design', 'test-results', 'playwright-report', 'coverage']);
const FORBIDDEN = ['.skip(', '.fixme(', '.only(', 'test.todo', 'it.todo', 'toMatchSnapshot', 'toHaveScreenshot', 'manual check'];

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const p = join(dir, name);
    const s = statSync(p);
    if (s.isDirectory()) yield* walk(p);
    else yield p;
  }
}

const isTestFile = (rel) => /\.test\.[^/]+$/.test(rel) || /^e2e\/.*\.spec\.ts$/.test(rel);

const bad = [];
for (const file of walk(root)) {
  const rel = relative(root, file).split('\\').join('/');
  if (!isTestFile(rel)) continue;
  const lines = readFileSync(file, 'utf8').split('\n');
  lines.forEach((line, i) => {
    for (const word of FORBIDDEN) {
      if (line.includes(word)) bad.push(`${rel}:${i + 1}: contains "${word}"`);
    }
  });
}
if (bad.length) {
  console.error('check-no-skips: forbidden constructs found:\n' + bad.join('\n'));
  process.exit(1);
}
console.log('check-no-skips: ok');
