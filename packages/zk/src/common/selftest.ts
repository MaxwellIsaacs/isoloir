import { ZkSelfTestError } from './errors.js';
import { b64uDecode, type FieldHex } from './field.js';
import { SELFTEST_VECTOR } from './selftest-vector.js';
import type { PublicInputs, Zk } from './zk.js';

export interface SelfTestVector {
  pub: PublicInputs;
  proof_b64u: string;
}

const FLIPPED: FieldHex = `0x${'00'.repeat(31)}2a`;

function other(x: FieldHex): FieldHex {
  return x === FLIPPED ? `0x${'00'.repeat(31)}2b` : FLIPPED;
}

/**
 * Fail-closed startup check: the committed known-good proof must verify, the same proof
 * with any one public input changed must not, and neither must a proof with one byte
 * flipped. Throws ZkSelfTestError on any deviation, including a backend that throws.
 */
export async function selfTest(zk: Zk, vector: SelfTestVector = SELFTEST_VECTOR): Promise<void> {
  try {
    const proof = b64uDecode(vector.proof_b64u);
    const { pub } = vector;
    if (!(await zk.verify(proof, pub))) throw new ZkSelfTestError('the committed proof does not verify');
    for (const key of ['root', 'scope', 'nullifier', 'signal'] as const) {
      if (await zk.verify(proof, { ...pub, [key]: other(pub[key]) })) {
        throw new ZkSelfTestError(`the proof verifies with a changed ${key}`);
      }
    }
    const bad = proof.slice();
    bad[Math.floor(bad.length / 2)]! ^= 1;
    if (await zk.verify(bad, pub)) throw new ZkSelfTestError('a proof with one flipped byte verifies');
  } catch (e) {
    if (e instanceof ZkSelfTestError) throw e;
    throw new ZkSelfTestError(`self-test could not run: ${e instanceof Error ? e.message : String(e)}`);
  }
}
