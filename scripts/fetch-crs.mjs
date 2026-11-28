// Vendors the reference string (CRS) that bb.js 5.3.0 fetches in the browser, so the voting page
// never calls a third party. Usage:
//   node scripts/fetch-crs.mjs           download the byte ranges below and write the manifest
//   node scripts/fetch-crs.mjs --check   verify the committed files against the manifest (no network)
//
// Downloaded (what bb.js would ask for, node_modules/@aztec/bb.js/dest/browser/crs/net_crs.js):
//   g1_compressed.dat      Range bytes=0-(srsSize*32-1)   2^17 points, the smallest the compressed decoder accepts
//   g2.dat                 the whole file (128 bytes)
// Derived (scripts/9.a-crs-uncompressed.mjs): g1_uncompressed.dat, the first 2^15 + 1 points in
// bb's 64 byte form. The browser provers load that file and g2.dat (apps/web/src/prover/srs.ts);
// the sealed_ballot circuit has 28,680 gates (32,768 dyadic), so 2^15 + 1 points are enough.
// bb.js's Grumpkin string (grumpkin_g1_v2.dat) is not vendored: only its recursive flavours use it (task 9.a).
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { UNCOMPRESSED_NAME, UNCOMPRESSED_POINTS, deriveUncompressed } from './9.a-crs-uncompressed.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'apps/web/public/crs');
const manifestPath = join(root, 'scripts/crs.manifest.json');
const HOSTS = ['https://crs.aztec-cdn.foundation', 'https://crs.aztec-labs.com'];
export const SRS_SIZE = 2 ** 17;

const FILES = [
  { name: 'g1_compressed.dat', length: SRS_SIZE * 32 },
  { name: 'g2.dat', length: null },
];
const DERIVED = [{ name: UNCOMPRESSED_NAME, length: UNCOMPRESSED_POINTS * 64 }];

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

async function download(file) {
  let lastError;
  for (const host of HOSTS) {
    try {
      const headers = file.length === null ? {} : { Range: `bytes=0-${file.length - 1}` };
      const res = await fetch(`${host}/${file.name}`, { headers });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (file.length !== null && buf.length !== file.length) throw new Error(`got ${buf.length} bytes, wanted ${file.length}`);
      return buf;
    } catch (e) {
      lastError = e;
    }
  }
  throw new Error(`cannot download ${file.name}: ${lastError instanceof Error ? lastError.message : lastError}`);
}

function check() {
  if (!existsSync(manifestPath)) {
    console.error('fetch-crs: scripts/crs.manifest.json is missing');
    return 1;
  }
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  let bad = 0;
  for (const f of [...FILES, ...DERIVED]) {
    if (!manifest.files.some((m) => m.name === f.name)) {
      console.error(`fetch-crs: ${f.name} is not in the manifest`);
      bad++;
    }
  }
  for (const m of manifest.files) {
    const p = join(outDir, m.name);
    if (!existsSync(p)) {
      console.error(`fetch-crs: ${m.name} is missing`);
      bad++;
      continue;
    }
    const buf = readFileSync(p);
    if (buf.length !== m.length) {
      console.error(`fetch-crs: ${m.name} has ${buf.length} bytes, manifest says ${m.length}`);
      bad++;
    } else if (sha256(buf) !== m.sha256) {
      console.error(`fetch-crs: ${m.name} sha256 does not match the manifest`);
      bad++;
    }
  }
  if (bad === 0) console.log(`fetch-crs: ${manifest.files.length} files match the manifest`);
  return bad === 0 ? 0 : 1;
}

async function main() {
  if (process.argv.includes('--check')) process.exit(check());
  mkdirSync(outDir, { recursive: true });
  const files = [];
  for (const f of FILES) {
    const buf = await download(f);
    writeFileSync(join(outDir, f.name), buf);
    files.push({ name: f.name, length: buf.length, sha256: sha256(buf) });
    console.log(`fetch-crs: ${f.name} ${buf.length} bytes`);
  }
  const derived = await deriveUncompressed(SRS_SIZE);
  files.push(derived);
  console.log(`fetch-crs: ${derived.name} ${derived.length} bytes (derived)`);
  writeFileSync(manifestPath, `${JSON.stringify({ srsSize: SRS_SIZE, files }, null, 2)}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
