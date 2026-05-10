# VoterChain — Project Specification

## Vision

A cryptographically anonymous polling service where the operator can verify
*that* eligible people voted, but cannot determine *how* any individual voted.
Not "trust us, it's anonymous." Provably anonymous, with the math publicly
auditable.

The core insight: the most important votes are the ones where people fear
the person asking. Union organizers, students rating professors, tenants
organizing against a landlord, employees rating management. Every existing
survey tool has the same flaw — the admin sees everything. This one cannot,
by construction.

Eligibility is invite-only. Scarcity of eligibility is what makes results
meaningful. Public polls get gamed. Invite-only polls represent real
stakeholders with skin in the game, which is when people vote what they
actually believe.

---

## Core Properties

1. **Provable anonymity** — the server stores `(nullifier, choice, proof)`.
   There is no data that links a vote to a voter. This is enforced by the
   cryptographic protocol, not by policy.

2. **Verifiable integrity** — the vote chain is publicly downloadable.
   Anyone can verify no votes were altered, added, or removed after
   submission. The operator cannot silently change results.

3. **Double-vote prevention** — each voter's nullifier is deterministically
   derived from their secret and the election ID. Submitting twice produces
   the same nullifier, which the server rejects.

4. **Operator-blind eligibility** — the operator controls *who* is invited
   (the voter roll), but is cryptographically excluded from knowing *how*
   anyone voted. This mirrors how legitimate elections work: someone manages
   the voter rolls, but the ballot is secret.

5. **No blockchain fees** — runs on a standard web server. No Ethereum, no
   gas, no wallets required. The "blockchain" is a tamper-evident audit log,
   not a distributed ledger.

6. **Embeddable and pluggable** — polls can be embedded in existing civic
   tech platforms, community tools, or websites via API or iframe. The
   cryptographic guarantees travel with it.

---

## The Authenticity Problem

Public polls are not usable for anything that matters. They are susceptible
to Sybil attacks, coordinated brigading, and casual manipulation by people
who are not stakeholders. Low stakes produce low-authenticity votes — people
click whatever, or vote strategically, because it costs nothing.

Invite-only is the correct model for high-stakes questions. The operator
knows the stakeholder group and controls eligibility. That is a meaningful
constraint. The cryptographic layer then ensures that even the operator
cannot surveil how those stakeholders voted.

The combination — controlled eligibility + provable anonymity — is what makes
results trustworthy. It is also what makes people vote honestly. When the
result actually matters to you and you know your vote cannot be traced, you
vote what you believe.

---

## Use Cases

### Tier 1 — High Stakes, High Need for Anonymity

These are the core use cases. The operator is someone voters might fear, and
the result has real consequences.

- **Union and labor organizing** — workers signal support for organizing,
  collective bargaining positions, or strike authorization. Many jurisdictions
  require ballot secrecy by law. Management cannot learn how individuals voted.

- **Employee feedback on management** — "does your manager create a safe
  environment?" HR running a SurveyMonkey poll is a contradiction in terms.
  This is a genuine anonymous signal.

- **Student evaluations of faculty** — professors control grades. Existing
  evaluation systems are nominally anonymous but university administrators
  have access. This provides a cryptographic guarantee students can verify
  themselves.

- **Tenant organizing** — tenants vote on whether to collectively negotiate
  with a landlord, pursue legal action, or form a union. The landlord cannot
  learn who voted which way.

- **Whistleblower-adjacent signals** — "how many of us have experienced X"
  inside an organization. Not an accusation mechanism, but a verifiable
  signal that something is happening. Journalists and advocates can cite the
  methodology.

- **Support group and community decisions** — any group with a facilitator
  where member safety requires anonymity from that facilitator.

### Tier 2 — Governance and Coordination

Lower personal risk, but results need to be trusted by all parties.

- **Open source project governance** — should we adopt this RFC, deprecate
  this API, accept this contributor. No wallets, no gas, just invite links to
  contributors.

- **DAO / community governance** — without requiring crypto literacy. Anyone
  with an invite link can participate.

- **Nonprofit and cooperative decisions** — small organizations that cannot
  afford dedicated voting platforms, or do not trust them.

- **Conference and event feedback** — speaker ratings that are actually
  anonymous. Not "anonymous unless someone checks the response timestamps
  against the attendance log."

- **Academic research surveys** — IRB-compliant data collection where
  cryptographic anonymity is a methodological guarantee, not a promise.

### Tier 3 — Plug-in / Embedded

The poll as a component inside something larger.

- **Civic tech platforms** (Decidim, Consul, etc.) — embed an anonymous
  "what do you actually think" signal alongside formal deliberation.

- **Community forums and platforms** — any community that runs a forum wants
  to occasionally take a pulse. This provides verifiable anonymity.

- **News and journalism** — embed a poll in a story, invite verified
  subscribers or sources to weigh in. The methodology is publishable.

- **Personal projects / "do you X"** — lightweight, low-ceremony polls for
  any question where the asker genuinely wants honest answers.

---

## Security Model

### What the server knows
- The list of invite codes that were redeemed (not who redeemed them if
  registration is anonymous)
- The set of public commitments (one per voter, derived from their secret)
- The Merkle root of those commitments
- For each vote: `(nullifier, choice, ZK proof, timestamp)`
- Aggregate results

### What the server cannot know
- Which commitment belongs to which voter
- Which nullifier maps to which commitment (the ZK proof hides this)
- How any individual voted

### Threat model

**Operator curiosity** — operator wants to know how specific voters voted.
Mitigated: the protocol makes this cryptographically impossible once the
vote is submitted. The operator cannot reverse the nullifier to an identity
without the voter's secret.

**Operator manipulation** — operator wants to inject fake votes or remove
real ones. Mitigated: the public audit chain. Anyone can download and verify
the chain. Injecting a vote requires a valid ZK proof, which requires
knowledge of a secret in the voter roll.

**Voter impersonation** — attacker tries to vote as another voter. Mitigated:
requires knowledge of the voter's secret key.

**Double voting** — voter tries to vote twice. Mitigated: nullifiers are
deterministic and unique per (voter, election). Second submission produces
the same nullifier and is rejected.

**Invite code theft** — someone intercepts an invite link before the intended
voter uses it. Partial mitigation: invite codes are single-use and burned on
registration. If stolen and used, the intended voter cannot register — the
organizer would need to revoke and reissue. This is a known limitation.

**Spoofing / non-stakeholder votes** — ineligible people voting. Mitigated:
invite-only eligibility. The organizer controls the voter roll. This is the
same trust assumption as any managed election.

**Low-stakes gaming** — voters casting insincere votes because there are no
consequences. Architectural mitigation: invite-only limits this to actual
stakeholders. Social mitigation: use cases with real consequences select for
sincere voting. This is a social problem that cannot be fully solved
cryptographically.

### What this is NOT

- Not a trustless, decentralized system. One server runs the election.
- Not a replacement for legally binding elections.
- Not anonymous from a sophisticated network adversary who can correlate
  IP addresses and timing (use Tor for that level of threat).
- Not a secret ballot in the legal sense.

---

## Anonymity Protocol

### Registration (before voting opens)

1. Organizer creates an election: question, options, voting window,
   voter count (N).
2. Server generates N single-use invite codes.
3. Organizer distributes invite codes through whatever channel they control
   (email, message, posting in a community).
4. Voter opens invite link in browser.
5. **Browser generates a random 32-byte secret.** This never leaves the
   device.
6. Browser derives a public commitment: `commitment = hash(secret)`.
7. Browser sends `(invite_code, commitment)` to the server.
8. Server marks the invite code as used, appends commitment to the voter
   roll. Server does not store the secret.
9. Voter is shown their secret as a backup code. It is stored in
   `localStorage`. If they clear their browser, they need the backup code.
10. Registration closes. Server finalizes the Merkle tree of commitments.

The server now has a list of commitments but cannot link any commitment to
a specific invite code recipient (unless the organizer tracked which code
went to which person — which is outside the protocol).

### Voting

1. Voter opens the election in their browser.
2. Browser retrieves the voter's secret from `localStorage` (or voter
   enters backup code).
3. Voter selects their choice.
4. Browser begins generating a ZK proof with:
   - **Private inputs**: secret key, Merkle path proving commitment is in
     the voter roll
   - **Public inputs**: Merkle root, election ID, choice,
     `nullifier = hash(secret, election_id)`
5. The proof asserts: "I know a secret whose commitment is in this Merkle
   tree, and this nullifier is correctly derived from that secret and this
   election."
6. Background toast: "Generating your anonymous proof... (~60 seconds)"
7. Proof completes. Browser submits `(nullifier, choice, proof)`.
8. Server verifies:
   - ZK proof is valid against the Merkle root
   - Nullifier has not been seen before
9. Vote is accepted and appended to the chain.
10. Toast: "Vote submitted. Your vote cannot be traced to you."

### Why the nullifier is the key primitive

The nullifier ties double-vote prevention to the anonymity guarantee.
It is deterministic (same voter + same election = same nullifier, always),
so the server can detect duplicates. But it is a one-way function — given the
nullifier, you cannot reverse it to find the secret or the commitment. The
ZK proof proves the nullifier is correctly formed without revealing the
inputs.

---

## ZK Proof System: RISC Zero

RISC Zero allows writing the guest program in normal Rust. The guest program
runs inside a zkVM and produces a proof that it executed correctly. This is
the most pragmatic path for a Rust project: no circuit DSL, no arkworks
boilerplate, just Rust logic.

### Guest program (runs in zkVM, produces proof)

```
Inputs (private):
  - secret: [u8; 32]
  - merkle_path: Vec<[u8; 32]>   (sibling hashes from leaf to root)
  - leaf_index: u32

Inputs (public, committed to in the proof):
  - merkle_root: [u8; 32]
  - election_id: [u8; 32]
  - choice: String

Computation:
  1. commitment = sha256(secret)
  2. Verify merkle_path: walking from commitment up to root produces merkle_root
  3. nullifier = sha256(secret || election_id)
  4. Output (public journal): (nullifier, choice, merkle_root, election_id)
```

The host (server or browser) verifies the proof receipt and reads the public
journal. If the proof is valid, the journal is trustworthy.

### Proof generation location

Proofs are generated **client-side in the browser** using RISC Zero compiled
to WASM. The voter's secret never leaves their device. Proof generation takes
approximately 30–90 seconds in a browser.

This is the honest version. The UX handles this by treating proof generation
as a background task — the voter can navigate the site while it runs, and
receives a toast notification on completion.

For the SwiftUI app, the Rust guest/host code compiles to a native library
via FFI. Proof generation on device is significantly faster (~5–15 seconds).

---

## Architecture

```
┌─────────────────────────────────────────────────┐
│  Browser                                         │
│                                                  │
│  risc0-zkvm (WASM)  ←  guest program            │
│  - proof generation                              │
│  - runs on voter's device                        │
│  - secret never transmitted                      │
│                                                  │
│  Web UI                                          │
│  - election browsing                             │
│  - registration flow                             │
│  - vote + background proof gen                  │
│  - toast notifications                           │
│  - chain verification UI                         │
└──────────────────┬──────────────────────────────┘
                   │  HTTPS / JSON
┌──────────────────▼──────────────────────────────┐
│  Axum Web Server (Rust)                          │
│                                                  │
│  POST /elections          create election        │
│  GET  /elections/:id      election details       │
│  POST /elections/:id/register  register voter    │
│  POST /elections/:id/votes     submit vote+proof │
│  GET  /elections/:id/results   live results      │
│  GET  /elections/:id/chain     full audit chain  │
│  POST /elections/:id/close     close registration│
│                                                  │
│  risc0-zkvm (host)  — proof verification        │
│                                                  │
└──────────────────┬──────────────────────────────┘
                   │
┌──────────────────▼──────────────────────────────┐
│  SQLite (via sqlx)                               │
│                                                  │
│  elections      — id, question, options, state  │
│  voter_roll     — election_id, commitment        │
│  invite_codes   — code, election_id, redeemed   │
│  nullifiers     — election_id, nullifier (index) │
│  blocks         — index, prev_hash, hash, ts     │
│  votes          — block_id, nullifier, choice    │
└─────────────────────────────────────────────────┘
```

---

## Election Lifecycle

```
DRAFT → REGISTRATION_OPEN → VOTING_OPEN → CLOSED
```

- **DRAFT**: organizer configures question, options, voter count
- **REGISTRATION_OPEN**: invite codes are active, voters register commitments
- **VOTING_OPEN**: registration closed, Merkle tree finalized, votes accepted
- **CLOSED**: no more votes, results final, chain downloadable

Organizer controls state transitions manually (or can set automatic timers).

---

## Frontend UX

### Creating a poll
Minimal form: question, options (add/remove), voter count, optional deadline.
Generates a shareable admin link (keep this private) and N invite links.

### Voter experience
1. Open invite link → see the election question and options
2. "Set up your vote" → browser generates secret, shows backup code
3. Wait for voting to open (if registration period)
4. Select choice, click "Submit Vote"
5. Toast: "Generating anonymous proof in the background (~60s). Feel free to
   browse around."
6. Toast on completion: "Vote submitted. Chain updated."

### Results page
Live results with percentage bars. Download chain button. Verify chain
button (runs verification in browser). Total votes / eligible voters ratio.

### The verification story
Every results page has a "verify this election" button that:
- Downloads the full chain
- Runs `verify_chain()` in the browser (WASM)
- Shows a green checkmark or explains any failure

This is the product's credibility mechanism. Users can learn what it means.

---

## Pluggability

### Embed
Elections are embeddable as an iframe. The embed shows the question, current
results, and a "vote anonymously" CTA that opens the full flow.

### API
The full API is public and documented. Any civic tech platform can create
elections and distribute invite codes programmatically.

### Webhook
Organizers can register a webhook URL that receives a POST when voting
closes, with the final results and a link to the audit chain.

### Self-hosting
The server is a single Rust binary + SQLite file. Anyone can run their own
instance. The operator trust issue is partially addressed by self-hosting:
your community runs its own instance, and the chain is still publicly
auditable.

---

## What We Are Not Building (Now)

- **Decentralized consensus** — one server, one operator, clear trust model.
  Future: threshold signing across multiple independent operators.
- **Legal ballot compliance** — not a replacement for official elections.
- **Fully trustless** — the operator controls the voter roll and the server.
  The cryptography limits what they can do, but they are still a trusted party
  for eligibility.
- **Tor integration** — out of scope for v1. The protocol provides anonymity
  from the operator; network-level anonymity is the voter's responsibility.
- **Mobile native (v1)** — web first. SwiftUI next, using the Rust core via
  FFI.

---

## Build Order

1. **RISC Zero guest program** — the ZK circuit in Rust
2. **SQLite schema + sqlx migrations**
3. **Axum API** — elections, registration, voting, results, chain download
4. **Frontend** — registration flow, vote flow, background proving, toasts,
   results page, chain verification
5. **Self-hosting docs** — single binary, environment variables, deployment

---

## The Name

"VoterChain" is fine for now. The product story might want something that
leads with the anonymity guarantee rather than the technology:

- **Ballot** — clean, implies secrecy
- **Canvass** — civic resonance
- **Sealed** — emphasizes the cryptographic guarantee
- **Blindvote** — describes the protocol
- **Tally** — simple, neutral

The tagline: *"The operator sees results. Not who said what."*
