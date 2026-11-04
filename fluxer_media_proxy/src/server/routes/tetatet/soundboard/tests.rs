// SPDX-License-Identifier: AGPL-3.0-or-later

use super::*;
use axum::{body::to_bytes, http::header};
use base64::{Engine as _, engine::general_purpose};
use std::path::Path as FsPath;

fn app(mode: &str, root: &FsPath, cors: bool) -> Arc<AppState> {
    let mut env = vec![
        (
            "FLUXER_MEDIA_PROXY_SECRET_KEY".to_owned(),
            "secret".to_owned(),
        ),
        ("FLUXER_MEDIA_PROXY_MODE".to_owned(), mode.to_owned()),
        (
            "FLUXER_MEDIA_PROXY_STORAGE_BACKEND".to_owned(),
            "local".to_owned(),
        ),
        (
            "FLUXER_MEDIA_PROXY_STORAGE_ROOT".to_owned(),
            root.display().to_string(),
        ),
        (
            "FLUXER_MEDIA_PROXY_UPLOAD_RELAY_SECRET_BASE64".to_owned(),
            general_purpose::STANDARD.encode([7u8; 32]),
        ),
    ];
    if cors {
        env.extend([
            ("FLUXER_MEDIA_PROXY_CORS_MODE".into(), "enforce".into()),
            (
                "FLUXER_MEDIA_PROXY_CORS_ALLOWED_ORIGINS".into(),
                "https://web.fluxer.app".into(),
            ),
        ]);
    }
    Arc::new(AppState::for_tests(
        crate::config::Config::load_from_iter(env).unwrap(),
    ))
}
fn write(root: &FsPath, key: &str, data: &[u8]) {
    let path = root.join("cdn").join(key);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, data).unwrap();
}
fn request(id: &str, data: &[u8]) -> ReadRequest {
    let hash = hex::encode(Sha256::digest(data));
    let expires = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs()
        + 300;
    let sig = signature::sign(&signature::derive_key(b"secret"), id, &hash, "123", expires);
    ReadRequest {
        sound_id: id.into(),
        file: format!("{hash}.wav"),
        query: Some(format!("u=123&ex={expires}&hm={sig}")),
        method: Method::GET,
        headers: HeaderMap::new(),
    }
}
fn object(root: &FsPath, data: &[u8]) -> String {
    let hash = hex::encode(Sha256::digest(data));
    write(root, &format!("soundboard/objects/{hash}.wav"), data);
    hash
}
fn auth() -> HeaderMap {
    let mut h = HeaderMap::new();
    h.insert(
        header::AUTHORIZATION,
        HeaderValue::from_static("Bearer secret"),
    );
    h
}
async fn fetch(app: &Arc<AppState>, req: ReadRequest) -> Response {
    serve_inner(app.clone(), req, Hooks::default()).await
}
async fn body(response: Response) -> Bytes {
    to_bytes(response.into_body(), usize::MAX).await.unwrap()
}

#[tokio::test]
async fn fetch_headers_rejections_and_tombstones() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().canonicalize().unwrap();
    let app = app("mp", &root, false);
    let data = b"soundboard fetch test";
    object(&root, data);
    let response = fetch(&app, request("10001", data)).await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()[header::CONTENT_TYPE], "audio/wav");
    assert_eq!(
        response.headers()[header::CONTENT_LENGTH],
        data.len().to_string()
    );
    assert_eq!(
        response.headers()[header::X_CONTENT_TYPE_OPTIONS],
        "nosniff"
    );
    assert_eq!(
        response.headers()[header::CONTENT_SECURITY_POLICY],
        http_headers::MEDIA_CSP
    );
    assert_eq!(response.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN], "*");
    let policy = response.headers()[header::CACHE_CONTROL].to_str().unwrap();
    let age: u64 = policy
        .strip_prefix("private, max-age=")
        .unwrap()
        .strip_suffix(", no-transform")
        .unwrap()
        .parse()
        .unwrap();
    assert!(age > 0 && age <= 300);
    assert_eq!(body(response).await, &data[..]);
    let mut bad = request("10001", data);
    bad.query.as_mut().unwrap().push_str("&extra=1");
    let denied = body(fetch(&app, bad).await).await;
    let mut bads = Vec::new();
    let mut r = request("10001", data);
    r.file = "bad.mp3".into();
    bads.push(r);
    let mut r = request("10001", data);
    r.sound_id = "abc".into();
    bads.push(r);
    let mut r = request("10001", data);
    r.query = Some(format!("u=123&ex=1&hm={}", "A".repeat(43)));
    bads.push(r);
    let mut r = request("10001", data);
    r.query = Some(r.query.unwrap().replace("u=123", "u=124"));
    bads.push(r);
    let mut r = request("10001", data);
    r.file = format!("{}.wav", "a".repeat(64));
    bads.push(r);
    let mut r = request("10001", data);
    let q = r.query.as_mut().unwrap();
    let i = q.len() - 1;
    q.replace_range(i.., if q.ends_with('A') { "B" } else { "A" });
    bads.push(r);
    for r in bads {
        let response = fetch(&app, r).await;
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
        assert_eq!(body(response).await, denied);
    }
    write(&root, "soundboard/tombstones/10002", b"");
    assert_eq!(
        fetch(&app, request("10002", data)).await.status(),
        StatusCode::NOT_FOUND
    );
    write(&root, "soundboard/tombstones/10001", b"");
    assert_eq!(
        fetch(&app, request("10001", data)).await.status(),
        StatusCode::NOT_FOUND
    );
    std::fs::remove_file(root.join("cdn/soundboard/tombstones/10001")).unwrap();
    assert_eq!(
        fetch(&app, request("10001", data)).await.status(),
        StatusCode::NOT_FOUND
    );
}

#[tokio::test]
async fn cache_eviction_and_hash_mismatch() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().canonicalize().unwrap();
    let app = app("mp", &root, false);
    let data = b"eviction test distinct";
    let hash = object(&root, data);
    assert_eq!(
        fetch(&app, request("10003", data)).await.status(),
        StatusCode::OK
    );
    std::fs::remove_file(root.join(format!("cdn/soundboard/objects/{hash}.wav"))).unwrap();
    assert_eq!(
        fetch(&app, request("10003", data)).await.status(),
        StatusCode::OK
    );
    let payload = Bytes::from(format!("{{\"hashes\":[\"{hash}\"],\"sound_ids\":[]}}"));
    assert_eq!(
        evict(State(app.clone()), HeaderMap::new(), payload.clone()).await,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        evict(State(app.clone()), auth(), payload).await,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        fetch(&app, request("10003", data)).await.status(),
        StatusCode::NOT_FOUND
    );
    object(&root, data);
    assert_eq!(
        evict(
            State(app.clone()),
            auth(),
            Bytes::from_static(br#"{"hashes":[],"sound_ids":["10004"]}"#)
        )
        .await,
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        fetch(&app, request("10004", data)).await.status(),
        StatusCode::NOT_FOUND
    );
    let bad = b"expected different hash";
    let hash = hex::encode(Sha256::digest(bad));
    write(
        &root,
        &format!("soundboard/objects/{hash}.wav"),
        b"wrong bytes",
    );
    assert_eq!(
        fetch(&app, request("10005", bad)).await.status(),
        StatusCode::NOT_FOUND
    );
    assert!(caches().objects.get(&hash).is_none());
}

#[tokio::test]
async fn deletion_races_and_failed_head() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().canonicalize().unwrap();
    let app = app("mp", &root, false);
    for (id, action) in [("10006", 0), ("10007", 1), ("10008", 2)] {
        let data = format!("race {id}");
        object(&root, data.as_bytes());
        let entered = Arc::new(tokio::sync::Notify::new());
        let resume = Arc::new(tokio::sync::Notify::new());
        let task = tokio::spawn(serve_inner(
            app.clone(),
            request(id, data.as_bytes()),
            Hooks {
                pause: Some((entered.clone(), resume.clone())),
            },
        ));
        entered.notified().await;
        if action == 0 {
            assert_eq!(
                evict(
                    State(app.clone()),
                    auth(),
                    Bytes::from(format!("{{\"hashes\":[],\"sound_ids\":[\"{id}\"]}}"))
                )
                .await,
                StatusCode::NO_CONTENT
            );
        }
        if action == 1 {
            write(&root, &format!("soundboard/tombstones/{id}"), b"");
        }
        resume.notify_one();
        let response = task.await.unwrap();
        assert_eq!(
            response.status(),
            if action == 2 {
                StatusCode::OK
            } else {
                StatusCode::NOT_FOUND
            }
        );
        if action == 1 {
            assert!(caches().tombstones.contains_key(id));
        }
    }
    #[cfg(unix)]
    {
        let data = b"invalid head distinct";
        object(&root, data);
        let path = root.join("cdn/soundboard/tombstones/10009");
        std::os::unix::fs::symlink("/does-not-exist", path).unwrap();
        assert_eq!(
            fetch(&app, request("10009", data)).await.status(),
            StatusCode::NOT_FOUND
        );
    }
}

#[tokio::test]
async fn cors_and_modes() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().canonicalize().unwrap();
    let app = app("mp", &root, true);
    let data = b"cors distinct";
    object(&root, data);
    let mut allowed = HeaderMap::new();
    allowed.insert(
        header::ORIGIN,
        HeaderValue::from_static("https://web.fluxer.app"),
    );
    allowed.insert(
        header::ACCESS_CONTROL_REQUEST_METHOD,
        HeaderValue::from_static("GET"),
    );
    assert_eq!(
        options(State(app.clone()), allowed.clone()).await.status(),
        StatusCode::NO_CONTENT
    );
    let mut r = request("10010", data);
    r.headers = allowed;
    let response = fetch(&app, r).await;
    assert_eq!(
        response.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN],
        "https://web.fluxer.app"
    );
    assert!(
        response.headers()[header::VARY]
            .to_str()
            .unwrap()
            .contains("Origin")
    );
    let mut evil = HeaderMap::new();
    evil.insert(
        header::ORIGIN,
        HeaderValue::from_static("https://evil.example"),
    );
    assert_eq!(
        options(State(app.clone()), evil.clone()).await.status(),
        StatusCode::FORBIDDEN
    );
    let mut r = request("10010", data);
    r.headers = evil;
    assert_eq!(fetch(&app, r).await.status(), StatusCode::FORBIDDEN);
    for mode in ["static", "relay"] {
        let other = self::app(mode, &root, false);
        assert_eq!(
            fetch(&other, request("10010", data)).await.status(),
            StatusCode::NOT_FOUND
        );
    }
}

#[tokio::test]
async fn head_is_empty_through_router() {
    use tower::ServiceExt;
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().canonicalize().unwrap();
    let app = app("mp", &root, false);
    let data = b"head distinct";
    object(&root, data);
    let r = request("10011", data);
    let uri = format!(
        "/tetatet-soundboard/{}/{}?{}",
        r.sound_id,
        r.file,
        r.query.unwrap()
    );
    let router = axum::Router::new()
        .route(
            "/tetatet-soundboard/{sound_id}/{file}",
            axum::routing::get(serve),
        )
        .with_state(app);
    let response = router
        .oneshot(
            axum::http::Request::builder()
                .method(Method::HEAD)
                .uri(uri)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert!(body(response).await.is_empty());
}

#[tokio::test]
async fn probe_validation_permits_and_decoder() {
    use axum::response::IntoResponse;
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().canonicalize().unwrap();
    let app = app("mp", &root, false);
    let call = |headers, data| probe::probe(State(app.clone()), headers, data);
    assert_eq!(
        call(HeaderMap::new(), Bytes::from_static(br#"{"base64":""}"#))
            .await
            .into_response()
            .status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        call(auth(), Bytes::from(vec![b' '; 720_001]))
            .await
            .into_response()
            .status(),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        call(auth(), Bytes::from_static(br#"{"base64":"!"}"#))
            .await
            .into_response()
            .status(),
        StatusCode::BAD_REQUEST
    );
    let p1 = probe::PERMITS.try_acquire().unwrap();
    let p2 = probe::PERMITS.try_acquire().unwrap();
    assert_eq!(
        call(auth(), Bytes::from_static(br#"{"base64":""}"#))
            .await
            .into_response()
            .status(),
        StatusCode::SERVICE_UNAVAILABLE
    );
    drop((p1, p2));
    let response = call(auth(), Bytes::from_static(br#"{"base64":"AQIDBA=="}"#))
        .await
        .into_response();
    assert_eq!(response.status(), StatusCode::OK);
    let json: serde_json::Value = serde_json::from_slice(&body(response).await).unwrap();
    assert!(json["duration_seconds"].is_null());
    let mut wav = Vec::new();
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(36u32 + 16000).to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&8000u32.to_le_bytes());
    wav.extend_from_slice(&16000u32.to_le_bytes());
    wav.extend_from_slice(&2u16.to_le_bytes());
    wav.extend_from_slice(&16u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&16000u32.to_le_bytes());
    wav.resize(wav.len() + 16000, 0);
    let payload = Bytes::from(
        serde_json::json!({"base64": general_purpose::STANDARD.encode(wav)}).to_string(),
    );
    let response = call(auth(), payload).await.into_response();
    let json: serde_json::Value = serde_json::from_slice(&body(response).await).unwrap();
    assert!((json["duration_seconds"].as_f64().unwrap() - 1.0).abs() < 0.02);
}

// A scoped subscriber races with tracing's process-wide callsite interest cache when other
// tests hit the same callsite concurrently, so this test installs one global subscriber instead.
static LOG_OUTPUT: std::sync::OnceLock<Arc<std::sync::Mutex<Vec<u8>>>> = std::sync::OnceLock::new();

fn capture_logs() -> Arc<std::sync::Mutex<Vec<u8>>> {
    use std::io::{self, Write};
    #[derive(Clone)]
    struct Writer(Arc<std::sync::Mutex<Vec<u8>>>);
    impl Write for Writer {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(buf);
            Ok(buf.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }
    LOG_OUTPUT
        .get_or_init(|| {
            let output = Arc::new(std::sync::Mutex::new(Vec::new()));
            let writer = Writer(output.clone());
            let subscriber = tracing_subscriber::fmt()
                .without_time()
                .with_ansi(false)
                .with_writer(move || writer.clone())
                .finish();
            tracing::subscriber::set_global_default(subscriber).unwrap();
            output
        })
        .clone()
}

#[tokio::test(flavor = "current_thread")]
async fn fetch_logs_do_not_include_signature() {
    let output = capture_logs();
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().canonicalize().unwrap();
    let app = app("mp", &root, false);
    let data = b"log distinct";
    object(&root, data);
    let r = request("10012", data);
    let sig = r
        .query
        .as_ref()
        .unwrap()
        .split("hm=")
        .nth(1)
        .unwrap()
        .to_owned();
    assert_eq!(fetch(&app, r).await.status(), StatusCode::OK);
    let mut r = request("10013", data);
    let denied_sig = r
        .query
        .as_ref()
        .unwrap()
        .split("hm=")
        .nth(1)
        .unwrap()
        .to_owned();
    r.query.as_mut().unwrap().push_str("&extra=1");
    assert_eq!(fetch(&app, r).await.status(), StatusCode::NOT_FOUND);
    let logged = String::from_utf8(output.lock().unwrap().clone()).unwrap();
    let ours: Vec<&str> = logged
        .lines()
        .filter(|line| line.contains("sound_id=10012") || line.contains("sound_id=10013"))
        .collect();
    assert!(
        ours.iter()
            .any(|line| line.contains("sound_id=10012") && line.contains("user_id="))
    );
    assert!(
        ours.iter()
            .any(|line| line.contains("sound_id=10013") && line.contains("user_id="))
    );
    let ours = ours.join(" ");
    assert!(!ours.contains("hm="));
    assert!(!logged.contains(&sig) && !logged.contains(&denied_sig));
    assert!(fluxer_common::attachment_url_signature::SIGNATURE_PARAMETER_NAMES.contains(&"ex"));
    assert!(fluxer_common::attachment_url_signature::SIGNATURE_PARAMETER_NAMES.contains(&"hm"));
}

fn log_lines(output: &Arc<std::sync::Mutex<Vec<u8>>>, sound_id: &str) -> String {
    let logged = String::from_utf8(output.lock().unwrap().clone()).unwrap();
    let needle = format!("sound_id={sound_id} ");
    logged
        .lines()
        .filter(|line| line.contains(&needle))
        .collect::<Vec<_>>()
        .join("\n")
}
fn hm_of(req: &ReadRequest) -> String {
    req.query
        .as_ref()
        .unwrap()
        .split("hm=")
        .nth(1)
        .unwrap()
        .to_owned()
}

#[tokio::test(flavor = "current_thread")]
async fn upload_mode_serves_signed_media() {
    let output = capture_logs();
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().canonicalize().unwrap();
    let app = app("upload", &root, false);
    assert_eq!(app.cfg.mode, DeploymentMode::Upload);
    let data = b"upload mode serves";
    object(&root, data);
    let req = request("10020", data);
    let sig = hm_of(&req);
    let response = fetch(&app, req).await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()[header::CONTENT_TYPE], "audio/wav");
    assert_eq!(body(response).await, &data[..]);
    let ok = log_lines(&output, "10020");
    assert!(
        ok.contains("status=200") && ok.contains("reason=\"ok\""),
        "{ok}"
    );
    assert!(!ok.contains(&sig), "{ok}");
    let mut forged = request("10023", data);
    let q = forged.query.as_mut().unwrap();
    let i = q.len() - 1;
    q.replace_range(i.., if q.ends_with('A') { "B" } else { "A" });
    assert_eq!(fetch(&app, forged).await.status(), StatusCode::NOT_FOUND);
    let denied = log_lines(&output, "10023");
    assert!(denied.contains("reason=\"forged\""), "{denied}");
}

#[tokio::test(flavor = "current_thread")]
async fn static_and_relay_modes_refuse_with_mode_reason() {
    let output = capture_logs();
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().canonicalize().unwrap();
    let data = b"refused modes";
    object(&root, data);
    for (name, mode, id) in [
        ("static", DeploymentMode::Static, "10021"),
        ("relay", DeploymentMode::Relay, "10024"),
    ] {
        let app = app(name, &root, false);
        assert_eq!(app.cfg.mode, mode);
        let req = request(id, data);
        let sig = hm_of(&req);
        let response = fetch(&app, req).await;
        assert_eq!(response.status(), StatusCode::NOT_FOUND, "{name}");
        assert_eq!(body(response).await, "Not Found", "{name}");
        let logged = log_lines(&output, id);
        assert!(logged.contains("status=404"), "{name}: {logged}");
        assert!(logged.contains("reason=\"mode\""), "{name}: {logged}");
        assert!(!logged.contains("malformed"), "{name}: {logged}");
        assert!(!logged.contains(&sig), "{name}: {logged}");
    }
}

#[tokio::test(flavor = "current_thread")]
async fn malformed_request_still_logs_malformed_in_upload_mode() {
    let output = capture_logs();
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().canonicalize().unwrap();
    let app = app("upload", &root, false);
    let mut req = request("10022", b"x");
    req.file = "bad.mp3".into();
    assert_eq!(fetch(&app, req).await.status(), StatusCode::NOT_FOUND);
    let logged = log_lines(&output, "10022");
    assert!(logged.contains("reason=\"malformed\""), "{logged}");
}

#[tokio::test]
async fn preflight_follows_mode_gate() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().canonicalize().unwrap();
    for (name, status) in [
        ("mp", StatusCode::NO_CONTENT),
        ("upload", StatusCode::NO_CONTENT),
        ("static", StatusCode::NO_CONTENT),
        ("relay", StatusCode::NOT_FOUND),
    ] {
        let app = app(name, &root, false);
        assert_eq!(
            options(State(app), HeaderMap::new()).await.status(),
            status,
            "{name}"
        );
    }
}
