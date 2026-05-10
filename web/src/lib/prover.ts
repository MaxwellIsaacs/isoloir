// Prover wrapper around @noir-lang/noir_js + @aztec/bb.js.
// Adapted from HANDOFF-FOR-FRONTEND.md §Full voter-side proving code.
import { bytesToField, bytesToHex, hexToBytes } from './hex'

// Noir + bb.js are dynamically imported to avoid running their
// module-init WASM fetch on pages that don't need the prover
// (bb.js fetches an inlined data-URL at import time, which Firefox
// blocks and which crashes eager imports).

let backend: any = null
let noir: any = null
let bb: any = null
let circuitJson: any = null
let initPromise: Promise<void> | null = null

// BN254 scalar field modulus.
const FR_MODULUS = 21888242871839275222246405745257275088548364400416034343698204186575808495617n

async function load(): Promise<void> {
  if (backend) return
  const [{ Noir }, aztec] = await Promise.all([
    import('@noir-lang/noir_js'),
    import('@aztec/bb.js'),
  ])
  const res = await fetch('/circuit/voter_chain_circuit.json')
  if (!res.ok) throw new Error('failed to load circuit artifact')
  circuitJson = await res.json()
  const threads = Math.max(1, Math.min(8, (navigator.hardwareConcurrency ?? 4) - 1))
  bb = await aztec.Barretenberg.new({ threads })
  backend = new aztec.UltraHonkBackend(circuitJson.bytecode, bb)
  noir = new Noir(circuitJson)
}

// Reduce a 32-byte big-endian buffer mod the BN254 scalar field.
function reduceBuf(b: Uint8Array): Uint8Array {
  let v = 0n
  for (const byte of b) v = (v << 8n) | BigInt(byte)
  v = ((v % FR_MODULUS) + FR_MODULUS) % FR_MODULUS
  const out = new Uint8Array(32)
  for (let i = 31; i >= 0; i--) { out[i] = Number(v & 0xffn); v >>= 8n }
  return out
}

export function initProver(): Promise<void> {
  if (!initPromise) initPromise = load()
  return initPromise
}

// pedersen_hash([...inputs]) using Barretenberg (matches circuit and server).
export async function pedersenHash(inputs: Uint8Array[]): Promise<Uint8Array> {
  await initProver()
  const reduced = inputs.map(reduceBuf)
  const resp = await bb.pedersenHash({ inputs: reduced, hashIndex: 0 })
  return resp.hash
}

export interface VoterIdentity {
  secret: Uint8Array
  commitment: Uint8Array
  secretHex: string
  commitmentHex: string
}

export async function generateIdentity(): Promise<VoterIdentity> {
  await initProver()
  const secret = reduceBuf(crypto.getRandomValues(new Uint8Array(32)))
  const commitment = await pedersenHash([secret])
  return {
    secret,
    commitment,
    secretHex: bytesToHex(secret),
    commitmentHex: bytesToHex(commitment),
  }
}

export async function restoreIdentity(secretHex: string): Promise<VoterIdentity> {
  await initProver()
  const secret = reduceBuf(hexToBytes(secretHex))
  const commitment = await pedersenHash([secret])
  return {
    secret,
    commitment,
    secretHex: bytesToHex(secret),
    commitmentHex: bytesToHex(commitment),
  }
}

export interface ProofResult {
  proof: string
  nullifier: string
  voterRoot: string
}

export async function generateVoteProof(args: {
  identity: VoterIdentity
  leafIndex: number
  merklePathHex: string[]
  voterRootHex: string
  electionIdHex: string
  choiceIndex: number
}): Promise<ProofResult> {
  await initProver()

  // Canonicalize every Field-typed input so Noir never sees a value >= modulus.
  const reduceHex = (h: string) => bytesToField(reduceBuf(hexToBytes(h)))
  const reduceBytes = (b: Uint8Array) => bytesToField(reduceBuf(b))

  const electionIdBytes = hexToBytes(args.electionIdHex)
  const nullifierBytes = await pedersenHash([args.identity.secret, electionIdBytes])

  const inputs: Record<string, any> = {
    secret: reduceBytes(args.identity.secret),
    leaf_index: args.leafIndex,
    merkle_path: args.merklePathHex.map(reduceHex),
    voter_root: reduceHex(args.voterRootHex),
    election_id: reduceHex(args.electionIdHex),
    nullifier: reduceBytes(nullifierBytes),
    choice_index: args.choiceIndex,
  }

  const { witness } = await noir!.execute(inputs)
  const proof = await backend.generateProof(witness)
  const proofBytes = (proof.proof ?? proof) as Uint8Array

  return {
    proof: bytesToHex(proofBytes instanceof Uint8Array ? proofBytes : new Uint8Array(proofBytes)),
    nullifier: bytesToHex(nullifierBytes),
    voterRoot: args.voterRootHex,
  }
}
