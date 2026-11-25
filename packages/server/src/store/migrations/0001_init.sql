-- Sealed server store. One file, no cache. Nothing here records who asked or when an entry arrived.

CREATE TABLE polls (
  poll_id      TEXT PRIMARY KEY,
  def          TEXT NOT NULL,
  seal_pk      TEXT NOT NULL,
  admin_hash   TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed', 'unsealed')),
  max_voters   INTEGER NOT NULL,
  roll_size    INTEGER NOT NULL DEFAULT 0,
  ballot_count INTEGER NOT NULL DEFAULT 0,
  seal_sk      TEXT,
  escrow_sk    TEXT,
  created      TEXT NOT NULL,
  closes_at    TEXT
);

CREATE TABLE entries (
  poll_id TEXT NOT NULL,
  seq     INTEGER NOT NULL,
  type    TEXT NOT NULL,
  body    TEXT NOT NULL,
  prev    TEXT NOT NULL,
  hash    TEXT NOT NULL,
  PRIMARY KEY (poll_id, seq),
  UNIQUE (poll_id, hash)
);

CREATE TABLE checkpoints (
  poll_id    TEXT PRIMARY KEY,
  size       INTEGER NOT NULL,
  head       TEXT NOT NULL,
  checkpoint TEXT NOT NULL
);

CREATE TABLE commitments (
  poll_id    TEXT NOT NULL REFERENCES polls (poll_id),
  leaf       INTEGER NOT NULL,
  commitment TEXT NOT NULL,
  PRIMARY KEY (poll_id, commitment),
  UNIQUE (poll_id, leaf)
);

CREATE TABLE nullifiers (
  poll_id   TEXT NOT NULL REFERENCES polls (poll_id),
  nullifier TEXT NOT NULL,
  PRIMARY KEY (poll_id, nullifier)
);

CREATE TABLE invites (
  poll_id TEXT NOT NULL REFERENCES polls (poll_id),
  hash    TEXT NOT NULL,
  joined  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (poll_id, hash)
);

CREATE INDEX polls_due ON polls (status, closes_at);
