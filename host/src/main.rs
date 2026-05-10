mod bb;
mod verifier;
mod pedersen;
mod state;
mod routes;
mod error;

use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;

use axum::Router;
use tower_http::set_header::SetResponseHeaderLayer;
use axum::http::{HeaderName, HeaderValue};

use state::AppState;

#[tokio::main]
async fn main() {
    let circuit_path = PathBuf::from(
        std::env::var("CIRCUIT_PATH")
            .unwrap_or_else(|_| "circuit/target/voter_chain_circuit.json".to_string()),
    );

    let state = Arc::new(AppState::new(circuit_path));

    let app = Router::new()
        .nest("/api", routes::router())
        .with_state(state)
        // Required for multi-threaded Barretenberg WASM proving in browsers.
        .layer(SetResponseHeaderLayer::overriding(
            HeaderName::from_static("cross-origin-opener-policy"),
            HeaderValue::from_static("same-origin"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            HeaderName::from_static("cross-origin-embedder-policy"),
            HeaderValue::from_static("require-corp"),
        ));

    let addr = SocketAddr::from(([0, 0, 0, 0], 3000));
    println!("VoterChain listening on http://{addr}");

    let listener = tokio::net::TcpListener::bind(addr).await.unwrap();
    axum::serve(listener, app).await.unwrap();
}
