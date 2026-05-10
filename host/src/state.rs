use std::{
    collections::HashMap,
    path::PathBuf,
    sync::Mutex,
};

use voter_chain_core::{
    blockchain::{Election, ElectionState},
    merkle::MerkleTree,
};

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
}

impl AppState {
    pub fn new(circuit_path: PathBuf) -> Self {
        AppState {
            elections: Mutex::new(HashMap::new()),
            circuit_path,
        }
    }
}
