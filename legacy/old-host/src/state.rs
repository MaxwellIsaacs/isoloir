use std::{
    collections::HashMap,
    path::PathBuf,
    sync::Mutex,
};

use voter_chain_core::{
    block::Block,
    blockchain::{Election, ElectionState},
    merkle::MerkleTree,
};

use crate::pedersen::build_merkle_tree;
use crate::store::Store;

/// All runtime data for a single election.
pub struct ElectionRecord {
    pub election: Election,
    /// Ordered list of voter commitments (one per registered voter).
    /// Index in this Vec == leaf_index in the Merkle tree.
    pub commitments: Vec<[u8; 32]>,
    /// One shared passphrase. Anyone with it can register a commitment,
    /// up to `max_voters` total. Trades pool-coordination overhead for a
    /// single secret the organizer distributes through a trusted channel.
    pub passphrase: String,
    /// Cap on total registrations against this passphrase.
    pub max_voters: u32,
    /// Admin token required for open/close operations.
    pub admin_token: String,
    /// Finalised Merkle tree. None until open_voting() is called.
    pub tree: Option<MerkleTree>,
}

impl ElectionRecord {
    pub fn is_open(&self) -> bool {
        matches!(self.election.state, ElectionState::Voting)
    }
    pub fn is_registration(&self) -> bool {
        matches!(self.election.state, ElectionState::Registration)
    }
    pub fn is_closed(&self) -> bool {
        matches!(self.election.state, ElectionState::Closed)
    }
}

pub struct AppState {
    /// hex(election_id) -> ElectionRecord
    pub elections: Mutex<HashMap<String, ElectionRecord>>,
    /// Path to the compiled Noir circuit artifact.
    pub circuit_path: PathBuf,
    /// Durable backing store. The HashMap above is the read source of truth;
    /// every mutation is written through to this.
    pub store: Store,
}

impl AppState {
    /// Open the database, run migrations, and rehydrate every persisted
    /// election (rebuilding each Merkle tree from its commitments).
    pub async fn connect(circuit_path: PathBuf, db_url: &str) -> Result<Self, sqlx::Error> {
        let store = Store::connect(db_url).await?;
        let persisted = store.load_all().await?;

        let mut elections = HashMap::with_capacity(persisted.len());
        for p in persisted {
            let id_hex = hex::encode(p.id);

            // Rebuild committed blocks with their persisted timestamps/hashes.
            let committed_blocks: Vec<Block> = p
                .committed_blocks
                .into_iter()
                .map(|b| {
                    Block::from_parts(b.block_index, b.timestamp, b.votes, b.previous_hash, b.hash)
                })
                .collect();

            let state = ElectionState::from_str(&p.state).unwrap_or(ElectionState::Registration);

            let election = Election::from_persisted(
                p.id,
                p.question,
                p.options,
                p.voter_root,
                state,
                committed_blocks,
                p.pending,
            );

            // Self-check: persisted hashes must still chain.
            if !election.verify_chain() {
                eprintln!(
                    "WARNING: election {id_hex} failed chain verification on load — \
                     stored block hashes do not match recomputed hashes"
                );
            }

            // The tree only exists once voting has opened.
            let tree = if election.state.is_registration() || p.commitments.is_empty() {
                None
            } else {
                match build_merkle_tree(&p.commitments) {
                    Ok(t) => Some(t),
                    Err(e) => {
                        eprintln!("failed to rebuild Merkle tree for {id_hex}: {e}");
                        None
                    }
                }
            };

            elections.insert(
                id_hex,
                ElectionRecord {
                    election,
                    commitments: p.commitments,
                    passphrase: p.passphrase,
                    max_voters: p.max_voters,
                    admin_token: p.admin_token,
                    tree,
                },
            );
        }

        Ok(AppState {
            elections: Mutex::new(elections),
            circuit_path,
            store,
        })
    }
}
