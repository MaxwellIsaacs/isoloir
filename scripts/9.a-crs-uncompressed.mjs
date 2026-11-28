// Derives the reference string the browser provers load (task 9.a) from the vendored compressed
// one. bb.js's compressed decoder accepts nothing smaller than 2^17 points (4 MB), while an
// UltraHonk proof of the 32,768 gate sealed_ballot circuit needs 2^15 + 1 points. bb returns the
// decompressed points (64 bytes each) when it loads a compressed string; the first 2^15 + 1 of
// them are written to apps/web/public/crs/g1_uncompressed.dat (2 MB) and recorded in
// scripts/crs.manifest.json. Usage: node scripts/9.a-crs-uncompressed.mjs
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const crsDir = join(root, 'apps/web/public/crs');
const manifestPath = join(root, 'scripts/crs.manifest.json');

export const UNCOMPRESSED_NAME = 'g1_uncompressed.dat';
export const UNCOMPRESSED_POINTS = 2 ** 15 + 1;

/** Writes g1_uncompressed.dat from g1_compressed.dat and g2.dat; returns its manifest entry. */
export async function deriveUncompressed(compressedPoints) {
  const { Barretenberg } = await import('@aztec/bb.js');
  const g1 = new Uint8Array(readFileSync(join(crsDir, 'g1_compressed.dat')));
  const g2 = new Uint8Array(readFileSync(join(crsDir, 'g2.dat')));
  const api = await Barretenberg.new({ threads: 1, skipSrsInit: true });
  try {
    const res = await api.srsInitSrs({ pointsBuf: g1, numPoints: compressedPoints, g2Point: g2 });
    if (res.pointsBuf.length !== compressedPoints * 64) throw new Error(`bb returned ${res.pointsBuf.length} bytes, expected ${compressedPoints * 64}`);
    const out = Buffer.from(res.pointsBuf.subarray(0, UNCOMPRESSED_POINTS * 64));
    writeFileSync(join(crsDir, UNCOMPRESSED_NAME), out);
    return { name: UNCOMPRESSED_NAME, length: out.length, sha256: createHash('sha256').update(out).digest('hex') };
  } finally {
    await api.destroy();
  }
}

async function main() {
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const entry = await deriveUncompressed(manifest.srsSize);
  manifest.files = [...manifest.files.filter((f) => f.name !== UNCOMPRESSED_NAME), entry].sort((a, b) => a.name.localeCompare(b.name));
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`crs-uncompressed: ${entry.name} ${entry.length} bytes (${UNCOMPRESSED_POINTS} points)`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
