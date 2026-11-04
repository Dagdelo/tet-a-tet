// SPDX-License-Identifier: AGPL-3.0-or-later

pub(in crate::server) mod probe;
mod signature;
#[cfg(test)]
mod tests;

use crate::{
    config::{DeploymentMode, PolicyMode},
    http_headers,
    server::{
        attachment_signature,
        cors::{self, OriginCheck},
        response::error::text,
        state::AppState,
    },
    storage::StorageError,
};
use axum::{
    body::Body,
    extract::{Path, RawQuery, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    response::Response,
};
use bytes::Bytes;
use fluxer_common::attachment_url_signature::Verdict;
use moka::sync::Cache;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    sync::{Arc, OnceLock},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

struct Caches {
    tombstones: Cache<String, ()>,
    objects: Cache<String, Bytes>,
}
fn caches() -> &'static Caches {
    static CACHES: OnceLock<Caches> = OnceLock::new();
    CACHES.get_or_init(|| Caches {
        tombstones: Cache::new(100_000),
        objects: Cache::builder()
            .max_capacity(64 << 20)
            .weigher(|_: &String, value: &Bytes| value.len() as u32)
            .time_to_live(Duration::from_secs(600))
            .build(),
    })
}
fn authenticated(headers: &HeaderMap, secret: &str) -> bool {
    let Some(auth) = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
    else {
        return false;
    };
    let expected = format!("Bearer {secret}");
    if auth.len() != expected.len() {
        return false;
    }
    auth.bytes()
        .zip(expected.bytes())
        .fold(0u8, |diff, (a, b)| diff | (a ^ b))
        == 0
}

struct ReadRequest {
    sound_id: String,
    file: String,
    query: Option<String>,
    method: Method,
    headers: HeaderMap,
}
#[derive(Default)]
struct Hooks {
    #[cfg(test)]
    pause: Option<(Arc<tokio::sync::Notify>, Arc<tokio::sync::Notify>)>,
}

pub(in crate::server) async fn serve(
    State(app): State<Arc<AppState>>,
    Path((sound_id, file)): Path<(String, String)>,
    RawQuery(query): RawQuery,
    method: Method,
    headers: HeaderMap,
) -> Response {
    serve_inner(
        app,
        ReadRequest {
            sound_id,
            file,
            query,
            method,
            headers,
        },
        Hooks::default(),
    )
    .await
}

async fn serve_inner(app: Arc<AppState>, read: ReadRequest, hooks: Hooks) -> Response {
    let mut user = String::new();
    let mut cache = "none";
    let mut reason = "malformed";
    let check = if app.cfg.cors.mode != PolicyMode::Off {
        Some(cors::check_origin(
            &app.cfg.cors.allowed_origins,
            &read.headers,
        ))
    } else {
        None
    };
    let response = if !serves_media(app.cfg.mode) {
        reason = "mode";
        text(StatusCode::NOT_FOUND, "Not Found")
    } else if check.as_ref() == Some(&OriginCheck::Refused)
        && app.cfg.cors.mode == PolicyMode::Enforce
    {
        cors::refused_response(&read.headers)
    } else {
        if check.as_ref() == Some(&OriginCheck::Refused) {
            cors::log_would_refuse(&read.method, "/tetatet-soundboard", &read.headers);
        }
        let parsed = signature::parse_request(&read.sound_id, &read.file, read.query.as_deref());
        if let Some(request) = parsed {
            user = request.user_id.clone();
            static KEY: OnceLock<[u8; 32]> = OnceLock::new();
            let key =
                KEY.get_or_init(|| signature::derive_key(app.cfg.secret_key.expose().as_bytes()));
            let now = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs();
            match signature::verify(key, &request, now) {
                Err(signature::Rejection::Forged) => {
                    reason = "forged";
                    deny()
                }
                Err(signature::Rejection::Expired) => {
                    reason = "expired";
                    deny()
                }
                Ok(()) => {
                    if caches().tombstones.contains_key(&request.sound_id) {
                        reason = "tombstoned";
                        deny()
                    } else {
                        let data = if let Some(data) = caches().objects.get(&request.hash) {
                            cache = "hit";
                            Some(data)
                        } else {
                            cache = "miss";
                            match app
                                .store
                                .read_object(
                                    &app.cfg.storage.bucket_cdn,
                                    &format!("soundboard/objects/{}.wav", request.hash),
                                )
                                .await
                            {
                                Ok(object) if object.data.len() <= 524_288 => {
                                    if hex::encode(Sha256::digest(&object.data)) != request.hash {
                                        reason = "hash_mismatch";
                                        None
                                    } else {
                                        caches()
                                            .objects
                                            .insert(request.hash.clone(), object.data.clone());
                                        Some(object.data)
                                    }
                                }
                                Ok(_) => {
                                    reason = "hash_mismatch";
                                    None
                                }
                                Err(StorageError::NotFound) => {
                                    reason = "missing";
                                    None
                                }
                                Err(_) => {
                                    reason = "storage_error";
                                    None
                                }
                            }
                        };
                        if let Some(data) = data {
                            #[cfg(test)]
                            if let Some((entered, resume)) = hooks.pause {
                                entered.notify_one();
                                resume.notified().await;
                            }
                            #[cfg(not(test))]
                            let _ = hooks;
                            if caches().tombstones.contains_key(&request.sound_id) {
                                reason = "tombstoned";
                                deny()
                            } else {
                                match app
                                    .store
                                    .head_object(
                                        &app.cfg.storage.bucket_cdn,
                                        &format!("soundboard/tombstones/{}", request.sound_id),
                                    )
                                    .await
                                {
                                    Ok(_) => {
                                        caches().tombstones.insert(request.sound_id.clone(), ());
                                        reason = "tombstoned";
                                        deny()
                                    }
                                    Err(StorageError::NotFound) => {
                                        reason = "ok";
                                        let mut response = Response::new(Body::from(data.clone()));
                                        let h = response.headers_mut();
                                        h.insert(
                                            header::CONTENT_TYPE,
                                            HeaderValue::from_static("audio/wav"),
                                        );
                                        h.insert(
                                            header::CONTENT_LENGTH,
                                            HeaderValue::from_str(&data.len().to_string()).unwrap(),
                                        );
                                        h.insert(
                                            header::CACHE_CONTROL,
                                            HeaderValue::from_str(&format!(
                                                "private, max-age={}, no-transform",
                                                request.expires_at.saturating_sub(now)
                                            ))
                                            .unwrap(),
                                        );
                                        h.insert(
                                            header::X_CONTENT_TYPE_OPTIONS,
                                            HeaderValue::from_static("nosniff"),
                                        );
                                        h.insert(
                                            header::CONTENT_SECURITY_POLICY,
                                            HeaderValue::from_static(http_headers::MEDIA_CSP),
                                        );
                                        h.insert(
                                            header::ACCESS_CONTROL_ALLOW_ORIGIN,
                                            HeaderValue::from_static("*"),
                                        );
                                        response
                                    }
                                    Err(_) => {
                                        reason = "storage_error";
                                        deny()
                                    }
                                }
                            }
                        } else {
                            deny()
                        }
                    }
                }
            }
        } else {
            deny()
        }
    };
    let mut response = response;
    if app.cfg.cors.mode == PolicyMode::Enforce
        && let Some(check) = check
    {
        cors::narrow_response(&check, response.headers_mut());
    }
    tracing::info!(target: "tetatet_soundboard", sound_id = %read.sound_id, user_id = %user, status = %response.status().as_u16(), cache, reason, "soundboard fetch");
    response
}
/// Matches the public media gate in `dispatch::catch_all`: Mp and Upload serve
/// signed media, Static and Relay do not.
fn serves_media(mode: DeploymentMode) -> bool {
    matches!(mode, DeploymentMode::Mp | DeploymentMode::Upload)
}
fn deny() -> Response {
    attachment_signature::denied_response(Verdict::Mismatch)
}

pub(in crate::server) async fn options(
    State(app): State<Arc<AppState>>,
    headers: HeaderMap,
) -> Response {
    if app.cfg.mode == DeploymentMode::Relay {
        return text(StatusCode::NOT_FOUND, "Not Found");
    }
    if app.cfg.cors.mode == PolicyMode::Off {
        return cors::preflight_response(&OriginCheck::Absent);
    }
    let check = cors::check_origin(&app.cfg.cors.allowed_origins, &headers);
    if check == OriginCheck::Refused {
        if app.cfg.cors.mode == PolicyMode::Enforce {
            return cors::refused_response(&headers);
        }
        cors::log_would_refuse(&Method::OPTIONS, "/tetatet-soundboard", &headers);
    }
    cors::preflight_response(&check)
}
#[derive(Deserialize)]
struct Eviction {
    hashes: Vec<String>,
    sound_ids: Vec<String>,
}
pub(in crate::server) async fn evict(
    State(app): State<Arc<AppState>>,
    headers: HeaderMap,
    body: Bytes,
) -> StatusCode {
    if !authenticated(&headers, app.cfg.secret_key.expose()) {
        return StatusCode::UNAUTHORIZED;
    }
    if body.len() > 65536 {
        return StatusCode::BAD_REQUEST;
    }
    let Ok(eviction) = serde_json::from_slice::<Eviction>(&body) else {
        return StatusCode::BAD_REQUEST;
    };
    if eviction.hashes.len() > 100
        || eviction.sound_ids.len() > 100
        || eviction.hashes.len() + eviction.sound_ids.len() == 0
        || !eviction.hashes.iter().all(|h| signature::hex64(h))
        || !eviction
            .sound_ids
            .iter()
            .all(|id| signature::digits(id, 20))
    {
        return StatusCode::BAD_REQUEST;
    }
    for id in eviction.sound_ids {
        caches().tombstones.insert(id, ());
    }
    for hash in eviction.hashes {
        caches().objects.invalidate(&hash);
    }
    StatusCode::NO_CONTENT
}
