//! Server-side Pedersen Merkle tree builder using Barretenberg.
//!
//! Keeps a single bb process alive for the full tree build so we pay the
//! process-spawn cost once, not once per hash call.

use std::path::Path;

use barretenberg_rs::{api::BarretenbergApi, backends::PipeBackend};
use voter_chain_core::merkle::MerkleTree;

use crate::bb::find_bb_binary;

/// Build the voter-commitment Merkle tree using Barretenberg Pedersen hash,
/// matching the hash function used in the Noir circuit.
///
/// Falls back to SHA-256 with a loud warning if `bb` is not installed.
pub fn build_merkle_tree(commitments: &[[u8; 32]]) -> Result<MerkleTree, String> {
    match find_bb_binary() {
        Some(bb_path) => build_with_pedersen(commitments, &bb_path),
        None => {
            eprintln!(
                "WARNING: `bb` not found — Merkle tree is using SHA-256 instead of \
                 Barretenberg Pedersen. The voter_root will NOT match the Noir circuit. \
                 Install bb: curl -L https://raw.githubusercontent.com/AztecProtocol/\
                 aztec-packages/master/barretenberg/cpp/scripts/install_bb.sh | bash"
            );
            Ok(MerkleTree::new(commitments))
        }
    }
}

fn build_with_pedersen(commitments: &[[u8; 32]], bb_path: &Path) -> Result<MerkleTree, String> {
    let backend =
        PipeBackend::new(bb_path, Some(1)).map_err(|e| format!("spawn bb: {e}"))?;
    let mut api = BarretenbergApi::new(backend);

    // Build the tree inside a block so the closure (which borrows api mutably)
    // is dropped before we call api.destroy().
    let tree = {
        let mut hash_fn = |left: [u8; 32], right: [u8; 32]| -> [u8; 32] {
            let resp = api
                .pedersen_hash(vec![left.to_vec(), right.to_vec()], 0)
                .expect("barretenberg pedersen_hash failed");
            let h = resp.hash;
            let mut out = [0u8; 32];
            // BN254 field elements are 32 bytes big-endian; handle short responses.
            let len = h.len().min(32);
            out[32 - len..].copy_from_slice(&h[..len]);
            out
        };
        MerkleTree::build(commitments, &mut hash_fn)
    };

    let _ = api.destroy();
    Ok(tree)
}
