// Task 10.a: writes the release screenshots to docs/shots/ (light scheme, phone and desktop, plus
// two dark ones), then reports each file's size against the 400 KB limit.
//   npx tsx scripts/10.a-shots.mts            build if needed, shoot, check sizes
//   SEALED_SHOTS_OUT=/tmp/shots npx tsx ...   shoot somewhere else
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = process.env.SEALED_SHOTS_OUT ? resolve(process.env.SEALED_SHOTS_OUT) : join(root, 'docs/shots');
const LIMIT = 400 * 1024;
const MIN = 5000;

function run(cmd: string, args: string[]): void {
  const r = spawnSync(cmd, args, { cwd: root, stdio: 'inherit', env: { ...process.env, SEALED_SHOTS_OUT: out } });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

if (!existsSync(join(root, 'packages/server/dist/main.js')) || !existsSync(join(root, 'apps/web/dist/index.html'))) {
  run('npm', ['run', 'build']);
}
run(process.execPath, [join(root, 'node_modules/@playwright/test/cli.js'), 'test', '--config', 'scripts/10.a-shots/playwright.config.ts']);

// Quantise to an indexed palette when ImageMagick is installed; the painting wallpaper makes
// full colour PNGs of a page about a megabyte. Without it the shots stay as Chromium wrote them.
const magick = spawnSync('magick', ['-version'], { encoding: 'utf8' }).status === 0;
for (const f of readdirSync(out).filter((n) => n.endsWith('.png'))) {
  const file = join(out, f);
  if (!magick) break;
  // Always 256 colours; fewer only while the file is still near the limit.
  for (const colors of [256, 128, 64, 32]) {
    if (colors !== 256 && statSync(file).size <= LIMIT * 0.9) break;
    const tmp = `${file}.tmp.png`;
    if (spawnSync('magick', [file, '-strip', '-colors', String(colors), `PNG8:${tmp}`]).status !== 0) break;
    if (statSync(tmp).size < statSync(file).size) renameSync(tmp, file);
    else rmSync(tmp);
  }
}
if (!magick) process.stdout.write('ImageMagick not found: shots are not quantised\n');

const files = readdirSync(out).filter((f) => f.endsWith('.png')).sort();
let bad = 0;
for (const f of files) {
  const size = statSync(join(out, f)).size;
  const flag = size > LIMIT ? 'TOO BIG' : size < MIN ? 'TOO SMALL' : 'ok';
  if (flag !== 'ok') bad += 1;
  process.stdout.write(`${flag.padEnd(9)} ${String(size).padStart(8)}  ${f}\n`);
}
process.stdout.write(`${files.length} shots in ${out}\n`);
if (bad > 0 || files.length < 28) process.exit(1);
