// SPDX-License-Identifier: AGPL-3.0-or-later

use super::authenticated;
use crate::{
    media_process::{self, NativeCost},
    metrics,
    server::{state::AppState, transform::execution::deadline_instant},
};
use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use bytes::Bytes;
use serde::Deserialize;
use std::sync::Arc;
use tokio::sync::Semaphore;

pub(super) static PERMITS: Semaphore = Semaphore::const_new(2);
#[derive(Deserialize)]
struct Input {
    base64: String,
}
pub(in crate::server) async fn probe(
    State(app): State<Arc<AppState>>,
    headers: HeaderMap,
    body: Bytes,
) -> impl IntoResponse {
    if !authenticated(&headers, app.cfg.secret_key.expose()) {
        return (StatusCode::UNAUTHORIZED, Json(serde_json::Value::Null));
    }
    if body.len() > 720_000 {
        return (StatusCode::BAD_REQUEST, Json(serde_json::Value::Null));
    }
    let Ok(input) = serde_json::from_slice::<Input>(&body) else {
        return (StatusCode::BAD_REQUEST, Json(serde_json::Value::Null));
    };
    let Ok(data) = STANDARD.decode(input.base64) else {
        return (StatusCode::BAD_REQUEST, Json(serde_json::Value::Null));
    };
    if data.len() > 524_288 {
        return (StatusCode::BAD_REQUEST, Json(serde_json::Value::Null));
    }
    let Ok(_permit) = PERMITS.try_acquire() else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(serde_json::Value::Null),
        );
    };
    let deadline_ms = metrics::now_ms() + 2_000;
    let duration = app
        .media
        .transforms()
        .tasks()
        .run_native(
            deadline_instant(Some(deadline_ms)),
            move || Ok(NativeCost::Bytes(64 << 20)),
            move || {
                Ok(media_process::audio_duration_seconds(
                    &data,
                    Some(deadline_ms),
                )?)
            },
        )
        .await
        .ok()
        .flatten();
    (
        StatusCode::OK,
        Json(serde_json::json!({"duration_seconds": duration})),
    )
}
