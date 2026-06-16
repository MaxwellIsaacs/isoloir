use sha2::{Digest, Sha256};
use std::time::{SystemTime, UNIX_EPOCH};
use crate::transaction::ProvenVote;

#[derive(Clone, Debug)]
pub struct Block {
    pub index: u64,
    pub timestamp: u64,
    pub votes: Vec<ProvenVote>,
    pub previous_hash: [u8; 32],
    pub hash: [u8; 32],
}

impl Block {
    pub fn genesis() -> Self {
        let mut b = Block {
            index: 0,
            timestamp: 0,
            votes: vec![],
            previous_hash: [0u8; 32],
            hash: [0u8; 32],
        };
        b.hash = b.compute_hash();
        b
    }

    pub fn new(index: u64, votes: Vec<ProvenVote>, previous_hash: [u8; 32]) -> Self {
        let timestamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs();
        let mut b = Block { index, timestamp, votes, previous_hash, hash: [0u8; 32] };
        b.hash = b.compute_hash();
        b
    }

    /// Rehydrate a block from persisted fields, preserving its original
    /// `timestamp` and `hash` rather than recomputing them (unlike `new`,
    /// which stamps the current time).
    pub fn from_parts(
        index: u64,
        timestamp: u64,
        votes: Vec<ProvenVote>,
        previous_hash: [u8; 32],
        hash: [u8; 32],
    ) -> Self {
        Block { index, timestamp, votes, previous_hash, hash }
    }

    pub fn compute_hash(&self) -> [u8; 32] {
        let mut h = Sha256::new();
        h.update(self.index.to_le_bytes());
        h.update(self.timestamp.to_le_bytes());
        h.update(self.previous_hash);
        for vote in &self.votes {
            h.update(vote.election_id);
            h.update(vote.nullifier);
            h.update(vote.choice_index.to_le_bytes());
            h.update(vote.voter_root);
            // Hash the proof bytes so tampering with a proof breaks the chain.
            h.update(Sha256::digest(&vote.proof));
        }
        h.finalize().into()
    }

    /// Structural chain validity — hash chaining and indexing only.
    /// Proof verification is handled by the Election layer.
    pub fn is_structurally_valid(&self, prev: &Block) -> bool {
        self.index == prev.index + 1
            && self.previous_hash == prev.hash
            && self.hash == self.compute_hash()
    }
}
