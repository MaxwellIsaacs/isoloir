use std::collections::{HashMap, HashSet};
use crate::block::Block;
use crate::transaction::ProvenVote;
use hex;
use serde_json;

pub enum ElectionState {
    Registration,
    Voting,
    Closed,
}

impl ElectionState {
    pub fn is_registration(&self) -> bool { matches!(self, ElectionState::Registration) }
    pub fn is_voting(&self) -> bool { matches!(self, ElectionState::Voting) }
    pub fn is_closed(&self) -> bool { matches!(self, ElectionState::Closed) }

    /// Canonical string form used by the persistence layer.
    pub fn as_str(&self) -> &'static str {
        match self {
            ElectionState::Registration => "registration",
            ElectionState::Voting => "voting",
            ElectionState::Closed => "closed",
        }
    }

    pub fn from_str(s: &str) -> Option<Self> {
        match s {
            "registration" => Some(ElectionState::Registration),
            "voting" => Some(ElectionState::Voting),
            "closed" => Some(ElectionState::Closed),
            _ => None,
        }
    }
}

pub struct Election {
    pub id: [u8; 32],
    pub question: String,
    pub options: Vec<String>,
    pub voter_root: Option<[u8; 32]>,
    pub state: ElectionState,
    chain: Vec<Block>,
    nullifiers: HashSet<[u8; 32]>,
    pending: Vec<ProvenVote>,
}

impl Election {
    pub fn new(id: [u8; 32], question: &str, options: Vec<&str>) -> Self {
        Election {
            id,
            question: question.to_string(),
            options: options.iter().map(|s| s.to_string()).collect(),
            voter_root: None,
            state: ElectionState::Registration,
            chain: vec![Block::genesis()],
            nullifiers: HashSet::new(),
            pending: vec![],
        }
    }

    /// Rehydrate an election from persisted storage. `committed_blocks` are the
    /// real blocks (index ≥ 1) in order; genesis is reconstructed here. The
    /// nullifier set is rebuilt from every vote across committed blocks and
    /// pending — nullifiers are never stored, they are always derivable.
    pub fn from_persisted(
        id: [u8; 32],
        question: String,
        options: Vec<String>,
        voter_root: Option<[u8; 32]>,
        state: ElectionState,
        committed_blocks: Vec<Block>,
        pending: Vec<ProvenVote>,
    ) -> Self {
        let mut chain = Vec::with_capacity(committed_blocks.len() + 1);
        chain.push(Block::genesis());
        chain.extend(committed_blocks);

        let mut nullifiers = HashSet::new();
        for block in &chain {
            for vote in &block.votes {
                nullifiers.insert(vote.nullifier);
            }
        }
        for vote in &pending {
            nullifiers.insert(vote.nullifier);
        }

        Election {
            id,
            question,
            options,
            voter_root,
            state,
            chain,
            nullifiers,
            pending,
        }
    }

    /// Read-only access to the committed chain (including genesis at index 0).
    pub fn chain(&self) -> &[Block] {
        &self.chain
    }

    /// Read-only access to votes accepted but not yet sealed into a block.
    pub fn pending(&self) -> &[ProvenVote] {
        &self.pending
    }

    /// The most recently committed block (genesis if none committed yet).
    pub fn last_block(&self) -> &Block {
        self.chain.last().unwrap()
    }

    /// Finalise registration: set the canonical voter Merkle root and open voting.
    pub fn open_voting(&mut self, voter_root: [u8; 32]) {
        self.voter_root = Some(voter_root);
        self.state = ElectionState::Voting;
    }

    /// Submit a proven vote. Caller is responsible for verifying the ZK proof
    /// before calling this (see host/src/verifier.rs).
    pub fn submit_vote(&mut self, vote: ProvenVote) -> Result<(), &'static str> {
        match self.state {
            ElectionState::Voting => {}
            _ => return Err("election is not in the voting phase"),
        }
        let root = self.voter_root.ok_or("voter root not set")?;
        if vote.voter_root != root {
            return Err("proof was generated against a different voter set");
        }
        if vote.election_id != self.id {
            return Err("vote is for a different election");
        }
        if vote.choice_index as usize >= self.options.len() {
            return Err("choice index out of range");
        }
        if self.nullifiers.contains(&vote.nullifier) {
            return Err("nullifier already used — duplicate vote");
        }
        self.nullifiers.insert(vote.nullifier);
        self.pending.push(vote);
        Ok(())
    }

    pub fn commit_block(&mut self) {
        if self.pending.is_empty() {
            return;
        }
        let votes = std::mem::take(&mut self.pending);
        let prev_hash = self.chain.last().unwrap().hash;
        let index = self.chain.len() as u64;
        self.chain.push(Block::new(index, votes, prev_hash));
    }

    pub fn close(&mut self) {
        self.commit_block();
        self.state = ElectionState::Closed;
    }

    pub fn verify_chain(&self) -> bool {
        for i in 1..self.chain.len() {
            if !self.chain[i].is_structurally_valid(&self.chain[i - 1]) {
                return false;
            }
        }
        true
    }

    pub fn tally(&self) -> HashMap<String, usize> {
        let mut counts: HashMap<String, usize> =
            self.options.iter().map(|o| (o.clone(), 0)).collect();
        for block in &self.chain {
            for vote in &block.votes {
                if let Some(option) = self.options.get(vote.choice_index as usize) {
                    *counts.entry(option.clone()).or_insert(0) += 1;
                }
            }
        }
        counts
    }

    pub fn total_votes(&self) -> usize {
        self.nullifiers.len()
    }

    pub fn chain_len(&self) -> usize {
        self.chain.len()
    }

    pub fn export_chain_summary(&self) -> Vec<serde_json::Value> {
        self.chain.iter().map(|block| {
            serde_json::json!({
                "index": block.index,
                "timestamp": block.timestamp,
                "previous_hash": hex::encode(block.previous_hash),
                "hash": hex::encode(block.hash),
                "vote_count": block.votes.len(),
                "nullifiers": block.votes.iter().map(|v| hex::encode(v.nullifier)).collect::<Vec<_>>(),
            })
        }).collect()
    }
}
