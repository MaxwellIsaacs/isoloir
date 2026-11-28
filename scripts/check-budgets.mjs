// Fails when the files index.html loads eagerly are over budget, or when a route's first-load
// payload (document, eager and route chunks, stylesheets, fonts) is over its budget (task 9.a).
import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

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

// Route payloads: what a first visit transfers before the page is interactive, measured as the
// server sends it (brotli for html, js and css; fonts as they are, they are already compressed).
const brotli = (buf) => brotliCompressSync(buf, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length;
const manifestPath = join(dist, '.vite/manifest.json');
if (budgets.routes && !existsSync(manifestPath)) {
  console.error(`check-budgets: ${manifestPath} is missing; build with manifest: true`);
  process.exit(1);
}
const manifest = budgets.routes ? JSON.parse(readFileSync(manifestPath, 'utf8')) : {};
const LAZY = /prover|worker|barretenberg|wasm|acvm|noirc/i;
function closure(entry) {
  const js = new Set();
  const css = new Set();
  const seen = new Set();
  const visit = (key) => {
    if (seen.has(key)) return;
    seen.add(key);
    const chunk = manifest[key];
    if (!chunk) return;
    if (!LAZY.test(chunk.file)) js.add(chunk.file);
    for (const c of chunk.css ?? []) css.add(c);
    for (const dep of chunk.imports ?? []) visit(dep);
  };
  visit(entry);
  return { js: [...js], css: [...css] };
}
const sizeOf = (rel, compressed) => {
  const file = join(dist, rel.replace(/^\//, ''));
  if (!existsSync(file)) {
    console.error(`check-budgets: ${rel} is in the manifest or budgets but missing from dist`);
    process.exit(1);
  }
  const buf = readFileSync(file);
  return compressed ? brotli(buf) : buf.length;
};
for (const [name, route] of Object.entries(budgets.routes ?? {})) {
  if (!manifest[route.entry]) {
    console.error(`check-budgets: route ${name}: ${route.entry} is not in the manifest`);
    failed = true;
    continue;
  }
  const parts = [];
  parts.push(['index.html', brotli(Buffer.from(html))]);
  for (const ref of refs) parts.push([ref, sizeOf(ref, true)]);
  const c = closure(route.entry);
  for (const f of c.js) if (!refs.has(`/${f}`)) parts.push([f, sizeOf(f, true)]);
  for (const f of c.css) if (!refs.has(`/${f}`)) parts.push([f, sizeOf(f, true)]);
  for (const f of budgets.fonts ?? []) parts.push([f, sizeOf(f, false)]);
  const bytes = parts.reduce((n, [, b]) => n + b, 0);
  const verdict = bytes > route.maxCompressedBytes ? 'OVER' : 'ok';
  console.log(`route ${name}: ${bytes} bytes compressed of ${route.maxCompressedBytes} (${verdict})`);
  if (verdict === 'OVER') {
    for (const [f, b] of parts) console.error(`  ${String(b).padStart(8)}  ${f}`);
    console.error(`check-budgets: route ${name} first load is ${bytes} bytes, over ${route.maxCompressedBytes}`);
    failed = true;
  }
}
process.exit(failed ? 1 : 0);
