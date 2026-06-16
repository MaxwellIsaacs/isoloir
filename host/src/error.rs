use axum::{http::StatusCode, response::{IntoResponse, Response}, Json};
use serde_json::json;

pub struct ApiError(pub StatusCode, pub &'static str);

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": self.1 }))).into_response()
    }
}

pub const BAD_REQUEST: fn(&'static str) -> ApiError = |msg| ApiError(StatusCode::BAD_REQUEST, msg);
#[allow(non_snake_case)]
pub fn NOT_FOUND() -> ApiError { ApiError(StatusCode::NOT_FOUND, "election not found") }
#[allow(non_snake_case)]
pub fn UNAUTHORIZED() -> ApiError { ApiError(StatusCode::UNAUTHORIZED, "invalid admin token") }
pub const CONFLICT: fn(&'static str) -> ApiError = |msg| ApiError(StatusCode::CONFLICT, msg);
pub const UNPROCESSABLE: fn(&'static str) -> ApiError = |msg| ApiError(StatusCode::UNPROCESSABLE_ENTITY, msg);

/// Map a storage error to a 500, logging the detail (which is not exposed to
/// the client).
#[allow(non_snake_case)]
pub fn DB_ERROR(e: sqlx::Error) -> ApiError {
    eprintln!("database error: {e}");
    ApiError(StatusCode::INTERNAL_SERVER_ERROR, "storage error")
}
