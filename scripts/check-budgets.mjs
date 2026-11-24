// Fails when the files index.html loads eagerly are over budget. Lazy chunks are not limited here.
import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dist = resolve(process.argv[2] ?? join(root, 'apps/web/dist'));
const budgets = JSON.parse(readFileSync(join(root, 'scripts/budgets.json'), 'utf8'));
const indexPath = join(dist, 'index.html');
if (!existsSync(indexPath)) {
  console.error(`check-budgets: ${indexPath} does not exist, build the web app first`);
  process.exit(1);
}
const html = readFileSync(indexPath, 'utf8');
const refs = new Set();
for (const tag of html.match(/<(script|link)\b[^>]*>/gi) ?? []) {
  const isScript = /^<script/i.test(tag) && /type=["']?module/i.test(tag);
  const isLink = /^<link/i.test(tag) && /rel=["']?(modulepreload|stylesheet)/i.test(tag);
  if (!isScript && !isLink) continue;
  const m = tag.match(/(?:src|href)=["']?([^"'\s>]+)/i);
  if (m && m[1] && !/^[a-z]+:\/\//i.test(m[1])) refs.add(m[1]);
}

const rows = [];
for (const ref of refs) {
  const file = join(dist, ref.replace(/^\//, ''));
  if (!existsSync(file)) {
    console.error(`check-budgets: ${ref} is referenced by index.html but missing`);
    process.exit(1);
  }
  const buf = readFileSync(file);
  rows.push({ file: ref, raw: buf.length, gzip: gzipSync(buf).length });
}
const total = rows.reduce((n, r) => n + r.gzip, 0);
const kb = (n) => (n / 1024).toFixed(1).padStart(7);
console.log('eager file'.padEnd(40), '    raw KB', '  gzip KB');
for (const r of rows) console.log(r.file.padEnd(40), kb(r.raw), ' ', kb(r.gzip));
console.log('total'.padEnd(40), kb(rows.reduce((n, r) => n + r.raw, 0)), ' ', kb(total));
console.log(`budget: total ${budgets.eagerTotalGzipKB} KB gzip, single chunk ${budgets.eagerChunkGzipKB} KB gzip`);

let failed = false;
if (total > budgets.eagerTotalGzipKB * 1024) {
  console.error(`check-budgets: eager total ${kb(total).trim()} KB is over ${budgets.eagerTotalGzipKB} KB`);
  failed = true;
}
for (const r of rows) {
  if (r.gzip > budgets.eagerChunkGzipKB * 1024) {
    console.error(`check-budgets: ${r.file} is ${kb(r.gzip).trim()} KB gzip, over ${budgets.eagerChunkGzipKB} KB`);
    failed = true;
  }
}
process.exit(failed ? 1 : 0);
