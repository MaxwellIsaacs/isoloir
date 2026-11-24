import { Barretenberg, UltraHonkBackend } from '@aztec/bb.js';
import { Noir } from '@noir-lang/noir_js';
import { CIRCUIT } from './circuit-info.js';
import { ZkBackendError, ZkInitError } from './errors.js';
import {
  assertFieldHex,
  b64uDecode,
  bytes32ToHex,
  hexToBytes32,
  isFieldHex,
  sha256Hex,
  type FieldHex,
} from './field.js';
import { SELFTEST_VECTOR } from './selftest-vector.js';

/** Length of an UltraHonk proof for this circuit (public inputs are carried separately). */
export const PROOF_BYTES = 14656;

export interface PublicInputs {
  root: FieldHex;
  scope: FieldHex;
  nullifier: FieldHex;
  signal: FieldHex;
}

export interface ProveInput extends PublicInputs {
  secret: FieldHex;
  leafIndex: number;
  path: FieldHex[];
}

export interface Zk {
  pedersen(inputs: FieldHex[]): Promise<FieldHex>;
  commitment(secret: FieldHex): Promise<FieldHex>;
  nullifier(secret: FieldHex, scope: FieldHex): Promise<FieldHex>;
  prove(input: ProveInput): Promise<Uint8Array>;
  verify(proof: Uint8Array, pub: PublicInputs): Promise<boolean>;
  destroy(): Promise<void>;
}

/** The raw bytes of the three committed artifact files. */
export interface ArtifactFiles {
  circuit: Uint8Array;
  vk: Uint8Array;
  manifest: Uint8Array;
}

export interface CoreOptions {
  /**
   * Worker threads for Barretenberg. One Barretenberg instance per Zk; proving peaks at
   * roughly 750 MB of memory, so do not create several of these on a small machine.
   */
  threads: number;
  /** Where bb.js finds (Node) or fetches (browser) the reference string. */
  crsPath?: string;
}

interface Manifest {
  circuit: string;
  noir: string;
  bb: string;
  source_sha256: string;
  bytecode_sha256: string;
  vk_sha256: string;
  public_inputs: string[];
  depth: number;
}

const dec = new TextDecoder();

function parseJson(bytes: Uint8Array, what: string): unknown {
  try {
    return JSON.parse(dec.decode(bytes));
  } catch {
    throw new ZkInitError(`${what} is not valid JSON`);
  }
}

function pubArray(pub: PublicInputs): FieldHex[] | null {
  if (typeof pub !== 'object' || pub === null) return null;
  const arr = [pub.root, pub.scope, pub.nullifier, pub.signal];
  return arr.every(isFieldHex) ? arr : null;
}

/** Builds a Zk from raw artifact bytes. Throws ZkInitError on any mismatch. */
export async function createZkCore(files: ArtifactFiles, opts: CoreOptions): Promise<Zk> {
  const manifest = parseJson(files.manifest, 'manifest.json') as Manifest;
  if (
    manifest === null ||
    typeof manifest !== 'object' ||
    typeof manifest.bytecode_sha256 !== 'string' ||
    typeof manifest.vk_sha256 !== 'string' ||
    manifest.bytecode_sha256 === '' ||
    manifest.vk_sha256 === ''
  ) {
    throw new ZkInitError('manifest.json is malformed');
  }
  if ((await sha256Hex(files.circuit)) !== manifest.bytecode_sha256) {
    throw new ZkInitError('circuit artifact does not match the manifest');
  }
  if ((await sha256Hex(files.vk)) !== manifest.vk_sha256) {
    throw new ZkInitError('verification key does not match the manifest');
  }
  if (manifest.bytecode_sha256 !== CIRCUIT.bytecode_sha256 || manifest.vk_sha256 !== CIRCUIT.vk_sha256) {
    throw new ZkInitError('manifest does not match the circuit this build was made for');
  }
  const program = parseJson(files.circuit, 'circuit artifact') as { abi?: unknown; bytecode?: unknown };
  if (typeof program.bytecode !== 'string' || typeof program.abi !== 'object' || program.abi === null) {
    throw new ZkInitError('circuit artifact is malformed');
  }

  let api: Barretenberg;
  try {
    api = await Barretenberg.new({
      threads: opts.threads,
      ...(opts.crsPath === undefined ? {} : { crsPath: opts.crsPath }),
    });
  } catch (e) {
    throw new ZkInitError(`proving backend failed to start: ${e instanceof Error ? e.message : String(e)}`);
  }
  let backend: UltraHonkBackend;
  try {
    backend = new UltraHonkBackend(program.bytecode, api);
    const vk = await backend.getVerificationKey();
    if ((await sha256Hex(vk)) !== manifest.vk_sha256) {
      throw new ZkInitError('verification key derived from the circuit does not match the manifest');
    }
  } catch (e) {
    await api.destroy().catch(() => undefined);
    if (e instanceof ZkInitError) throw e;
    throw new ZkInitError(`proving backend failed to build the verifier: ${e instanceof Error ? e.message : String(e)}`);
  }
  const noir = new Noir(program as unknown as ConstructorParameters<typeof Noir>[0]);

  const pedersen = async (inputs: FieldHex[]): Promise<FieldHex> => {
    if (!Array.isArray(inputs)) throw new TypeError('pedersen inputs must be an array');
    inputs.forEach((x, i) => assertFieldHex(x, `pedersen input ${i}`));
    const { hash } = await api.pedersenHash({ inputs: inputs.map(hexToBytes32), hashIndex: 0 });
    return bytes32ToHex(hash);
  };

  // The only place `true` can come from is backend.verifyProof below.
  const backendVerify = (proof: Uint8Array, inputs: FieldHex[]): Promise<boolean> =>
    backend.verifyProof({ proof, publicInputs: inputs });

  let healthy: Promise<boolean> | null = null;
  // A backend that throws on a malformed proof is not broken; one that throws on the
  // committed known-good proof is. Probe once, only after a throw.
  const backendWorks = (): Promise<boolean> => {
    healthy ??= (async () => {
      try {
        const v = SELFTEST_VECTOR;
        return (await backendVerify(b64uDecode(v.proof_b64u), [v.pub.root, v.pub.scope, v.pub.nullifier, v.pub.signal])) === true;
      } catch {
        return false;
      }
    })();
    return healthy;
  };

  return {
    pedersen,
    commitment: (secret) => pedersen([secret]),
    nullifier: (secret, scope) => pedersen([secret, scope]),

    async prove(input) {
      assertFieldHex(input.secret, 'secret');
      assertFieldHex(input.root, 'root');
      assertFieldHex(input.scope, 'scope');
      assertFieldHex(input.nullifier, 'nullifier');
      assertFieldHex(input.signal, 'signal');
      if (!Number.isInteger(input.leafIndex) || input.leafIndex < 0 || input.leafIndex >= 2 ** CIRCUIT.depth) {
        throw new RangeError('leafIndex out of range');
      }
      if (!Array.isArray(input.path) || input.path.length !== CIRCUIT.depth) {
        throw new RangeError(`path must have ${CIRCUIT.depth} elements`);
      }
      input.path.forEach((x, i) => assertFieldHex(x, `path[${i}]`));
      // Unsatisfiable witnesses make execute() throw, so this rejects instead of hanging.
      const { witness } = await noir.execute({
        secret: input.secret,
        leaf_index: input.leafIndex,
        merkle_path: input.path,
        voter_root: input.root,
        scope: input.scope,
        nullifier: input.nullifier,
        signal: input.signal,
      });
      const { proof } = await backend.generateProof(witness);
      return proof;
    },

    async verify(proof, pub) {
      if (!(proof instanceof Uint8Array) || proof.length !== PROOF_BYTES) return false;
      const inputs = pubArray(pub);
      if (inputs === null) return false;
      let ok: boolean;
      try {
        ok = await backendVerify(proof, inputs);
      } catch (e) {
        if (await backendWorks()) return false;
        throw new ZkBackendError(`verifier backend failed: ${e instanceof Error ? e.message : String(e)}`);
      }
      return ok === true;
    },

    async destroy() {
      await api.destroy();
    },
  };
}
