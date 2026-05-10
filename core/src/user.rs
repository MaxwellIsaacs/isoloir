use serde::{Deserialize, Serialize};

/// A voter's public registration record.
///
/// The commitment is pedersen_hash([secret]), computed in the voter's browser.
/// The secret never leaves the voter's device. The server stores only the commitment.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct VoterCommitment {
    /// Pedersen hash of the voter's secret. 32 bytes, big-endian BN254 field element.
    pub commitment: [u8; 32],
}
