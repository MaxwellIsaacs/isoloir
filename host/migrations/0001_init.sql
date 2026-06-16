-- VoterChain persistence schema.
--
-- The in-memory HashMap stays the source of truth for reads; these tables are
-- written through on every mutation and replayed on boot. The Merkle tree is
-- NOT stored — it is rebuilt from `commitments` (ordered by leaf_index).
-- Nullifiers are NOT stored — they are derived from votes on load.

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

-- Genesis (index 0) is reconstructed in code; only committed blocks (index >= 1)
-- are stored here.
CREATE TABLE blocks (
    election_id     BLOB NOT NULL,
    block_index     INTEGER NOT NULL,
    timestamp       INTEGER NOT NULL,
    previous_hash   BLOB NOT NULL,
    hash            BLOB NOT NULL,
    PRIMARY KEY (election_id, block_index)
);

-- block_index is NULL while a vote is pending (accepted but not yet sealed into
-- a block); commit_block stamps it with the real index. The (election_id,
-- nullifier) primary key enforces double-vote prevention at the storage layer.
CREATE TABLE votes (
    election_id     BLOB NOT NULL,
    block_index     INTEGER,
    nullifier       BLOB NOT NULL,           -- 32 bytes
    choice_index    INTEGER NOT NULL,
    voter_root      BLOB NOT NULL,
    proof           BLOB NOT NULL,
    PRIMARY KEY (election_id, nullifier),
    FOREIGN KEY (election_id) REFERENCES elections(id)
);

CREATE INDEX idx_votes_block ON votes(election_id, block_index);
