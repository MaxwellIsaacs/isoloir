use sha2::{Digest, Sha256};

/// A fixed-depth binary Merkle tree for the eligible-voter commitment set.
///
/// Depth is fixed at 16, supporting up to 2^16 = 65,536 voters per election.
/// Empty leaf slots are filled with the zero hash.
///
/// NOTE ON HASH FUNCTION:
/// The Noir circuit uses Barretenberg's Pedersen hash over BN254.
/// This Rust implementation uses SHA-256 as a structural placeholder so the
/// tree topology and path logic can be developed and tested independently.
/// Before the server computes the canonical voter_root that gets committed into
/// proofs, it must recompute the root using Barretenberg Pedersen via
/// `barretenberg-rs`. The path structure (sibling indices) is hash-function-
/// agnostic and correct regardless.
pub const TREE_DEPTH: usize = 16;
pub const TREE_SIZE: usize = 1 << TREE_DEPTH; // 65536

pub struct MerkleTree {
    /// All leaf values (commitment bytes or zero-hash for empty slots).
    /// Length is always TREE_SIZE (padded with zero hashes).
    leaves: Vec<[u8; 32]>,
    /// Intermediate nodes, level by level from leaves to root.
    /// nodes[0] = leaves, nodes[1] = parents of leaves, ... nodes[16] = [root].
    nodes: Vec<Vec<[u8; 32]>>,
}

impl MerkleTree {
    /// The canonical zero hash used for empty leaf slots.
    pub fn zero_hash() -> [u8; 32] {
        [0u8; 32]
    }

    /// Build a tree using a caller-supplied hash function.
    ///
    /// `hash_fn(left, right) -> node` is called for every internal node.
    /// Pass Barretenberg Pedersen in production; SHA-256 for tests.
    pub fn build(
        commitments: &[[u8; 32]],
        mut hash_fn: impl FnMut([u8; 32], [u8; 32]) -> [u8; 32],
    ) -> Self {
        assert!(commitments.len() <= TREE_SIZE, "too many voters for tree depth");

        let mut leaves = vec![Self::zero_hash(); TREE_SIZE];
        for (i, c) in commitments.iter().enumerate() {
            leaves[i] = *c;
        }

        let mut nodes: Vec<Vec<[u8; 32]>> = vec![leaves.clone()];
        let mut current = leaves;

        for _ in 0..TREE_DEPTH {
            let next: Vec<[u8; 32]> = current
                .chunks(2)
                .map(|pair| hash_fn(pair[0], pair[1]))
                .collect();
            nodes.push(next.clone());
            current = next;
        }

        MerkleTree { leaves: nodes[0].clone(), nodes }
    }

    /// Convenience constructor using SHA-256. For structural tests only —
    /// the root will NOT match the Noir circuit's Pedersen root.
    pub fn new(commitments: &[[u8; 32]]) -> Self {
        Self::build(commitments, Self::sha256_pair)
    }

    fn sha256_pair(left: [u8; 32], right: [u8; 32]) -> [u8; 32] {
        let mut h = Sha256::new();
        h.update(left);
        h.update(right);
        h.finalize().into()
    }

    /// The root of the tree (top-level hash).
    pub fn root(&self) -> [u8; 32] {
        self.nodes[TREE_DEPTH][0]
    }

    /// Generate the Merkle path (16 sibling hashes, leaf to root) for the voter
    /// at `leaf_index`. The voter's browser uses this to generate a ZK proof.
    pub fn path(&self, leaf_index: usize) -> [[u8; 32]; TREE_DEPTH] {
        assert!(leaf_index < TREE_SIZE);
        let mut path = [[0u8; 32]; TREE_DEPTH];
        let mut idx = leaf_index;

        for depth in 0..TREE_DEPTH {
            let sibling = if idx % 2 == 0 { idx + 1 } else { idx - 1 };
            path[depth] = self.nodes[depth][sibling];
            idx /= 2;
        }

        path
    }

    /// Returns the leaf index of a commitment, or None if not found.
    pub fn find_commitment(&self, commitment: &[u8; 32]) -> Option<usize> {
        self.leaves.iter().position(|leaf| leaf == commitment)
    }

    pub fn leaf_count(&self) -> usize {
        self.leaves.iter().filter(|l| **l != Self::zero_hash()).count()
    }
}
