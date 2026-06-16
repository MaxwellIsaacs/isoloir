//! End-to-end persistence round-trip: drive an election's lifecycle through the
//! `Store` exactly as the route handlers do, then reconnect to the same database
//! file and assert the rehydrated state is identical (tally, chain, nullifiers).
//!
//! This does not touch `bb` or proof verification — it validates the storage and
//! rehydration layer, which is the new code.

use voter_chain_core::blockchain::{Election, ElectionState};
use voter_chain_core::transaction::ProvenVote;

// The store module lives in the binary crate; pull it in directly for the test.
#[path = "../src/store.rs"]
mod store;
use store::Store;

fn vote(election_id: [u8; 32], n: u8, choice: u32) -> ProvenVote {
    let mut nullifier = [0u8; 32];
    nullifier[0] = n;
    ProvenVote {
        election_id,
        nullifier,
        choice_index: choice,
        voter_root: [7u8; 32],
        proof: vec![n; 64],
    }
}

#[tokio::test]
async fn election_survives_restart() {
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("test.db");
    let db_url = format!("sqlite://{}?mode=rwc", db_path.display());

    let id = [42u8; 32];
    let options = vec!["yes".to_string(), "no".to_string()];

    // ── Session 1: build the election in memory and write through to storage ──
    {
        let store = Store::connect(&db_url).await.unwrap();

        store
            .insert_election(&id, "ship it?", &options, "amber-oak-tide", 3, "admin-tok")
            .await
            .unwrap();

        // Mirror an in-memory Election so we persist real block hashes.
        let mut election =
            Election::new(id, "ship it?", options.iter().map(String::as_str).collect());

        // Register three commitments.
        for i in 0..3u32 {
            let mut c = [0u8; 32];
            c[0] = i as u8 + 1;
            store.insert_commitment(&id, i, &c).await.unwrap();
        }

        let voter_root = [7u8; 32];
        election.open_voting(voter_root);
        store.set_voting(&id, &voter_root).await.unwrap();

        // Two votes, sealed into a block; one left pending.
        for (n, choice) in [(1u8, 0u32), (2u8, 1u32)] {
            let v = vote(id, n, choice);
            store.insert_pending_vote(&id, &v).await.unwrap();
            election.submit_vote(v).unwrap();
        }
        election.commit_block();
        store.commit_block(&id, election.last_block()).await.unwrap();

        // A third vote that stays pending (not yet sealed).
        let v = vote(id, 3, 0);
        store.insert_pending_vote(&id, &v).await.unwrap();
        election.submit_vote(v).unwrap();

        assert_eq!(election.total_votes(), 3);
        assert!(election.verify_chain());
    } // store dropped — simulate shutdown

    // ── Session 2: reconnect and rehydrate ──
    let store = Store::connect(&db_url).await.unwrap();
    let mut all = store.load_all().await.unwrap();
    assert_eq!(all.len(), 1, "exactly one election should be persisted");
    let p = all.remove(0);

    assert_eq!(p.id, id);
    assert_eq!(p.question, "ship it?");
    assert_eq!(p.options, options);
    assert_eq!(p.state, "voting");
    assert_eq!(p.voter_root, Some([7u8; 32]));
    assert_eq!(p.passphrase, "amber-oak-tide");
    assert_eq!(p.max_voters, 3);
    assert_eq!(p.commitments.len(), 3, "all commitments restored in order");
    assert_eq!(p.committed_blocks.len(), 1, "one committed block");
    assert_eq!(p.committed_blocks[0].votes.len(), 2, "block holds 2 votes");
    assert_eq!(p.pending.len(), 1, "one pending vote restored");

    let committed: Vec<_> = p
        .committed_blocks
        .iter()
        .map(|b| {
            voter_chain_core::block::Block::from_parts(
                b.block_index,
                b.timestamp,
                b.votes.clone(),
                b.previous_hash,
                b.hash,
            )
        })
        .collect();

    let state = ElectionState::from_str(&p.state).unwrap();
    let election = Election::from_persisted(
        p.id,
        p.question.clone(),
        p.options.clone(),
        p.voter_root,
        state,
        committed,
        p.pending.clone(),
    );

    // The rehydrated election must match the pre-restart state exactly.
    assert!(election.verify_chain(), "persisted block hashes must still chain");
    assert_eq!(election.total_votes(), 3, "nullifier set rebuilt from votes");
    // tally() counts only committed blocks; the pending vote is not yet sealed.
    let tally = election.tally();
    assert_eq!(tally["yes"], 1, "one committed vote for 'yes' (choice 0)");
    assert_eq!(tally["no"], 1, "one committed vote for 'no' (choice 1)");

    // Double-vote prevention persists at the DB layer too.
    let dup = vote(id, 1, 0); // nullifier byte 1 already used
    let err = store.insert_pending_vote(&id, &dup).await;
    assert!(err.is_err(), "duplicate nullifier rejected by PRIMARY KEY");
}
