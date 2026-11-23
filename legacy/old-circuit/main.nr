// VoterChain voting circuit.
//
// Proves that:
//   1. The voter knows a secret whose Pedersen commitment is a leaf
//      in the eligible-voter Merkle tree (proves eligibility).
//   2. The nullifier is correctly derived as pedersen_hash([secret, election_id])
//      so the server can detect double-voting without learning voter identity.
//
// Private inputs (never leave the voter's device):
//   secret       - the voter's random 32-byte secret, encoded as a Field element
//   leaf_index   - the voter's position in the Merkle tree (0-based)
//   merkle_path  - the 16 sibling hashes from leaf to root
//
// Public inputs (included in the proof, visible to the server):
//   voter_root   - the Merkle root of the finalized eligible-voter set
//   election_id  - uniquely identifies the election
//   nullifier    - pedersen_hash([secret, election_id]); server checks uniqueness
//   choice_index - the voter's choice (index into the election's options array)

use std::hash::pedersen_hash;

// Compute the Merkle root by walking up from a leaf.
// Uses Pedersen hash, which is ZK-friendly on the BN254 curve.
fn compute_merkle_root(leaf: Field, leaf_index: u32, path: [Field; 16]) -> Field {
    let mut current = leaf;
    let mut index = leaf_index;

    for i in 0..16 {
        let sibling = path[i];
        // If the current node is a left child (index is even), hash (current, sibling).
        // If it is a right child (index is odd), hash (sibling, current).
        if index % 2 == 0 {
            current = pedersen_hash([current, sibling]);
        } else {
            current = pedersen_hash([sibling, current]);
        }
        index = index / 2;
    }

    current
}

fn main(
    // Private
    secret: Field,
    leaf_index: u32,
    merkle_path: [Field; 16],
    // Public
    voter_root: pub Field,
    election_id: pub Field,
    nullifier: pub Field,
    choice_index: pub u32,
) {
    // 1. Derive the voter's commitment from their secret.
    let commitment = pedersen_hash([secret]);

    // 2. Verify the commitment exists in the eligible-voter Merkle tree.
    let computed_root = compute_merkle_root(commitment, leaf_index, merkle_path);
    assert(computed_root == voter_root);

    // 3. Verify the nullifier is correctly derived.
    //    This binds the nullifier to both the voter identity and the specific election,
    //    preventing a voter from reusing their secret across elections.
    let expected_nullifier = pedersen_hash([secret, election_id]);
    assert(nullifier == expected_nullifier);
}
