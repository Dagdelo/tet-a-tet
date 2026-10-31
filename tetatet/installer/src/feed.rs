// SPDX-License-Identifier: AGPL-3.0-or-later
//! Signed feed checks (tetatet/docs/updater.md, section 4.2) and URL parsing. No I/O here, so
//! the tests run on any platform.

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use ed25519_dalek::{Signature, VerifyingKey};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::fmt;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FeedError {
    SigJson(String),
    SigVersion(u64),
    UnknownKey(String),
    BadKey(String),
    SigEncoding,
    BadSignature,
    Payload(&'static str),
    HashMismatch,
    Channel { want: String, got: String },
    Target { want: String, got: String },
    Name { want: String, got: String },
    LatestJson(String),
    Build { payload: String, file: String },
    NoSetup,
    Url(UrlError),
    SetupHash,
    SetupSize(u64),
}

impl fmt::Display for FeedError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            FeedError::SigJson(e) => write!(f, "latest.sig is not valid JSON: {e}"),
            FeedError::SigVersion(v) => write!(f, "latest.sig has unsupported version {v}"),
            FeedError::UnknownKey(k) => write!(f, "latest.sig names unknown key {k:?}"),
            FeedError::BadKey(k) => write!(f, "baked key {k} is malformed"),
            FeedError::SigEncoding => write!(f, "latest.sig signature is not 64 bytes of base64"),
            FeedError::BadSignature => write!(f, "latest.sig signature does not verify"),
            FeedError::Payload(why) => write!(f, "signed payload is malformed: {why}"),
            FeedError::HashMismatch => write!(f, "sha256 of latest does not match the signature"),
            FeedError::Channel { want, got } => {
                write!(f, "signed for channel {got:?}, want {want:?}")
            }
            FeedError::Target { want, got } => {
                write!(f, "signed for target {got:?}, want {want:?}")
            }
            FeedError::Name { want, got } => write!(f, "signed for file {got:?}, want {want:?}"),
            FeedError::LatestJson(e) => write!(f, "latest is not valid: {e}"),
            FeedError::Build { payload, file } => {
                write!(
                    f,
                    "signed build {payload:?} differs from latest version {file:?}"
                )
            }
            FeedError::NoSetup => write!(f, "latest has no files.setup"),
            FeedError::Url(e) => write!(f, "files.setup.url: {e}"),
            FeedError::SetupHash => write!(f, "files.setup.sha256 is not 64 hex digits"),
            FeedError::SetupSize(s) => write!(f, "files.setup.size {s} is out of range"),
        }
    }
}

/// What the signed payload must say for this build and file.
pub struct Expect<'a> {
    pub channel: &'a str,
    pub target: &'a str,
    pub name: &'a str,
}

/// Which URLs the stub may fetch.
#[derive(Clone, Copy)]
pub struct UrlPolicy<'a> {
    pub host: &'a str,
    /// Also accept `http://127.0.0.1:<port>/...` (local-feed debug builds only).
    pub allow_loopback_http: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Payload {
    pub ch: String,
    pub target: String,
    pub name: String,
    pub build: String,
    pub ts: u64,
    pub sha256: [u8; 32],
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SetupFile {
    pub name: String,
    pub url: Url,
    pub sha256: [u8; 32],
    pub size: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Verified {
    pub key_id: String,
    pub build: String,
    pub release: Option<String>,
    pub ts: u64,
    pub setup: SetupFile,
}

#[derive(Deserialize)]
struct SigFile {
    v: u64,
    key_id: String,
    payload: String,
    sig: String,
}

#[derive(Deserialize)]
struct Latest {
    version: String,
    #[serde(default)]
    release: Option<String>,
    files: LatestFiles,
}

#[derive(Deserialize)]
struct LatestFiles {
    #[serde(default)]
    setup: Option<FileEntry>,
}

#[derive(Deserialize)]
struct FileEntry {
    name: String,
    url: String,
    sha256: String,
    size: u64,
}

/// Runs checks 1-4 and 6 of section 4.2 on `latest` and its `.sig`, then returns the
/// Setup.exe entry. Check 5 (rollback store) is not done by the stub.
pub fn verify_latest(
    latest: &[u8],
    sig_file: &[u8],
    keys: &[(&str, &str)],
    expect: &Expect<'_>,
    max_setup_size: u64,
    policy: UrlPolicy<'_>,
) -> Result<Verified, FeedError> {
    let (key_id, payload) = verify_signature(sig_file, keys)?;

    // 2. The bytes we fetched are the bytes that were signed.
    let digest: [u8; 32] = Sha256::digest(latest).into();
    if digest != payload.sha256 {
        return Err(FeedError::HashMismatch);
    }

    // 3. Bound to this channel, platform and file.
    if payload.ch != expect.channel {
        return Err(FeedError::Channel {
            want: expect.channel.into(),
            got: payload.ch,
        });
    }
    if payload.target != expect.target {
        return Err(FeedError::Target {
            want: expect.target.into(),
            got: payload.target,
        });
    }
    if payload.name != expect.name {
        return Err(FeedError::Name {
            want: expect.name.into(),
            got: payload.name,
        });
    }

    // 4. The signed build is the version inside the file.
    let doc: Latest =
        serde_json::from_slice(latest).map_err(|e| FeedError::LatestJson(e.to_string()))?;
    if doc.version != payload.build {
        return Err(FeedError::Build {
            payload: payload.build,
            file: doc.version,
        });
    }

    // 6. Every URL we take from the file stays on our host.
    let setup = doc.files.setup.ok_or(FeedError::NoSetup)?;
    let url = parse_url(&setup.url, policy).map_err(FeedError::Url)?;
    let sha256 = parse_hex32(&setup.sha256).ok_or(FeedError::SetupHash)?;
    if setup.size == 0 || setup.size > max_setup_size {
        return Err(FeedError::SetupSize(setup.size));
    }

    Ok(Verified {
        key_id,
        build: doc.version,
        release: doc.release,
        ts: payload.ts,
        setup: SetupFile {
            name: setup.name,
            url,
            sha256,
            size: setup.size,
        },
    })
}

/// Check 1: `key_id` names a baked key and the signature verifies over `payload`.
pub fn verify_signature(
    sig_file: &[u8],
    keys: &[(&str, &str)],
) -> Result<(String, Payload), FeedError> {
    let sig: SigFile =
        serde_json::from_slice(sig_file).map_err(|e| FeedError::SigJson(e.to_string()))?;
    if sig.v != 1 {
        return Err(FeedError::SigVersion(sig.v));
    }
    let (_, key_b64) = keys
        .iter()
        .find(|(id, _)| *id == sig.key_id)
        .ok_or_else(|| FeedError::UnknownKey(sig.key_id.clone()))?;
    let key_bytes: [u8; 32] = B64
        .decode(key_b64)
        .ok()
        .and_then(|b| b.try_into().ok())
        .ok_or_else(|| FeedError::BadKey(sig.key_id.clone()))?;
    let key =
        VerifyingKey::from_bytes(&key_bytes).map_err(|_| FeedError::BadKey(sig.key_id.clone()))?;
    let sig_bytes: [u8; 64] = B64
        .decode(sig.sig.as_bytes())
        .ok()
        .and_then(|b| b.try_into().ok())
        .ok_or(FeedError::SigEncoding)?;
    key.verify_strict(sig.payload.as_bytes(), &Signature::from_bytes(&sig_bytes))
        .map_err(|_| FeedError::BadSignature)?;
    let payload = parse_payload(&sig.payload)?;
    Ok((sig.key_id, payload))
}

/// Parses the exact payload text:
/// `tetatet-feed v1\nch=..\ntarget=..\nname=..\nbuild=..\nts=..\nsha256=..`
pub fn parse_payload(text: &str) -> Result<Payload, FeedError> {
    let mut lines = text.split('\n');
    if lines.next() != Some("tetatet-feed v1") {
        return Err(FeedError::Payload("first line is not \"tetatet-feed v1\""));
    }
    let mut field = |key: &'static str| -> Result<String, FeedError> {
        let line = lines.next().ok_or(FeedError::Payload("missing line"))?;
        let value = line
            .strip_prefix(key)
            .and_then(|r| r.strip_prefix('='))
            .ok_or(FeedError::Payload("fields out of order or misnamed"))?;
        if value.is_empty() || value.chars().any(|c| c.is_control()) {
            return Err(FeedError::Payload("empty or invalid value"));
        }
        Ok(value.to_owned())
    };
    let ch = field("ch")?;
    let target = field("target")?;
    let name = field("name")?;
    let build = field("build")?;
    let ts_text = field("ts")?;
    let sha_text = field("sha256")?;
    if lines.next().is_some() {
        return Err(FeedError::Payload("extra lines"));
    }
    if !ts_text.bytes().all(|b| b.is_ascii_digit()) || ts_text.len() > 19 {
        return Err(FeedError::Payload("ts is not unix seconds"));
    }
    let ts = ts_text
        .parse::<u64>()
        .map_err(|_| FeedError::Payload("ts is not unix seconds"))?;
    if sha_text.bytes().any(|b| b.is_ascii_uppercase()) {
        return Err(FeedError::Payload("sha256 is not lowercase hex"));
    }
    let sha256 = parse_hex32(&sha_text).ok_or(FeedError::Payload("sha256 is not 64 hex digits"))?;
    Ok(Payload {
        ch,
        target,
        name,
        build,
        ts,
        sha256,
    })
}

pub fn parse_hex32(s: &str) -> Option<[u8; 32]> {
    let b = s.as_bytes();
    if b.len() != 64 {
        return None;
    }
    let mut out = [0u8; 32];
    for (o, i) in out.iter_mut().zip((0..64).step_by(2)) {
        let hi = (b[i] as char).to_digit(16)?;
        let lo = (b[i + 1] as char).to_digit(16)?;
        *o = (hi * 16 + lo) as u8;
    }
    Some(out)
}

pub fn hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        s.push(DIGITS[(b >> 4) as usize] as char);
        s.push(DIGITS[(b & 15) as usize] as char);
    }
    s
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Url {
    pub secure: bool,
    pub host: String,
    pub port: u16,
    /// Starts with `/`.
    pub path: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UrlError {
    Scheme,
    Host,
    Path,
}

impl fmt::Display for UrlError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            UrlError::Scheme => "not https",
            UrlError::Host => "host is not the feed host",
            UrlError::Path => "path has characters the stub does not accept",
        })
    }
}

/// Accepts `https://<host>/<path>` with the exact host and no port, user info, query,
/// fragment or percent-encoding (a server could decode `%2e%2e` to `..`). With
/// `allow_loopback_http`, also `http://127.0.0.1:<port>/<path>`.
pub fn parse_url(url: &str, policy: UrlPolicy<'_>) -> Result<Url, UrlError> {
    let (secure, rest) = if let Some(r) = url.strip_prefix("https://") {
        (true, r)
    } else if let Some(r) = url
        .strip_prefix("http://")
        .filter(|_| policy.allow_loopback_http)
    {
        (false, r)
    } else {
        return Err(UrlError::Scheme);
    };
    let slash = rest.find('/').ok_or(UrlError::Path)?;
    let (authority, path) = rest.split_at(slash);
    let (host, port) = if secure {
        if authority != policy.host {
            return Err(UrlError::Host);
        }
        (authority, 443)
    } else {
        let port = authority
            .strip_prefix("127.0.0.1:")
            .filter(|p| !p.is_empty() && p.len() <= 5 && p.bytes().all(|b| b.is_ascii_digit()))
            .and_then(|p| p.parse::<u16>().ok())
            .filter(|p| *p != 0)
            .ok_or(UrlError::Host)?;
        ("127.0.0.1", port)
    };
    let path_ok = path.len() > 1
        && path
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"/-._~+".contains(&b))
        && !path.split('/').any(|seg| seg == "..");
    if !path_ok {
        return Err(UrlError::Path);
    }
    Ok(Url {
        secure,
        host: host.into(),
        port,
        path: path.into(),
    })
}

impl fmt::Display for Url {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.secure {
            write!(f, "https://{}{}", self.host, self.path)
        } else {
            write!(f, "http://{}:{}{}", self.host, self.port, self.path)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::{Signer, SigningKey};

    const PROD: UrlPolicy<'static> = UrlPolicy {
        host: "pkgs.tetatet.app.br",
        allow_loopback_http: false,
    };
    const EXPECT: Expect<'static> = Expect {
        channel: "stable",
        target: "win32/x64",
        name: "latest",
    };
    const MAX: u64 = 4_000_000_000;

    fn key(seed: u8) -> SigningKey {
        SigningKey::from_bytes(&[seed; 32])
    }

    fn keys_for(k: &SigningKey) -> Vec<(&'static str, String)> {
        vec![("tk1", B64.encode(k.verifying_key().to_bytes()))]
    }

    fn latest(version: &str, url: &str) -> Vec<u8> {
        format!(
            r#"{{"version":"{version}","release":"v1.2.0","pub_date":"2026-11-05T12:00:00Z","files":{{"setup":{{"name":"tetatet-1.2.0-win-x64-setup.exe","url":"{url}","sha256":"{}","size":352000000}},"stub":{{"name":"tetatet-setup.exe","url":"https://pkgs.tetatet.app.br/desktop/stable/win32/x64/v1.2.0/tetatet-setup.exe","sha256":"{}","size":1200000}}}}}}"#,
            "ab".repeat(32),
            "cd".repeat(32)
        )
        .into_bytes()
    }

    const SETUP_URL: &str =
        "https://pkgs.tetatet.app.br/desktop/stable/win32/x64/v1.2.0/tetatet-1.2.0-win-x64-setup.exe";

    fn payload(ch: &str, target: &str, name: &str, build: &str, file: &[u8]) -> String {
        let sha = hex(&Sha256::digest(file));
        format!("tetatet-feed v1\nch={ch}\ntarget={target}\nname={name}\nbuild={build}\nts=1762344000\nsha256={sha}")
    }

    fn sig_json(key_id: &str, k: &SigningKey, payload: &str) -> Vec<u8> {
        let sig = B64.encode(k.sign(payload.as_bytes()).to_bytes());
        serde_json::json!({"v": 1, "key_id": key_id, "payload": payload, "sig": sig})
            .to_string()
            .into_bytes()
    }

    fn run(
        latest: &[u8],
        sig: &[u8],
        keys: &[(&'static str, String)],
    ) -> Result<Verified, FeedError> {
        let keys: Vec<(&str, &str)> = keys.iter().map(|(a, b)| (*a, b.as_str())).collect();
        verify_latest(latest, sig, &keys, &EXPECT, MAX, PROD)
    }

    fn good() -> (Vec<u8>, Vec<u8>, Vec<(&'static str, String)>) {
        let k = key(7);
        let l = latest("2026.1105.120000", SETUP_URL);
        let p = payload("stable", "win32/x64", "latest", "2026.1105.120000", &l);
        (l, sig_json("tk1", &k, &p), keys_for(&k))
    }

    #[test]
    fn accepts_a_good_feed() {
        let (l, s, k) = good();
        let v = run(&l, &s, &k).unwrap();
        assert_eq!(v.key_id, "tk1");
        assert_eq!(v.build, "2026.1105.120000");
        assert_eq!(v.release.as_deref(), Some("v1.2.0"));
        assert_eq!(v.ts, 1762344000);
        assert_eq!(v.setup.size, 352000000);
        assert_eq!(v.setup.sha256, [0xab; 32]);
        assert_eq!(v.setup.url.to_string(), SETUP_URL);
        assert_eq!(v.setup.url.port, 443);
    }

    #[test]
    fn accepts_the_second_key() {
        let k1 = key(1);
        let k2 = key(2);
        let l = latest("2026.1105.120000", SETUP_URL);
        let p = payload("stable", "win32/x64", "latest", "2026.1105.120000", &l);
        let keys = vec![
            ("tk1", B64.encode(k1.verifying_key().to_bytes())),
            ("tk2", B64.encode(k2.verifying_key().to_bytes())),
        ];
        assert_eq!(
            run(&l, &sig_json("tk2", &k2, &p), &keys).unwrap().key_id,
            "tk2"
        );
        // A tk2 signature labelled tk1 fails.
        assert_eq!(
            run(&l, &sig_json("tk1", &k2, &p), &keys),
            Err(FeedError::BadSignature)
        );
    }

    #[test]
    fn rejects_unknown_key_and_wrong_key() {
        let (l, _, k) = good();
        let other = key(9);
        let p = payload("stable", "win32/x64", "latest", "2026.1105.120000", &l);
        assert_eq!(
            run(&l, &sig_json("tk3", &other, &p), &k),
            Err(FeedError::UnknownKey("tk3".into()))
        );
        assert_eq!(
            run(&l, &sig_json("tk1", &other, &p), &k),
            Err(FeedError::BadSignature)
        );
    }

    #[test]
    fn rejects_a_changed_payload() {
        let (l, s, k) = good();
        let mut v: serde_json::Value = serde_json::from_slice(&s).unwrap();
        let p = v["payload"]
            .as_str()
            .unwrap()
            .replace("ts=1762344000", "ts=1762344001");
        v["payload"] = p.into();
        assert_eq!(
            run(&l, v.to_string().as_bytes(), &k),
            Err(FeedError::BadSignature)
        );
    }

    #[test]
    fn rejects_a_flipped_signature_bit() {
        let (l, s, k) = good();
        let mut v: serde_json::Value = serde_json::from_slice(&s).unwrap();
        let mut raw = B64.decode(v["sig"].as_str().unwrap()).unwrap();
        raw[10] ^= 1;
        v["sig"] = B64.encode(raw).into();
        assert_eq!(
            run(&l, v.to_string().as_bytes(), &k),
            Err(FeedError::BadSignature)
        );
    }

    #[test]
    fn rejects_a_changed_latest() {
        let (mut l, s, k) = good();
        let i = l.iter().position(|&b| b == b'3').unwrap();
        l[i] = b'4';
        assert_eq!(run(&l, &s, &k), Err(FeedError::HashMismatch));
    }

    #[test]
    fn rejects_wrong_channel_target_name() {
        let k = key(7);
        let keys = keys_for(&k);
        let l = latest("2026.1105.120000", SETUP_URL);
        let cases = [
            ("test", "win32/x64", "latest"),
            ("stable", "linux/x64", "latest"),
            ("stable", "win32/x64", "releases.win.json"),
        ];
        for (ch, target, name) in cases {
            let s = sig_json(
                "tk1",
                &k,
                &payload(ch, target, name, "2026.1105.120000", &l),
            );
            let err = run(&l, &s, &keys).unwrap_err();
            assert!(
                matches!(
                    err,
                    FeedError::Channel { .. } | FeedError::Target { .. } | FeedError::Name { .. }
                ),
                "{ch} {target} {name}: {err}"
            );
        }
    }

    #[test]
    fn test_channel_build_accepts_test_payload_only() {
        let k = key(7);
        let keys: Vec<(&str, String)> = keys_for(&k);
        let keys: Vec<(&str, &str)> = keys.iter().map(|(a, b)| (*a, b.as_str())).collect();
        let url = SETUP_URL.replace("/stable/", "/test/");
        let l = latest("2026.1105.120000", &url);
        let expect = Expect {
            channel: "test",
            target: "win32/x64",
            name: "latest",
        };
        let ok = sig_json(
            "tk1",
            &k,
            &payload("test", "win32/x64", "latest", "2026.1105.120000", &l),
        );
        assert!(verify_latest(&l, &ok, &keys, &expect, MAX, PROD).is_ok());
        let stable = sig_json(
            "tk1",
            &k,
            &payload("stable", "win32/x64", "latest", "2026.1105.120000", &l),
        );
        assert!(matches!(
            verify_latest(&l, &stable, &keys, &expect, MAX, PROD),
            Err(FeedError::Channel { .. })
        ));
    }

    #[test]
    fn rejects_build_mismatch() {
        let k = key(7);
        let l = latest("2026.1105.120000", SETUP_URL);
        let s = sig_json(
            "tk1",
            &k,
            &payload("stable", "win32/x64", "latest", "2026.1104.000000", &l),
        );
        assert!(matches!(
            run(&l, &s, &keys_for(&k)),
            Err(FeedError::Build { .. })
        ));
    }

    #[test]
    fn rejects_off_host_and_plain_http_setup_urls() {
        let k = key(7);
        let bad = [
            "http://pkgs.tetatet.app.br/desktop/stable/win32/x64/x.exe",
            "https://pkgs.tetatet.app.br.evil.example/x.exe",
            "https://evil.example/pkgs.tetatet.app.br/x.exe",
            "https://user@pkgs.tetatet.app.br/x.exe",
            "https://pkgs.tetatet.app.br:8443/x.exe",
            "https://PKGS.tetatet.app.br/x.exe",
            "https://pkgs.tetatet.app.br/x.exe?y=1",
            "https://pkgs.tetatet.app.br/a/../x.exe",
            "https://pkgs.tetatet.app.br/a\\x.exe",
            "https://pkgs.tetatet.app.br/a/%2e%2e/x.exe",
            "https://pkgs.tetatet.app.br/a%2Fx.exe",
            "https://pkgs.tetatet.app.br",
            "https://pkgs.tetatet.app.br/",
            "http://127.0.0.1:8000/x.exe",
            "ftp://pkgs.tetatet.app.br/x.exe",
        ];
        for url in bad {
            let l = latest("2026.1105.120000", &url.replace('\\', "\\\\"));
            let s = sig_json(
                "tk1",
                &k,
                &payload("stable", "win32/x64", "latest", "2026.1105.120000", &l),
            );
            assert!(
                matches!(run(&l, &s, &keys_for(&k)), Err(FeedError::Url(_))),
                "{url}"
            );
        }
    }

    #[test]
    fn parse_url_rejects_percent_encoding() {
        assert!(parse_url("https://pkgs.tetatet.app.br/v1.2.0/a+b_c~d.exe", PROD).is_ok());
        for bad in [
            "https://pkgs.tetatet.app.br/%2e%2e/x.exe",
            "https://pkgs.tetatet.app.br/a%2fx.exe",
            "https://pkgs.tetatet.app.br/a%5cx.exe",
            "https://pkgs.tetatet.app.br/a%20b.exe",
        ] {
            assert_eq!(parse_url(bad, PROD), Err(UrlError::Path), "{bad}");
        }
    }

    #[test]
    fn loopback_policy_allows_local_http_only() {
        let local = UrlPolicy {
            host: "pkgs.tetatet.app.br",
            allow_loopback_http: true,
        };
        let u = parse_url(
            "http://127.0.0.1:8123/desktop/stable/win32/x64/latest",
            local,
        )
        .unwrap();
        assert_eq!(
            (u.secure, u.host.as_str(), u.port),
            (false, "127.0.0.1", 8123)
        );
        assert!(parse_url("https://pkgs.tetatet.app.br/x.exe", local).is_ok());
        for bad in [
            "http://127.0.0.1/x",
            "http://127.0.0.1:0/x",
            "http://127.0.0.1:99999/x",
            "http://localhost:8000/x",
            "http://127.0.0.2:8000/x",
            "http://pkgs.tetatet.app.br/x",
        ] {
            assert!(parse_url(bad, local).is_err(), "{bad}");
        }
    }

    #[test]
    fn rejects_missing_or_bad_setup_fields() {
        let k = key(7);
        let sign = |l: &[u8], build: &str| {
            sig_json(
                "tk1",
                &k,
                &payload("stable", "win32/x64", "latest", build, l),
            )
        };
        let no_setup =
            br#"{"version":"1","files":{"zip":{"name":"a","url":"b","sha256":"c","size":1}}}"#;
        assert_eq!(
            run(no_setup, &sign(no_setup, "1"), &keys_for(&k)),
            Err(FeedError::NoSetup)
        );

        let bad_hash = format!(
            r#"{{"version":"1","files":{{"setup":{{"name":"a","url":"{SETUP_URL}","sha256":"{}","size":5}}}}}}"#,
            "zz".repeat(32)
        );
        assert_eq!(
            run(
                bad_hash.as_bytes(),
                &sign(bad_hash.as_bytes(), "1"),
                &keys_for(&k)
            ),
            Err(FeedError::SetupHash)
        );

        for size in ["0", "4000000001"] {
            let l = format!(
                r#"{{"version":"1","files":{{"setup":{{"name":"a","url":"{SETUP_URL}","sha256":"{}","size":{size}}}}}}}"#,
                "ab".repeat(32)
            );
            assert!(matches!(
                run(l.as_bytes(), &sign(l.as_bytes(), "1"), &keys_for(&k)),
                Err(FeedError::SetupSize(_))
            ));
        }

        let not_json = b"<html>not found</html>";
        assert!(matches!(
            run(not_json, &sign(not_json, "1"), &keys_for(&k)),
            Err(FeedError::LatestJson(_))
        ));
    }

    #[test]
    fn rejects_bad_sig_files() {
        let (l, s, k) = good();
        assert!(matches!(
            run(&l, b"not json", &k),
            Err(FeedError::SigJson(_))
        ));
        let mut v: serde_json::Value = serde_json::from_slice(&s).unwrap();
        v["v"] = 2.into();
        assert_eq!(
            run(&l, v.to_string().as_bytes(), &k),
            Err(FeedError::SigVersion(2))
        );
        v["v"] = 1.into();
        v["sig"] = "AAAA".into();
        assert_eq!(
            run(&l, v.to_string().as_bytes(), &k),
            Err(FeedError::SigEncoding)
        );
    }

    #[test]
    fn payload_parsing_is_strict() {
        let sha = "ab".repeat(32);
        let ok = format!("tetatet-feed v1\nch=stable\ntarget=win32/x64\nname=latest\nbuild=1\nts=5\nsha256={sha}");
        let p = parse_payload(&ok).unwrap();
        assert_eq!(
            (
                p.ch.as_str(),
                p.target.as_str(),
                p.name.as_str(),
                p.build.as_str(),
                p.ts
            ),
            ("stable", "win32/x64", "latest", "1", 5)
        );
        let bad = [
            ok.replace("tetatet-feed v1", "tetatet-feed v2"),
            ok.replace("ch=stable\ntarget=win32/x64", "target=win32/x64\nch=stable"),
            format!("{ok}\n"),
            format!("{ok}\nextra=1"),
            ok.replace("ts=5", "ts=-5"),
            ok.replace("ts=5", "ts=5.0"),
            ok.replace("ts=5", "ts="),
            ok.replace(&sha, &sha.to_uppercase()),
            ok.replace(&sha, &sha[..62]),
            ok.replace("\n", "\r\n"),
            ok.replace("build=1", "build"),
        ];
        for b in bad {
            assert!(parse_payload(&b).is_err(), "{b:?}");
        }
    }

    #[test]
    fn baked_keys_decode() {
        for (id, k) in crate::config::FEED_KEYS {
            let raw = B64.decode(k).unwrap();
            assert_eq!(raw.len(), 32, "{id}");
            assert!(
                VerifyingKey::from_bytes(&raw.try_into().unwrap()).is_ok(),
                "{id}"
            );
        }
        let ids: Vec<&str> = crate::config::FEED_KEYS.iter().map(|(id, _)| *id).collect();
        assert_eq!(ids, ["tk1", "tk2"]);
    }

    #[test]
    fn hex_round_trip() {
        let bytes: Vec<u8> = (0u8..32).collect();
        assert_eq!(parse_hex32(&hex(&bytes)).unwrap().to_vec(), bytes);
        assert_eq!(parse_hex32(&"AB".repeat(32)), Some([0xab; 32]));
        assert_eq!(parse_hex32("ab"), None);
    }
}
