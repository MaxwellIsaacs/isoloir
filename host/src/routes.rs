use std::sync::Arc;

use axum::{
    extract::{Path, State},
    http::StatusCode,
    routing::{get, post},
    Json, Router,
};
use rand::Rng;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

use voter_chain_core::{
    blockchain::Election,
    transaction::ProvenVote,
};

use crate::{
    error::{ApiError, BAD_REQUEST, CONFLICT, DB_ERROR, NOT_FOUND, UNAUTHORIZED, UNPROCESSABLE},
    pedersen::build_merkle_tree,
    state::{AppState, ElectionRecord},
    verifier::{verify_vote_proof, VotePublicInputs},
};

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/elections", post(create_election))
        .route("/elections/:id", get(get_election))
        .route("/elections/:id/register", post(register_voter))
        .route("/elections/:id/path/:leaf_index", get(get_merkle_path))
        .route("/elections/:id/open", post(open_voting))
        .route("/elections/:id/votes", post(submit_vote))
        .route("/elections/:id/results", get(get_results))
        .route("/elections/:id/chain", get(get_chain))
        .route("/elections/:id/close", post(close_election))
}

// ── POST /api/elections ───────────────────────────────────────────────────────

#[derive(Deserialize)]
pub struct CreateElectionRequest {
    pub question: String,
    pub options: Vec<String>,
    pub voter_count: u32,
    /// Optional organizer-supplied passphrase. If omitted, the server generates one.
    #[serde(default)]
    pub passphrase: Option<String>,
}

#[derive(Serialize)]
pub struct CreateElectionResponse {
    pub election_id: String,
    pub admin_token: String,
    pub passphrase: String,
    pub max_voters: u32,
}

/// Small, memorable 3-word passphrase. Dev-grade entropy (~40 bits) —
/// raise WORDS size or word count for a real deployment.
fn generate_passphrase() -> String {
    const WORDS: &[&str] = &[
        "amber", "anchor", "aspen", "basin", "birch", "blossom", "brook", "cinder",
        "clover", "cobalt", "copper", "cove", "delta", "dusk", "ember", "fern",
        "fjord", "forge", "glacier", "glow", "harbor", "heather", "ivy", "juniper",
        "kestrel", "lantern", "lilac", "linen", "marble", "meadow", "mica", "mist",
        "moss", "oak", "orchard", "pebble", "pine", "quartz", "raven", "reed",
        "sable", "saffron", "sage", "salt", "shore", "slate", "sparrow", "spruce",
        "tide", "willow",
    ];
    let mut rng = rand::thread_rng();
    let pick = |rng: &mut rand::rngs::ThreadRng| WORDS[rng.gen_range(0..WORDS.len())];
    format!("{}-{}-{}", pick(&mut rng), pick(&mut rng), pick(&mut rng))
}

/// Decode a hex election-id path parameter into 32 raw bytes.
fn decode_id(id: &str) -> Result<[u8; 32], ApiError> {
    let bytes = hex::decode(id).map_err(|_| BAD_REQUEST("invalid election id"))?;
    let arr: [u8; 32] = bytes
        .try_into()
        .map_err(|_| BAD_REQUEST("election id must be 32 bytes"))?;
    Ok(arr)
}

async fn create_election(
    State(state): State<Arc<AppState>>,
    Json(req): Json<CreateElectionRequest>,
) -> Result<Json<CreateElectionResponse>, ApiError> {
    if req.question.is_empty() {
        return Err(BAD_REQUEST("question is required"));
    }
    if req.options.len() < 2 {
        return Err(BAD_REQUEST("at least two options required"));
    }
    if req.voter_count == 0 || req.voter_count > 65536 {
        return Err(BAD_REQUEST("voter_count must be 1–65536"));
    }

    let election_id_bytes: [u8; 32] = rand::thread_rng().gen();
    let election_id_hex = hex::encode(election_id_bytes);

    let options_refs: Vec<&str> = req.options.iter().map(String::as_str).collect();
    let election = Election::new(
        election_id_bytes,
        &req.question,
        options_refs,
    );

    let admin_token = Uuid::new_v4().to_string();

    let passphrase = req.passphrase
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(generate_passphrase);

    // Persist before exposing the election in memory, so a registration can
    // never reference an election row that isn't durable yet.
    state
        .store
        .insert_election(
            &election_id_bytes,
            &req.question,
            &req.options,
            &passphrase,
            req.voter_count,
            &admin_token,
        )
        .await
        .map_err(DB_ERROR)?;

    let record = ElectionRecord {
        election,
        commitments: Vec::new(),
        passphrase: passphrase.clone(),
        max_voters: req.voter_count,
        admin_token: admin_token.clone(),
        tree: None,
    };

    state.elections.lock().unwrap().insert(election_id_hex.clone(), record);

    Ok(Json(CreateElectionResponse {
        election_id: election_id_hex,
        admin_token,
        passphrase,
        max_voters: req.voter_count,
    }))
}

// ── GET /api/elections/:id ────────────────────────────────────────────────────

async fn get_election(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let elections = state.elections.lock().unwrap();
    let rec = elections.get(&id).ok_or_else(NOT_FOUND)?;

    let election_state = if rec.is_registration() {
        "registration"
    } else if rec.is_open() {
        "voting"
    } else {
        "closed"
    };

    let voter_root = rec.tree.as_ref().map(|t| hex::encode(t.root()));

    Ok(Json(json!({
        "election_id": id,
        "question": rec.election.question,
        "options": rec.election.options,
        "state": election_state,
        "registered_voters": rec.commitments.len(),
        "total_slots": rec.max_voters,
        "total_votes": rec.election.total_votes(),
        "voter_root": voter_root,
    })))
}

// ── POST /api/elections/:id/register ─────────────────────────────────────────

#[derive(Deserialize)]
pub struct RegisterRequest {
    /// Election passphrase (shared secret). `invite_code` is kept as an alias for
    /// backwards compatibility with older clients.
    #[serde(alias = "invite_code")]
    pub passphrase: String,
    /// Voter's commitment = pedersen_hash([secret]), hex-encoded 32-byte field element.
    pub commitment: String,
}

async fn register_voter(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Json(req): Json<RegisterRequest>,
) -> Result<Json<Value>, ApiError> {
    let commitment_bytes = hex::decode(&req.commitment)
        .map_err(|_| BAD_REQUEST("commitment must be hex-encoded"))?;
    if commitment_bytes.len() != 32 {
        return Err(BAD_REQUEST("commitment must be 32 bytes"));
    }
    let mut commitment = [0u8; 32];
    commitment.copy_from_slice(&commitment_bytes);

    // Validate and reserve the leaf index under the lock, then release it
    // before the async store write (std MutexGuard is not Send).
    let leaf_index = {
        let mut elections = state.elections.lock().unwrap();
        let rec = elections.get_mut(&id).ok_or_else(NOT_FOUND)?;

        if !rec.is_registration() {
            return Err(CONFLICT("registration is closed"));
        }
        let submitted = req.passphrase.trim().to_lowercase();
        if submitted != rec.passphrase {
            return Err(BAD_REQUEST("passphrase is wrong"));
        }
        if (rec.commitments.len() as u32) >= rec.max_voters {
            return Err(CONFLICT("election is full — all slots taken"));
        }

        let leaf_index = rec.commitments.len() as u32;
        rec.commitments.push(commitment);
        leaf_index
    };

    // Election id is the hex path param decoded back to bytes.
    let id_bytes = decode_id(&id)?;
    state
        .store
        .insert_commitment(&id_bytes, leaf_index, &commitment)
        .await
        .map_err(DB_ERROR)?;

    Ok(Json(json!({
        "leaf_index": leaf_index,
        "message": "registered — retrieve your Merkle path after voting opens"
    })))
}

// ── GET /api/elections/:id/path/:leaf_index ───────────────────────────────────

async fn get_merkle_path(
    State(state): State<Arc<AppState>>,
    Path((id, leaf_index)): Path<(String, usize)>,
) -> Result<Json<Value>, ApiError> {
    let elections = state.elections.lock().unwrap();
    let rec = elections.get(&id).ok_or_else(NOT_FOUND)?;

    if rec.is_registration() {
        return Err(CONFLICT("voting has not opened yet — path not available during registration"));
    }

    let tree = rec.tree.as_ref().ok_or(UNPROCESSABLE("tree not finalised"))?;

    if leaf_index >= tree.leaf_count() {
        return Err(BAD_REQUEST("leaf_index out of range"));
    }

    let path = tree.path(leaf_index);
    let path_hex: Vec<String> = path.iter().map(hex::encode).collect();
    let root_hex = hex::encode(tree.root());

    Ok(Json(json!({
        "leaf_index": leaf_index,
        "merkle_path": path_hex,
        "voter_root": root_hex,
        "note": "voter_root and merkle_path use SHA-256 (placeholder). Real deployment uses Barretenberg Pedersen via bb."
    })))
}

// ── POST /api/elections/:id/open ─────────────────────────────────────────────

#[derive(Deserialize)]
pub struct AdminRequest {
    pub admin_token: String,
}

async fn open_voting(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Json(req): Json<AdminRequest>,
) -> Result<Json<Value>, ApiError> {
    let (voter_root, registered_voters) = {
        let mut elections = state.elections.lock().unwrap();
        let rec = elections.get_mut(&id).ok_or_else(NOT_FOUND)?;

        if rec.admin_token != req.admin_token {
            return Err(UNAUTHORIZED());
        }
        if !rec.is_registration() {
            return Err(CONFLICT("election is not in the registration phase"));
        }
        if rec.commitments.is_empty() {
            return Err(BAD_REQUEST("no voters registered — cannot open voting"));
        }

        let tree = build_merkle_tree(&rec.commitments)
            .map_err(|e| { eprintln!("merkle tree error: {e}"); ApiError(StatusCode::INTERNAL_SERVER_ERROR, "failed to build voter tree") })?;
        let voter_root = tree.root();
        rec.tree = Some(tree);
        rec.election.open_voting(voter_root);
        (voter_root, rec.commitments.len())
    };

    let id_bytes = decode_id(&id)?;
    state
        .store
        .set_voting(&id_bytes, &voter_root)
        .await
        .map_err(DB_ERROR)?;

    Ok(Json(json!({
        "voter_root": hex::encode(voter_root),
        "registered_voters": registered_voters,
        "message": "voting is now open"
    })))
}

// ── POST /api/elections/:id/votes ─────────────────────────────────────────────

#[derive(Deserialize)]
pub struct SubmitVoteRequest {
    /// Nullifier hex (32 bytes).
    pub nullifier: String,
    /// Index into election options.
    pub choice_index: u32,
    /// The voter_root the proof was generated against (hex, 32 bytes).
    pub voter_root: String,
    /// Raw proof bytes, hex-encoded.
    pub proof: String,
}

async fn submit_vote(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Json(req): Json<SubmitVoteRequest>,
) -> Result<Json<Value>, ApiError> {
    // Decode fields first so we fail fast on malformed input.
    let nullifier_bytes = hex::decode(&req.nullifier)
        .map_err(|_| BAD_REQUEST("nullifier must be hex"))?;
    if nullifier_bytes.len() != 32 {
        return Err(BAD_REQUEST("nullifier must be 32 bytes"));
    }
    let mut nullifier = [0u8; 32];
    nullifier.copy_from_slice(&nullifier_bytes);

    let voter_root_bytes = hex::decode(&req.voter_root)
        .map_err(|_| BAD_REQUEST("voter_root must be hex"))?;
    if voter_root_bytes.len() != 32 {
        return Err(BAD_REQUEST("voter_root must be 32 bytes"));
    }
    let mut voter_root = [0u8; 32];
    voter_root.copy_from_slice(&voter_root_bytes);

    let proof_bytes = hex::decode(&req.proof)
        .map_err(|_| BAD_REQUEST("proof must be hex"))?;

    // Decode election_id for the public inputs (no lock needed).
    let election_id = decode_id(&id)?;

    // Hold the lock for the synchronous verify + submit, then release it before
    // the async store writes (std MutexGuard is not Send).
    let (persisted_vote, sealed_block) = {
        let mut elections = state.elections.lock().unwrap();
        let rec = elections.get_mut(&id).ok_or_else(NOT_FOUND)?;

        if !rec.is_open() {
            return Err(CONFLICT("election is not accepting votes"));
        }

        // Verify the ZK proof.
        let public_inputs = VotePublicInputs {
            voter_root,
            election_id,
            nullifier,
            choice_index: req.choice_index,
        };

        let valid = verify_vote_proof(&state.circuit_path, &proof_bytes, &public_inputs)
            .map_err(|e| {
                eprintln!("verifier error: {e}");
                ApiError(StatusCode::INTERNAL_SERVER_ERROR, "proof verification failed")
            })?;

        if !valid {
            return Err(UNPROCESSABLE("proof is cryptographically invalid"));
        }

        // Submit to the election (checks nullifier uniqueness, root match, etc.).
        let vote = ProvenVote {
            election_id,
            nullifier,
            choice_index: req.choice_index,
            voter_root,
            proof: proof_bytes,
        };

        let persisted_vote = vote.clone();
        rec.election.submit_vote(vote).map_err(CONFLICT)?;

        // Seal a block every 10 pending votes (tunable).
        let sealed_block = if rec.election.total_votes() % 10 == 0 {
            rec.election.commit_block();
            Some(rec.election.last_block().clone())
        } else {
            None
        };
        (persisted_vote, sealed_block)
    };

    // Write the vote first (as pending); if a block was just sealed, commit it,
    // which stamps this vote with the block index.
    state
        .store
        .insert_pending_vote(&election_id, &persisted_vote)
        .await
        .map_err(DB_ERROR)?;
    if let Some(block) = sealed_block {
        state
            .store
            .commit_block(&election_id, &block)
            .await
            .map_err(DB_ERROR)?;
    }

    Ok(Json(json!({ "accepted": true })))
}

// ── GET /api/elections/:id/results ───────────────────────────────────────────

async fn get_results(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let elections = state.elections.lock().unwrap();
    let rec = elections.get(&id).ok_or_else(NOT_FOUND)?;

    let tally = rec.election.tally();
    let chain_valid = rec.election.verify_chain();

    let election_state = if rec.is_registration() {
        "registration"
    } else if rec.is_open() {
        "voting"
    } else {
        "closed"
    };

    Ok(Json(json!({
        "question": rec.election.question,
        "options": rec.election.options,
        "state": election_state,
        "tally": tally,
        "total_votes": rec.election.total_votes(),
        "chain_valid": chain_valid,
        "chain_blocks": rec.election.chain_len(),
    })))
}

// ── GET /api/elections/:id/chain ─────────────────────────────────────────────

async fn get_chain(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
) -> Result<Json<Value>, ApiError> {
    let elections = state.elections.lock().unwrap();
    let rec = elections.get(&id).ok_or_else(NOT_FOUND)?;

    // Build a serialisable chain summary.
    // Full proof bytes are omitted for brevity; nullifiers are included.
    let chain = rec.election.export_chain_summary();

    Ok(Json(json!({
        "election_id": id,
        "question": rec.election.question,
        "chain_valid": rec.election.verify_chain(),
        "blocks": chain,
    })))
}

// ── POST /api/elections/:id/close ─────────────────────────────────────────────

async fn close_election(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Json(req): Json<AdminRequest>,
) -> Result<Json<Value>, ApiError> {
    let (final_block, total_votes, chain_valid) = {
        let mut elections = state.elections.lock().unwrap();
        let rec = elections.get_mut(&id).ok_or_else(NOT_FOUND)?;

        if rec.admin_token != req.admin_token {
            return Err(UNAUTHORIZED());
        }
        if rec.is_registration() {
            return Err(CONFLICT("election has not opened yet"));
        }
        if rec.is_closed() {
            return Err(CONFLICT("election is already closed"));
        }

        // A close() flushes any remaining pending votes into a final block.
        let had_pending = !rec.election.pending().is_empty();
        rec.election.close();
        let final_block = if had_pending {
            Some(rec.election.last_block().clone())
        } else {
            None
        };
        (final_block, rec.election.total_votes(), rec.election.verify_chain())
    };

    let id_bytes = decode_id(&id)?;
    if let Some(block) = final_block {
        state
            .store
            .commit_block(&id_bytes, &block)
            .await
            .map_err(DB_ERROR)?;
    }
    state.store.set_closed(&id_bytes).await.map_err(DB_ERROR)?;

    Ok(Json(json!({
        "message": "election closed",
        "total_votes": total_votes,
        "chain_valid": chain_valid,
    })))
}
