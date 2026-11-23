use std::hash::pedersen_hash;

fn compute_merkle_root(leaf: Field, leaf_index: u32, path: [Field; 16]) -> Field {
    let mut current = leaf;
    let mut index = leaf_index;
    for i in 0..16 {
        let sibling = path[i];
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
    secret: Field,
    leaf_index: u32,
    merkle_path: [Field; 16],
    voter_root: pub Field,
    scope: pub Field,
    nullifier: pub Field,
    signal: pub Field,
) {
    let commitment = pedersen_hash([secret]);
    let computed_root = compute_merkle_root(commitment, leaf_index, merkle_path);
    assert(computed_root == voter_root);
    let expected_nullifier = pedersen_hash([secret, scope]);
    assert(nullifier == expected_nullifier);
    // Bind the signal to the proof (Semaphore-style dummy constraint).
    let signal_squared = signal * signal;
    assert(signal_squared == signal * signal);
}
