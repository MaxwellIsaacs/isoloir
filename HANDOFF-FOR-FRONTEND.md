# VoterChain — Frontend Handoff

The backend is complete. This document is everything a new instance (or human)
needs to build the frontend from scratch without touching the Rust code.

---

## What this is

A cryptographically anonymous voting platform. The server can verify *that*
eligible people voted but cannot determine *how* any individual voted. This is
enforced by a ZK proof the voter generates locally in their browser — the
server sees the proof but cannot reverse it.

The key phrase for users: **"The operator sees results. Not who said what."**

---

## Running the backend

```bash
# From the workspace root
cargo run --package voter-chain-host

# The server starts on http://0.0.0.0:3000
# Set a custom circuit path if needed:
CIRCUIT_PATH=circuit/target/voter_chain_circuit.json cargo run --package voter-chain-host
```

The compiled circuit artifact lives at:
```
circuit/target/voter_chain_circuit.json   (75 KB, required at runtime)
```

The server sets `Cross-Origin-Opener-Policy: same-origin` and
`Cross-Origin-Embedder-Policy: require-corp` on every response. These are
required for multi-threaded Barretenberg WASM proving in browsers (2–4x
faster). Your dev server must also serve these headers, or the proving will
fall back to single-threaded (~2–5s vs ~1s).

---

## Election lifecycle

```
REGISTRATION → VOTING → CLOSED
```

The organizer drives state transitions:

1. **Create** election — gets `admin_token` and a list of `invite_codes`
2. **Distribute** invite codes to eligible voters (email, link, etc.)
3. Voters **register** by redeeming invite codes and submitting their commitment
4. Organizer **opens** voting — freezes the voter set, builds the Merkle tree
5. Voters **vote** — generate a ZK proof locally, submit it
6. Organizer **closes** the election
7. Anyone can **verify** the audit chain at any time

---

## Data types and encoding

All byte arrays travel as **lowercase hex strings**. There is no base64.

| Value | Type | Example length |
|-------|------|---------------|
| `election_id` | hex, 32 bytes | 64 chars |
| `commitment` | hex, 32 bytes | 64 chars |
| `nullifier` | hex, 32 bytes | 64 chars |
| `voter_root` | hex, 32 bytes | 64 chars |
| `merkle_path` entries | hex, 32 bytes each | 64 chars each |
| `proof` | hex, variable (~3–4 KB) | ~6000–8000 chars |

A "field element" in Noir/Barretenberg is a 32-byte big-endian integer on
the BN254 curve. When you read a field element value from `@aztec/bb.js`
(e.g. the result of `pedersenHash`), it is a `Uint8Array` of length 32.
Hex-encode it for the API.

---

## The ZK proof flow — the most important part

This is the core of the voter UX. Everything else is standard API work.

### What the circuit proves

Given **private** inputs the server never sees:
- `secret` — the voter's random 32-byte value, stored only in their browser
- `leaf_index` — their position in the Merkle tree
- `merkle_path` — 16 sibling hashes from their leaf to the root

The circuit proves to the server:
1. `commitment = pedersen_hash([secret])` is a leaf in the voter Merkle tree
2. `nullifier = pedersen_hash([secret, election_id])` is correctly derived

The **public** outputs that go into the proof and are visible to the server:
- `voter_root` — the Merkle root the voter proved against
- `election_id` — which election
- `nullifier` — the server stores this to block double-voting
- `choice_index` — what the voter chose (0-indexed into options array)

### NPM packages

```bash
npm install @noir-lang/noir_js @aztec/bb.js
```

Versions that match the compiled circuit (Nargo 1.0.0-beta.20 / bb 5.0.0-nightly):
```json
{
  "@noir-lang/noir_js": "^1.0.0-beta.20",
  "@aztec/bb.js": "^0.63.1"
}
```

Check the exact version the circuit was compiled with:
```bash
nargo --version   # 1.0.0-beta.20
bb --version      # 5.0.0-nightly.20260324
```

### Dev server config (Vite)

```js
// vite.config.js
import { defineConfig } from 'vite'
import { nodePolyfills } from 'vite-plugin-node-polyfills'

export default defineConfig({
  plugins: [nodePolyfills()],
  optimizeDeps: {
    esbuild: { target: 'esnext' },
  },
  server: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
})
```

### Full voter-side proving code

```typescript
import { Noir } from '@noir-lang/noir_js'
import { BarretenbergBackend, Fr } from '@aztec/bb.js'
import circuit from '/path/to/circuit/target/voter_chain_circuit.json'

// Call once per page load — reuse the instance.
let backend: BarretenbergBackend | null = null
let noir: Noir | null = null

async function initProver() {
  if (backend) return
  backend = new BarretenbergBackend(circuit, { threads: navigator.hardwareConcurrency })
  noir = new Noir(circuit, backend)
}

// Compute pedersen_hash([...inputs]) using the same implementation as the circuit.
// Used to derive commitment and nullifier before proof generation.
async function pedersenHash(inputs: Uint8Array[]): Promise<Uint8Array> {
  if (!backend) await initProver()
  return backend!.pedersenHash(inputs, 0)
}

// Convert a hex string to Uint8Array.
function hexToBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2)
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.slice(i, i + 2), 16)
  }
  return bytes
}

// Convert Uint8Array to hex string.
function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('')
}

// Convert Uint8Array to a Noir Field string ("0x..." or decimal).
// Noir expects Field inputs as decimal strings or "0x"-prefixed hex.
function bytesToField(bytes: Uint8Array): string {
  return '0x' + bytesToHex(bytes)
}

interface VoterIdentity {
  secret: Uint8Array       // 32 random bytes — NEVER send to server
  commitment: Uint8Array   // pedersen_hash([secret]) — send to server on register
  secretHex: string        // for localStorage / backup code display
}

// Generate a fresh voter identity. Call once per voter per device.
async function generateIdentity(): Promise<VoterIdentity> {
  await initProver()
  const secret = crypto.getRandomValues(new Uint8Array(32))
  const commitment = await pedersenHash([secret])
  return { secret, commitment, secretHex: bytesToHex(secret) }
}

// Restore identity from a backup code (hex string the voter saved).
async function restoreIdentity(secretHex: string): Promise<VoterIdentity> {
  await initProver()
  const secret = hexToBytes(secretHex)
  const commitment = await pedersenHash([secret])
  return { secret, commitment, secretHex }
}

interface ProofResult {
  proof: string            // hex-encoded proof bytes — send to server
  nullifier: string        // hex — send to server
  voterRoot: string        // hex — send to server (must match election's voter_root)
}

// Generate a ZK vote proof.
// merklePathHex: array of 16 hex strings from GET /api/elections/:id/path/:leaf_index
// voterRootHex: voter_root from the same response
// electionIdHex: 64-char hex from GET /api/elections/:id
// choiceIndex: 0-based index into election options
async function generateVoteProof(
  identity: VoterIdentity,
  leafIndex: number,
  merklePathHex: string[],
  voterRootHex: string,
  electionIdHex: string,
  choiceIndex: number,
): Promise<ProofResult> {
  await initProver()

  const electionIdBytes = hexToBytes(electionIdHex)

  // Compute nullifier = pedersen_hash([secret, election_id])
  const nullifierBytes = await pedersenHash([identity.secret, electionIdBytes])

  // Build circuit inputs.
  const inputs = {
    // Private
    secret: bytesToField(identity.secret),
    leaf_index: leafIndex,
    merkle_path: merklePathHex.map(h => bytesToField(hexToBytes(h))),
    // Public
    voter_root: bytesToField(hexToBytes(voterRootHex)),
    election_id: bytesToField(electionIdBytes),
    nullifier: bytesToField(nullifierBytes),
    choice_index: choiceIndex,
  }

  // Execute the circuit (generates witness).
  const { witness } = await noir!.execute(inputs)

  // Generate the UltraHonk proof.
  const { proof } = await backend!.generateProof(witness)

  return {
    proof: bytesToHex(proof),
    nullifier: bytesToHex(nullifierBytes),
    voterRoot: voterRootHex,
  }
}
```

### Proof generation time (rough estimates, browser, single-threaded)

| Threads | Time |
|---------|------|
| 1 (no COOP/COEP headers) | ~5–10s |
| 4–8 (with COOP/COEP headers) | ~1–3s |

This is why the UX should kick off proof generation immediately after the
voter clicks "Submit Vote", show a progress indicator, and let them stay on
the page while it runs.

---

## API reference

Base URL: `http://localhost:3000/api` (dev). All bodies are JSON.
All errors return `{ "error": "message" }`.

---

### POST `/api/elections`

Create a new election. Only the organizer calls this.

**Request:**
```json
{
  "question": "Should we adopt this proposal?",
  "options": ["Yes", "No", "Abstain"],
  "voter_count": 50
}
```

**Response 200:**
```json
{
  "election_id": "a3f8...64 hex chars...",
  "admin_token": "uuid-string",
  "invite_codes": ["uuid-1", "uuid-2", "...50 total"]
}
```

Save `admin_token` — it is not recoverable. Distribute `invite_codes` to
eligible voters through whatever channel you control.

---

### GET `/api/elections/:id`

Public. Fetch election metadata and current state.

**Response 200:**
```json
{
  "election_id": "a3f8...",
  "question": "Should we adopt this proposal?",
  "options": ["Yes", "No", "Abstain"],
  "state": "registration",
  "registered_voters": 12,
  "total_slots": 50,
  "total_votes": 0,
  "voter_root": null
}
```

`state` is one of `"registration"`, `"voting"`, `"closed"`.
`voter_root` is null until voting opens, then a 64-char hex string.

---

### POST `/api/elections/:id/register`

Voter redeems their invite code and registers their commitment.
Call this after generating a voter identity (`generateIdentity()`).

**Request:**
```json
{
  "invite_code": "uuid-from-organizer",
  "commitment": "64 hex chars — pedersen_hash([secret])"
}
```

**Response 200:**
```json
{
  "leaf_index": 7,
  "message": "registered — retrieve your Merkle path after voting opens"
}
```

Store `leaf_index` in localStorage alongside the secret. The voter needs it
to fetch their Merkle path later.

---

### GET `/api/elections/:id/path/:leaf_index`

Fetch the voter's Merkle path. Only available after the election is in
`"voting"` state.

**Response 200:**
```json
{
  "leaf_index": 7,
  "merkle_path": [
    "64-hex-sibling-0",
    "64-hex-sibling-1",
    "...16 entries total..."
  ],
  "voter_root": "64 hex chars"
}
```

Pass `merkle_path` and `voter_root` directly to `generateVoteProof()`.

---

### POST `/api/elections/:id/open`

Organizer only. Freezes the voter set, builds the Merkle tree, opens voting.

**Request:**
```json
{ "admin_token": "uuid" }
```

**Response 200:**
```json
{
  "voter_root": "64 hex chars",
  "registered_voters": 12,
  "message": "voting is now open"
}
```

---

### POST `/api/elections/:id/votes`

Submit a ZK vote proof. The server verifies it and records the vote.

**Request:**
```json
{
  "nullifier": "64 hex chars",
  "choice_index": 0,
  "voter_root": "64 hex chars",
  "proof": "hex-encoded proof bytes (~6000–8000 chars)"
}
```

**Response 200:**
```json
{ "accepted": true }
```

**Error responses:**
- `400` — malformed hex or out-of-range choice_index
- `409` — election not in voting state, or nullifier already used
- `422` — proof is cryptographically invalid

---

### GET `/api/elections/:id/results`

Public. Live tally.

**Response 200:**
```json
{
  "question": "Should we adopt this proposal?",
  "options": ["Yes", "No", "Abstain"],
  "state": "voting",
  "tally": { "Yes": 8, "No": 3, "Abstain": 1 },
  "total_votes": 12,
  "chain_valid": true,
  "chain_blocks": 3
}
```

---

### GET `/api/elections/:id/chain`

Public. Download the full audit chain for independent verification.

**Response 200:**
```json
{
  "election_id": "a3f8...",
  "question": "Should we adopt this proposal?",
  "chain_valid": true,
  "blocks": [
    {
      "index": 0,
      "timestamp": 0,
      "previous_hash": "0000...64 zeros",
      "hash": "abc1...",
      "vote_count": 0,
      "nullifiers": []
    },
    {
      "index": 1,
      "timestamp": 1745000000,
      "previous_hash": "abc1...",
      "hash": "def2...",
      "vote_count": 10,
      "nullifiers": ["aa01...", "bb02...", "..."]
    }
  ]
}
```

Blocks seal every 10 votes. `chain_valid: true` means no block has been
tampered with since the election was created.

---

### POST `/api/elections/:id/close`

Organizer only. Seals remaining votes into a final block, closes the election.

**Request:**
```json
{ "admin_token": "uuid" }
```

**Response 200:**
```json
{
  "message": "election closed",
  "total_votes": 12,
  "chain_valid": true
}
```

---

## Full voter flow (code sketch)

```typescript
const API = 'http://localhost:3000/api'

// ── 1. Voter opens invite link ──────────────────────────────────────────────

const electionId = new URLSearchParams(location.search).get('election')
const inviteCode = new URLSearchParams(location.search).get('code')

// ── 2. Generate identity (or restore from localStorage) ─────────────────────

let identity: VoterIdentity
const saved = localStorage.getItem(`voter:${electionId}:secret`)
if (saved) {
  identity = await restoreIdentity(saved)
} else {
  identity = await generateIdentity()
  localStorage.setItem(`voter:${electionId}:secret`, identity.secretHex)
}

// ── 3. Register commitment ──────────────────────────────────────────────────

const regResp = await fetch(`${API}/elections/${electionId}/register`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    invite_code: inviteCode,
    commitment: bytesToHex(identity.commitment),
  }),
}).then(r => r.json())

const leafIndex: number = regResp.leaf_index
localStorage.setItem(`voter:${electionId}:leaf_index`, String(leafIndex))

// Show: "You're registered. Come back when voting opens."

// ── 4. Voter returns when voting is open ────────────────────────────────────

const election = await fetch(`${API}/elections/${electionId}`).then(r => r.json())
// election.state === "voting" and election.voter_root is set

const storedLeaf = Number(localStorage.getItem(`voter:${electionId}:leaf_index`))
const pathResp = await fetch(
  `${API}/elections/${electionId}/path/${storedLeaf}`
).then(r => r.json())

// ── 5. Voter selects their choice ───────────────────────────────────────────

const choiceIndex = 0  // user picks from election.options

// ── 6. Generate proof in background ─────────────────────────────────────────

showToast("Generating your anonymous proof… (~2s)")

const { proof, nullifier, voterRoot } = await generateVoteProof(
  identity,
  storedLeaf,
  pathResp.merkle_path,
  pathResp.voter_root,
  electionId,
  choiceIndex,
)

// ── 7. Submit vote ───────────────────────────────────────────────────────────

const voteResp = await fetch(`${API}/elections/${electionId}/votes`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ nullifier, choice_index: choiceIndex, voter_root: voterRoot, proof }),
}).then(r => r.json())

if (voteResp.accepted) {
  showToast("Vote submitted. Your vote cannot be traced to you.")
  localStorage.removeItem(`voter:${electionId}:secret`)  // optional cleanup
}
```

---

## localStorage keys

| Key | Value | When to clear |
|-----|-------|--------------|
| `voter:{electionId}:secret` | 64 hex chars | After vote confirmed |
| `voter:{electionId}:leaf_index` | number string | After vote confirmed |

Show the voter their `secretHex` as a backup code during registration.
If they clear their browser before voting, they need the backup code to
restore their identity and retrieve their Merkle path.

---

## Pages to build

### Public

| Page | Route | Purpose |
|------|-------|---------|
| Home | `/` | Explain the platform, link to create/join |
| Election | `/election/:id` | Results + chain verification + vote CTA |
| Register | `/election/:id/register?code=...` | Redeem invite code |
| Vote | `/election/:id/vote` | Select choice + background proving + submit |

### Organizer (same app, gated by admin_token in localStorage)

| Page | Route | Purpose |
|------|-------|---------|
| Create | `/create` | New election form |
| Manage | `/election/:id/manage` | Open/close voting, share invite links |

---

## UX notes

**Proof generation toast:** The vote flow should kick off proof generation
immediately when the user confirms their choice, before waiting for them to
"confirm submission." The proof takes 1–5 seconds; let the user see a spinner
or progress message. The submit button can be grayed out while proving runs.
Do not block navigation — but do warn if they try to leave.

**Backup code:** Display the voter's `secretHex` as a 64-character code
during registration. Frame it as "your anonymous ballot stub — if you clear
this browser, you'll need it to vote." Store it in localStorage automatically
but tell the user.

**Chain verification:** The results page should have a "Verify this election"
button that downloads the chain JSON, runs verification client-side (pure JS
— no ZK needed, just hash-chaining), and shows a green checkmark or error.
This is the product's credibility mechanic. Make it prominent.

**State transitions:** Poll `GET /api/elections/:id` every 10s or use
a WebSocket if you add one. The voter needs to know when the election moves
from `"registration"` to `"voting"` so they can proceed.

---

## Known gaps to be aware of

**Merkle tree hash:** The server builds the Merkle tree using Barretenberg
Pedersen hash (via the `bb` binary) if `bb` is installed, and falls back to
SHA-256 if not. In the SHA-256 fallback, `voter_root` from the path endpoint
will not match what the Noir circuit expects, and proofs will fail. Ensure
`bb` is installed on the server before production use.
Install: `curl -L https://raw.githubusercontent.com/AztecProtocol/aztec-packages/master/barretenberg/cpp/scripts/install_bb.sh | bash`

**Persistence:** The server is in-memory only. All elections are lost on
restart. SQLite/Postgres persistence is the obvious next step.

**Admin auth:** `admin_token` is a UUID in a request body — no expiry, no
session management. Fine for a prototype; add proper auth before production.

**Rate limiting:** None. Add tower-http rate limiting middleware before
exposing this publicly.

---

## Project structure reference

```
voter_chain/
├── circuit/
│   ├── Nargo.toml
│   ├── src/main.nr              ← the ZK circuit
│   └── target/
│       └── voter_chain_circuit.json   ← compiled, required at runtime
├── core/                        ← shared Rust types (Election, Block, etc.)
├── host/
│   └── src/
│       ├── main.rs              ← Axum server entry point (port 3000)
│       ├── routes.rs            ← all API handlers
│       ├── state.rs             ← in-memory AppState
│       ├── verifier.rs          ← ZK proof verification via barretenberg-rs
│       ├── pedersen.rs          ← Pedersen Merkle tree builder
│       ├── bb.rs                ← finds the bb binary on PATH or ~/.bb/bb
│       └── error.rs             ← ApiError type
├── SPEC.md                      ← product spec, use cases, security model
└── HANDOFF-FOR-FRONTEND.md      ← this file
```
