use serde::{Deserialize, Serialize};

/// A vote that has been cryptographically proven via a Noir ZK circuit.
///
/// The proof asserts:
///   - The voter's commitment is a leaf in the election's eligible-voter Merkle tree.
///   - The nullifier = pedersen_hash([secret, election_id]) is correctly derived.
///   - choice_index is the publicly committed vote choice.
///
/// The server cannot determine which voter cast this vote.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ProvenVote {
    /// Uniquely identifies the election. Encoded as a 32-byte big-endian field element.
    pub election_id: [u8; 32],
    /// Pedersen hash of (secret, election_id). Prevents double-voting.
    /// The server stores this and rejects duplicate nullifiers.
    pub nullifier: [u8; 32],
    /// Index into the election's options Vec. The server maps this to the option string.
    pub choice_index: u32,
    /// The Merkle root the voter used when generating their proof.
    /// Must match the server's finalized voter_root for this election.
    pub voter_root: [u8; 32],
    /// Raw Barretenberg UltraPlonk proof bytes (~3–4 KB).
    pub proof: Vec<u8>,
}
