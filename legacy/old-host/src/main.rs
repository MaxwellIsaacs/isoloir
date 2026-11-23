mod bb;
mod verifier;
mod pedersen;
mod state;
mod store;
mod routes;
mod error;

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;

use axum::Router;

use state::AppState;

#[tokio::main]
async fn main() {
    let circuit_path = PathBuf::from(
        std::env::var("CIRCUIT_PATH")
            .unwrap_or_else(|_| "circuit/target/voter_chain_circuit.json".to_string()),
    );

    let db_url = std::env::var("DATABASE_URL")
        .unwrap_or_else(|_| "sqlite://voterchain.db?mode=rwc".to_string());

    let state = match AppState::connect(circuit_path, &db_url).await {
        Ok(s) => Arc::new(s),
        Err(e) => {
            eprintln!("failed to open database at {db_url}: {e}");
            std::process::exit(1);
        }
    };

    // No COOP/COEP headers: bb.js ships its WASM as an inlined data URL that
    // browsers refuse to fetch under `require-corp`, which forces single-thread
    // proving anyway. The reverse proxy serves the frontend; the API is
    // same-origin behind it, so these headers add nothing here.
    let app = Router::new()
        .nest("/api", routes::router())
        .with_state(state);

    // Bind to loopback by default — Caddy (or any reverse proxy) terminates TLS
    // and forwards to us. Override with BIND_ADDR=0.0.0.0:3000 for direct access.
    let addr: SocketAddr = std::env::var("BIND_ADDR")
        .unwrap_or_else(|_| "127.0.0.1:3000".to_string())
        .parse()
        .expect("BIND_ADDR must be host:port");
    println!("VoterChain listening on http://{addr}");

    let listener = tokio::net::TcpListener::bind(addr).await.unwrap();
    axum::serve(listener, app).await.unwrap();
}
