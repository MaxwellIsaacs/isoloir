# NEXT_STEPS

A working punch list for getting Sealed from "builds and demos" to "one real
group can run an election on it." Ordered by what unblocks what.

---

## P0 — Cannot ship without these

### 1. Persistence (SQLite + sqlx)

Right now `AppState` is `Mutex<HashMap<String, ElectionRecord>>`. Restart the
server and every election is gone. This is the only hard blocker against a
design partner.

**Schema (suggested):**

```sql
CREATE TABLE elections (
    id              BLOB PRIMARY KEY,        -- 32 bytes
    question        TEXT NOT NULL,
    options_json    TEXT NOT NULL,
    state           TEXT NOT NULL,           -- 'registration' | 'voting' | 'closed'
    voter_root      BLOB,                    -- 32 bytes, NULL until open_voting
    passphrase      TEXT NOT NULL,
    max_voters      INTEGER NOT NULL,
    admin_token     TEXT NOT NULL,
    created_at      INTEGER NOT NULL
);

CREATE TABLE commitments (
    election_id     BLOB NOT NULL,
    leaf_index      INTEGER NOT NULL,
    commitment      BLOB NOT NULL,           -- 32 bytes
    PRIMARY KEY (election_id, leaf_index),
    FOREIGN KEY (election_id) REFERENCES elections(id)
);

CREATE TABLE blocks (
    election_id     BLOB NOT NULL,
    block_index     INTEGER NOT NULL,
    timestamp       INTEGER NOT NULL,
    previous_hash   BLOB NOT NULL,
    hash            BLOB NOT NULL,
    PRIMARY KEY (election_id, block_index)
);

CREATE TABLE votes (
    election_id     BLOB NOT NULL,
    block_index     INTEGER NOT NULL,
    nullifier       BLOB NOT NULL,           -- 32 bytes
    choice_index    INTEGER NOT NULL,
    voter_root      BLOB NOT NULL,
    proof           BLOB NOT NULL,
    PRIMARY KEY (election_id, nullifier),
    FOREIGN KEY (election_id, block_index)
        REFERENCES blocks(election_id, block_index)
);

CREATE INDEX idx_votes_block ON votes(election_id, block_index);
```

Notes:
- `nullifier` is the natural primary key for double-vote prevention; the
  unique constraint enforces it at the DB layer too.
- The Merkle tree itself is **not** persisted — rebuild it on startup from
  `commitments` ordered by `leaf_index`. Pedersen tree of 65k leaves is ~2s to
  rebuild via `bb`; cache the result on `AppState` after first build.
- Keep `Election` (in `core`) as the in-memory aggregate. Add a separate
  `host::store` module that reads/writes to SQLite. Don't put SQL inside
  `core` — it must stay pure for circuit/host parity.

**Migration:** ship a single embedded `migrations/0001_init.sql` and run on
boot via `sqlx::migrate!()`. No external migration tool.

---

### 2. Lock down the insecure dev fallbacks

`host/src/verifier.rs` returns `Ok(true)` when `bb` is missing. `host/src/
pedersen.rs` falls back to SHA-256, producing a `voter_root` that no real
proof will ever match. Both warn on stderr — easy to miss in a deployed
container.

**Required:**
- Gate both fallbacks behind `#[cfg(feature = "insecure-dev")]` and remove
  the feature from any release profile.
- On startup, log the verifier mode at `INFO` and refuse to start in release
  builds if `bb` is missing.
- Add a `/api/health` route that returns `{"verifier": "bb" | "stub"}` so the
  operator console can render a banner if the server is in stub mode.

---

### 3. Move proof verification out of the global mutex

`routes.rs::submit_vote` calls `verify_vote_proof` while holding
`state.elections.lock()`. Verification is hundreds of ms; this serializes the
entire server under any concurrent vote load.

**Fix:**
1. Take the lock briefly to read `voter_root`, `election_id`, and confirm
   the election is in `Voting` state.
2. Drop the lock.
3. Verify the proof.
4. Re-take the lock to insert the nullifier and append to pending.

Watch for a TOCTOU on election state — re-check `is_open()` after re-taking
the lock; reject with `409 CONFLICT` if it closed during verification.

A cleaner long-term fix: per-election locks (`HashMap<id, Arc<Mutex<...>>>`)
or a single-writer actor task per election with an mpsc channel for vote
submissions.

---

### 4. Body-size limits and basic rate limiting

- Apply `axum::extract::DefaultBodyLimit::max(64 * 1024)` to `/votes` and
  `/register`. Proofs are ~3–4 KB; 64 KB is generous.
- Add `tower_governor` (or hand-rolled per-IP token bucket) on `/register`
  and `/votes`. Even 5 req/s/IP is enough — voter velocity is human, not
  programmatic.
- Document that the passphrase has dev-grade entropy (~40 bits). For
  deployments above 100 voters, raise the wordlist or add per-passphrase
  attempt limiting.

---

## P1 — Required for a credible demo

### 5. Tests

Zero tests today. Minimum viable set:

```
core/tests/merkle.rs
    - merkle_root_with_sha256_is_deterministic
    - merkle_path_reconstructs_root
    - tree_pads_to_full_depth_with_zero_hash

core/tests/election.rs
    - happy_path_register_open_vote_close
    - duplicate_nullifier_rejected
    - vote_with_wrong_root_rejected
    - vote_in_registration_state_rejected
    - choice_index_out_of_range_rejected

host/tests/api.rs (with insecure-dev feature)
    - end_to_end: create → register × N → open → vote × N → results
    - admin_token_required_for_open_and_close
    - registration_caps_at_max_voters
```

`host/tests/api.rs` should spin up the Axum router with `axum::Server` on a
random port and hit it with `reqwest`. Don't mock — it's not worth it.

### 6. Vote.tsx restore flow

The current restore-from-secret path uses `window.prompt()` for the leaf
index. Replace with:
- A proper form field for the position number.
- Or — better — derive the leaf index server-side: voter sends commitment,
  server returns leaf index from the persisted `commitments` table. This
  removes the need for the user to remember a number.

This needs a new endpoint: `POST /api/elections/:id/lookup` with body
`{commitment}` returning `{leaf_index}` or 404. Only callable while
`state == voting` to prevent registration-phase enumeration.

### 7. Tighten chain-verify copy

`web/src/lib/chain.ts` only verifies block linkage, not proofs. The UI's
"✓ verified" headline is stronger than what was actually checked. Either:
- Change copy to "✓ chain integrity verified" with the existing marginalia
  expanding on it.
- Or — better — add a "deep verify" button that downloads the full chain
  (with proof bytes), recomputes block hashes, and re-verifies every proof
  via `bb.js`. Slow but real. This is the product's headline credibility
  feature; it should actually do what it says.

This also requires a new endpoint or a query param: `GET /api/elections/:id/
chain?full=1` that includes `voter_root`, `choice_index`, and `proof` per
vote.

### 8. Block sealing logic

`commit_block()` is gated on `total_votes() % 10 == 0`. This is the
cumulative count, not the pending count. After a `close()` that flushes
pending, the next vote (if somehow accepted) would re-trigger at the same
modulus. Replace with `if pending.len() >= 10 { commit_block() }`.

Also: add a `commit_pending` background task that flushes every N seconds
regardless of count, so a slow election doesn't leave votes uncommitted for
hours.

---

## P2 — After one design partner has touched it

### 9. CSV export of results

Operators will ask for this within five minutes. `GET /api/elections/:id/
results.csv` returning `option,count`. No new logic, just formatting.

### 10. Embed mode

A `/embed/:id` route that renders just the question + tally + "vote anonymously"
CTA in a frame-friendly layout. SPEC mentions this; not needed yet but cheap
when it is.

### 11. Backup-code UX

Right now the secret is a 64-char hex string shown once. Real users will
lose it. Options:
- BIP-39 mnemonic encoding (12 words is friendlier than 64 hex chars).
- Email-the-secret-to-yourself flow (defeats some of the anonymity story —
  the user is now linkable to an email by their own choice; document this).
- Encrypted-with-passphrase backup file download.

Pick one based on the design partner's actual users.

### 12. Pluggability (deferred from SPEC)

API/webhook/iframe embed. SPEC lists these as v1 features; they are v2.
Don't build them until someone asks.

---

## Out of scope (do not build)

- Multi-server replication / threshold operators
- Tor integration
- Mobile native (SwiftUI via FFI is in the spec; doesn't matter until web
  has real users)
- Anything involving "DAO" or wallets

---

## Definition of done for v0.1

- `cargo build --release` and `vite build` succeed in CI
- Server persists across restarts
- Release build refuses to start without `bb`
- `core` and `host` test suites pass
- One non-developer has run an election from `/create` to `/close` without
  hand-holding
- `/api/health` reports `verifier: bb`

That is the whole bar. Everything else is gravy.
