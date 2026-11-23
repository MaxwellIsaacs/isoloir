//! Noir/Barretenberg ZK proof verifier.
//!
//! Verification strategy (selected at runtime):
//!
//! 1. **barretenberg-rs PipeBackend** – if a `bb` binary is found on PATH or at
//!    `~/.bb/bb`, we spawn it via `barretenberg_rs::backends::PipeBackend` and
//!    call `circuit_compute_vk` + `circuit_verify`.
//!
//! 2. **Stub** – if `bb` is not installed, `verify_vote_proof` returns `Ok(true)`
//!    with a printed warning.  This is INSECURE and must not be used in production.
//!
//! # Installing bb
//! ```bash
//! curl -L https://raw.githubusercontent.com/AztecProtocol/aztec-packages/master/barretenberg/cpp/scripts/install_bb.sh | bash
//! ```

use std::path::Path;

use barretenberg_rs::{
    backends::PipeBackend,
    api::BarretenbergApi,
    generated_types::{CircuitInputNoVK, ProofSystemSettings},
};

use crate::bb::find_bb_binary;

// ─── Public types ────────────────────────────────────────────────────────────

/// The public inputs that must be bound to a valid vote proof.
#[derive(Debug, Clone)]
pub struct VotePublicInputs {
    /// Root of the voter-commitment Merkle tree.
    pub voter_root: [u8; 32],
    /// Unique identifier for the election.
    pub election_id: [u8; 32],
    /// Nullifier derived from `pedersen_hash([secret, election_id])`.
    pub nullifier: [u8; 32],
    /// Zero-based index into the election's choice list.
    pub choice_index: u32,
}

/// Errors that can occur during proof verification.
#[derive(Debug)]
pub enum VerifyError {
    /// The circuit artifact could not be loaded from disk.
    CircuitLoad(String),
    /// Spawning or communicating with the `bb` backend failed.
    Backend(String),
    /// The proof format was invalid or could not be decoded.
    InvalidProof(String),
}

impl std::fmt::Display for VerifyError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            VerifyError::CircuitLoad(msg) => write!(f, "circuit load error: {}", msg),
            VerifyError::Backend(msg) => write!(f, "backend error: {}", msg),
            VerifyError::InvalidProof(msg) => write!(f, "invalid proof: {}", msg),
        }
    }
}

impl std::error::Error for VerifyError {}

// ─── Public entry point ──────────────────────────────────────────────────────

/// Verify a Noir UltraHonk vote proof.
///
/// # Arguments
/// * `circuit_path` – Path to the compiled Noir circuit JSON (e.g.
///   `circuit/target/voter_chain_circuit.json`).
/// * `proof_bytes` – Raw proof bytes as produced by `bb prove` / the browser
///   Barretenberg WASM.  Each 32-byte field element is stored contiguously, so
///   the slice length must be a multiple of 32.
/// * `public_inputs` – The public signals that the proof must commit to.
///
/// # Returns
/// `Ok(true)` if the proof is valid, `Ok(false)` if it is cryptographically
/// invalid, or `Err(VerifyError)` if verification could not be performed.
pub fn verify_vote_proof(
    circuit_path: &Path,
    proof_bytes: &[u8],
    public_inputs: &VotePublicInputs,
) -> Result<bool, VerifyError> {
    // Locate the bb binary.
    match find_bb_binary() {
        Some(bb_path) => verify_with_bb(&bb_path, circuit_path, proof_bytes, public_inputs),
        None => {
            // ── STUB ─────────────────────────────────────────────────────────
            // bb is not installed.  We accept any proof for development
            // convenience.  Do NOT deploy this path to production.
            //
            // Install bb:
            //   curl -L https://raw.githubusercontent.com/AztecProtocol/aztec-packages/master/barretenberg/cpp/scripts/install_bb.sh | bash
            eprintln!(
                "WARNING: `bb` binary not found — proof verification is STUBBED. \
                 Install bb for production use."
            );
            Ok(true)
        }
    }
}

// ─── Real verification via barretenberg-rs PipeBackend ───────────────────────

fn verify_with_bb(
    bb_path: &Path,
    circuit_path: &Path,
    proof_bytes: &[u8],
    public_inputs: &VotePublicInputs,
) -> Result<bool, VerifyError> {
    // --- 1. Load circuit bytecode from the Nargo JSON artifact ---------------
    let circuit_json = std::fs::read(circuit_path)
        .map_err(|e| VerifyError::CircuitLoad(format!("read {}: {}", circuit_path.display(), e)))?;

    let artifact: serde_json::Value = serde_json::from_slice(&circuit_json)
        .map_err(|e| VerifyError::CircuitLoad(format!("parse JSON: {}", e)))?;

    // Nargo emits `bytecode` as a base64-encoded string of the ACIR.
    let bytecode_b64 = artifact["bytecode"]
        .as_str()
        .ok_or_else(|| VerifyError::CircuitLoad("missing `bytecode` field".into()))?;

    let compressed = decode_base64(bytecode_b64)
        .map_err(|e| VerifyError::CircuitLoad(format!("base64 decode: {}", e)))?;

    // Nargo stores the ACIR as base64(gzip(acir)). bb expects the raw ACIR
    // (msgpack-encoded), so gunzip before handing off.
    let bytecode = {
        use std::io::Read;
        let mut gz = flate2::read::GzDecoder::new(compressed.as_slice());
        let mut out = Vec::new();
        gz.read_to_end(&mut out)
            .map_err(|e| VerifyError::CircuitLoad(format!("gunzip bytecode: {}", e)))?;
        out
    };

    // --- 2. Spawn the bb PipeBackend -----------------------------------------
    let backend = PipeBackend::new(bb_path, Some(4))
        .map_err(|e| VerifyError::Backend(format!("spawn bb: {}", e)))?;

    let mut api = BarretenbergApi::new(backend);

    let settings = default_proof_settings();

    // --- 3. Compute (or retrieve) the verification key -----------------------
    let circuit_no_vk = CircuitInputNoVK {
        name: "voter_chain_circuit".into(),
        bytecode: bytecode.clone(),
    };

    let vk_resp = api
        .circuit_compute_vk(circuit_no_vk, settings.clone())
        .map_err(|e| VerifyError::Backend(format!("circuit_compute_vk: {}", e)))?;

    // --- 4. Encode public inputs as 32-byte field elements -------------------
    let pub_input_fields = encode_public_inputs(public_inputs);

    // --- 5. Split flat proof bytes into 32-byte field elements ---------------
    if proof_bytes.len() % 32 != 0 {
        return Err(VerifyError::InvalidProof(format!(
            "proof length {} is not a multiple of 32",
            proof_bytes.len()
        )));
    }
    let proof_fields: Vec<Vec<u8>> = proof_bytes.chunks(32).map(|c| c.to_vec()).collect();

    // --- 6. Verify -----------------------------------------------------------
    let verify_resp = api
        .circuit_verify(&vk_resp.bytes, pub_input_fields, proof_fields, settings)
        .map_err(|e| VerifyError::Backend(format!("circuit_verify: {}", e)))?;

    let _ = api.destroy();

    Ok(verify_resp.verified)
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/// Encode `VotePublicInputs` as a list of 32-byte big-endian field elements,
/// matching the order declared `pub` in the Noir circuit.
///
/// Circuit public input order (must match `src/main.nr`):
///   1. voter_root   (32 bytes)
///   2. election_id  (32 bytes)
///   3. nullifier    (32 bytes)
///   4. choice_index (32 bytes, u32 big-endian padded)
fn encode_public_inputs(pi: &VotePublicInputs) -> Vec<Vec<u8>> {
    let mut choice_field = [0u8; 32];
    choice_field[28..32].copy_from_slice(&pi.choice_index.to_be_bytes());

    vec![
        pi.voter_root.to_vec(),
        pi.election_id.to_vec(),
        pi.nullifier.to_vec(),
        choice_field.to_vec(),
    ]
}

/// Default `ProofSystemSettings` for a standard UltraHonk circuit.
fn default_proof_settings() -> ProofSystemSettings {
    ProofSystemSettings {
        ipa_accumulation: false,
        oracle_hash_type: "poseidon2".into(),
        disable_zk: false,
        optimized_solidity_verifier: false,
    }
}

/// Minimal base64-standard decoder (no external dep beyond the std).
/// Nargo outputs standard base64 (RFC 4648) with `=` padding.
fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    // We delegate to a simple hand-rolled decoder to avoid adding a dep.
    // For production code, use the `base64` crate.
    const TABLE: &[u8; 64] =
        b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

    let mut lookup = [0xffu8; 256];
    for (i, &b) in TABLE.iter().enumerate() {
        lookup[b as usize] = i as u8;
    }

    let input = input.trim_end_matches('=').as_bytes();
    let mut out = Vec::with_capacity(input.len() * 3 / 4);
    let mut buf = 0u32;
    let mut bits = 0u8;

    for &byte in input {
        let val = lookup[byte as usize];
        if val == 0xff {
            return Err(format!("invalid base64 character: {}", byte as char));
        }
        buf = (buf << 6) | val as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
            buf &= (1 << bits) - 1;
        }
    }
    Ok(out)
}
