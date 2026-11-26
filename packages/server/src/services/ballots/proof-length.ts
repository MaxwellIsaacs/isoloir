import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { fromB64u } from '@sealed/protocol/core';

let cached: number | undefined;

/** The byte length of a proof this circuit produces, read from the committed self-test vector. */
export function proofLength(): number {
  if (cached !== undefined) return cached;
  const path = ['../../../../zk/artifacts/selftest.json', '../../../../../zk/artifacts/selftest.json']
    .map((p) => fileURLToPath(new URL(p, import.meta.url)))
    .find((p) => existsSync(p));
  if (!path) throw new Error('the self-test vector was not found');
  const vector = JSON.parse(readFileSync(path, 'utf8')) as { proof_b64u: string };
  cached = fromB64u(vector.proof_b64u).length;
  return cached;
}
