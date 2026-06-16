//! SQLite persistence for elections.
//!
//! All SQL lives here so `core` stays pure (circuit/host parity). The in-memory
//! `HashMap` in `AppState` remains the source of truth for reads; every mutation
//! is written through to these tables, and `load_all` replays them on boot.
//!
//! Not stored: the Merkle tree (rebuilt from `commitments`) and the nullifier
//! set (derived from votes). See `migrations/0001_init.sql`.

use std::time::{SystemTime, UNIX_EPOCH};

use sqlx::{sqlite::SqlitePoolOptions, Row, SqlitePool};
use voter_chain_core::{block::Block, transaction::ProvenVote};

/// A committed block as read back from storage, with its votes attached.
pub struct PersistedBlock {
    pub block_index: u64,
    pub timestamp: u64,
    pub previous_hash: [u8; 32],
    pub hash: [u8; 32],
    pub votes: Vec<ProvenVote>,
}

/// Everything needed to rebuild one `ElectionRecord` (minus the Merkle tree,
/// which the caller rebuilds from `commitments`).
pub struct PersistedElection {
    pub id: [u8; 32],
    pub question: String,
    pub options: Vec<String>,
    pub state: String,
    pub voter_root: Option<[u8; 32]>,
    pub passphrase: String,
    pub max_voters: u32,
    pub admin_token: String,
    pub commitments: Vec<[u8; 32]>,
    pub committed_blocks: Vec<PersistedBlock>,
    pub pending: Vec<ProvenVote>,
}

#[derive(Clone)]
pub struct Store {
    pool: SqlitePool,
}

fn to_32(bytes: &[u8]) -> Result<[u8; 32], sqlx::Error> {
    bytes
        .try_into()
        .map_err(|_| sqlx::Error::Decode("expected 32-byte blob".into()))
}

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

impl Store {
    /// Open the pool and run pending migrations.
    pub async fn connect(db_url: &str) -> Result<Self, sqlx::Error> {
        let pool = SqlitePoolOptions::new()
            .max_connections(5)
            .connect(db_url)
            .await?;
        sqlx::migrate!("./migrations").run(&pool).await?;
        Ok(Store { pool })
    }

    /// Replay every persisted election. Votes with a NULL `block_index` become
    /// pending; the rest are grouped into their committed blocks.
    pub async fn load_all(&self) -> Result<Vec<PersistedElection>, sqlx::Error> {
        let election_rows = sqlx::query(
            "SELECT id, question, options_json, state, voter_root, passphrase, \
             max_voters, admin_token FROM elections",
        )
        .fetch_all(&self.pool)
        .await?;

        let mut out = Vec::with_capacity(election_rows.len());

        for row in election_rows {
            let id = to_32(&row.get::<Vec<u8>, _>("id"))?;
            let options_json: String = row.get("options_json");
            let options: Vec<String> = serde_json::from_str(&options_json)
                .map_err(|e| sqlx::Error::Decode(Box::new(e)))?;
            let voter_root = row
                .get::<Option<Vec<u8>>, _>("voter_root")
                .map(|b| to_32(&b))
                .transpose()?;

            // Commitments, ordered so position == leaf_index.
            let commitment_rows = sqlx::query(
                "SELECT commitment FROM commitments WHERE election_id = ? ORDER BY leaf_index",
            )
            .bind(&id[..])
            .fetch_all(&self.pool)
            .await?;
            let mut commitments = Vec::with_capacity(commitment_rows.len());
            for c in commitment_rows {
                commitments.push(to_32(&c.get::<Vec<u8>, _>("commitment"))?);
            }

            // Votes, grouped by block_index (NULL == pending).
            let vote_rows = sqlx::query(
                "SELECT block_index, nullifier, choice_index, voter_root, proof \
                 FROM votes WHERE election_id = ? ORDER BY block_index",
            )
            .bind(&id[..])
            .fetch_all(&self.pool)
            .await?;

            let mut pending = Vec::new();
            let mut votes_by_block: std::collections::HashMap<i64, Vec<ProvenVote>> =
                std::collections::HashMap::new();
            for v in vote_rows {
                let vote = ProvenVote {
                    election_id: id,
                    nullifier: to_32(&v.get::<Vec<u8>, _>("nullifier"))?,
                    choice_index: v.get::<i64, _>("choice_index") as u32,
                    voter_root: to_32(&v.get::<Vec<u8>, _>("voter_root"))?,
                    proof: v.get::<Vec<u8>, _>("proof"),
                };
                match v.get::<Option<i64>, _>("block_index") {
                    Some(bi) => votes_by_block.entry(bi).or_default().push(vote),
                    None => pending.push(vote),
                }
            }

            // Committed blocks, ordered.
            let block_rows = sqlx::query(
                "SELECT block_index, timestamp, previous_hash, hash \
                 FROM blocks WHERE election_id = ? ORDER BY block_index",
            )
            .bind(&id[..])
            .fetch_all(&self.pool)
            .await?;
            let mut committed_blocks = Vec::with_capacity(block_rows.len());
            for b in block_rows {
                let block_index = b.get::<i64, _>("block_index") as u64;
                committed_blocks.push(PersistedBlock {
                    block_index,
                    timestamp: b.get::<i64, _>("timestamp") as u64,
                    previous_hash: to_32(&b.get::<Vec<u8>, _>("previous_hash"))?,
                    hash: to_32(&b.get::<Vec<u8>, _>("hash"))?,
                    votes: votes_by_block.remove(&(block_index as i64)).unwrap_or_default(),
                });
            }

            out.push(PersistedElection {
                id,
                question: row.get("question"),
                options,
                state: row.get("state"),
                voter_root,
                passphrase: row.get("passphrase"),
                max_voters: row.get::<i64, _>("max_voters") as u32,
                admin_token: row.get("admin_token"),
                commitments,
                committed_blocks,
                pending,
            });
        }

        Ok(out)
    }

    pub async fn insert_election(
        &self,
        id: &[u8; 32],
        question: &str,
        options: &[String],
        passphrase: &str,
        max_voters: u32,
        admin_token: &str,
    ) -> Result<(), sqlx::Error> {
        let options_json = serde_json::to_string(options)
            .map_err(|e| sqlx::Error::Encode(Box::new(e)))?;
        sqlx::query(
            "INSERT INTO elections \
             (id, question, options_json, state, voter_root, passphrase, max_voters, admin_token, created_at) \
             VALUES (?, ?, ?, 'registration', NULL, ?, ?, ?, ?)",
        )
        .bind(&id[..])
        .bind(question)
        .bind(options_json)
        .bind(passphrase)
        .bind(max_voters as i64)
        .bind(admin_token)
        .bind(now_secs())
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn insert_commitment(
        &self,
        id: &[u8; 32],
        leaf_index: u32,
        commitment: &[u8; 32],
    ) -> Result<(), sqlx::Error> {
        sqlx::query(
            "INSERT INTO commitments (election_id, leaf_index, commitment) VALUES (?, ?, ?)",
        )
        .bind(&id[..])
        .bind(leaf_index as i64)
        .bind(&commitment[..])
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn set_voting(
        &self,
        id: &[u8; 32],
        voter_root: &[u8; 32],
    ) -> Result<(), sqlx::Error> {
        sqlx::query("UPDATE elections SET state = 'voting', voter_root = ? WHERE id = ?")
            .bind(&voter_root[..])
            .bind(&id[..])
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// Persist a vote that is accepted but not yet sealed into a block.
    pub async fn insert_pending_vote(
        &self,
        id: &[u8; 32],
        vote: &ProvenVote,
    ) -> Result<(), sqlx::Error> {
        sqlx::query(
            "INSERT INTO votes (election_id, block_index, nullifier, choice_index, voter_root, proof) \
             VALUES (?, NULL, ?, ?, ?, ?)",
        )
        .bind(&id[..])
        .bind(&vote.nullifier[..])
        .bind(vote.choice_index as i64)
        .bind(&vote.voter_root[..])
        .bind(&vote.proof[..])
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// Seal a block: insert its row and stamp every still-pending vote with this
    /// block's index, atomically.
    pub async fn commit_block(
        &self,
        id: &[u8; 32],
        block: &Block,
    ) -> Result<(), sqlx::Error> {
        let mut tx = self.pool.begin().await?;
        sqlx::query(
            "INSERT INTO blocks (election_id, block_index, timestamp, previous_hash, hash) \
             VALUES (?, ?, ?, ?, ?)",
        )
        .bind(&id[..])
        .bind(block.index as i64)
        .bind(block.timestamp as i64)
        .bind(&block.previous_hash[..])
        .bind(&block.hash[..])
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            "UPDATE votes SET block_index = ? WHERE election_id = ? AND block_index IS NULL",
        )
        .bind(block.index as i64)
        .bind(&id[..])
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(())
    }

    pub async fn set_closed(&self, id: &[u8; 32]) -> Result<(), sqlx::Error> {
        sqlx::query("UPDATE elections SET state = 'closed' WHERE id = ?")
            .bind(&id[..])
            .execute(&self.pool)
            .await?;
        Ok(())
    }
}
