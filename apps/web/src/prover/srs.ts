// The reference string (SRS) the browser provers load, self-hosted under /crs/ (task 9.a).
//
// bb.js's own setup would fetch 2^17 compressed BN254 points (4 MB, the smallest size its
// compressed decoder accepts) plus a 4 MB Grumpkin string that only its recursive flavours use.
// The sealed_ballot circuit has 32,768 dyadic gates and an UltraHonk proof needs one point more
// than that, so the vendored file holds the first 2^15 + 1 points in bb's uncompressed form
// (64 bytes each, 2 MB) and the Grumpkin string is not fetched at all: a phone on a slow link
// downloads 6 MB less before it can prove. `scripts/9.a-crs-uncompressed.mjs` derives the file
// from the compressed one; `node scripts/fetch-crs.mjs --check` verifies it against the manifest.
import { Barretenberg } from '@aztec/bb.js';

export const SRS_POINTS = 2 ** 15 + 1;
export const SRS_FILES = { g1: '/crs/g1_uncompressed.dat', g2: '/crs/g2.dat' } as const;

async function bytes(url: string): Promise<Uint8Array> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`prover: ${url} answered ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

/** Makes every `Barretenberg.new` in this worker load the self-hosted SRS instead of bb.js's. */
export function installSelfHostedSrs(): void {
  const originalNew = Barretenberg.new.bind(Barretenberg);
  Barretenberg.new = (async (options = {}) => {
    const api = await originalNew({ ...options, skipSrsInit: true });
    const [g1, g2] = await Promise.all([bytes(SRS_FILES.g1), bytes(SRS_FILES.g2)]);
    if (g1.byteLength !== SRS_POINTS * 64) throw new Error(`prover: ${SRS_FILES.g1} has ${g1.byteLength} bytes, expected ${SRS_POINTS * 64}`);
    await api.srsInitSrs({ pointsBuf: g1, numPoints: SRS_POINTS, g2Point: g2 });
    return api;
  }) as typeof Barretenberg.new;
}
