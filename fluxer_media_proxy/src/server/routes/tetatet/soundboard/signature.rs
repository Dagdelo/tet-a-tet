// SPDX-License-Identifier: AGPL-3.0-or-later

use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use hmac::{Hmac, KeyInit, Mac};
use sha2::Sha256;

type HmacSha256 = Hmac<Sha256>;

pub(super) struct Request {
    pub sound_id: String,
    pub hash: String,
    pub user_id: String,
    pub expires_at: u64,
    signature: String,
    expires_text: String,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Rejection {
    Forged,
    Expired,
}

pub(super) fn derive_key(secret: &[u8]) -> [u8; 32] {
    let mut mac = <HmacSha256 as KeyInit>::new_from_slice(secret).expect("HMAC accepts any key");
    mac.update(b"tetatet-soundboard-url-v1");
    mac.finalize().into_bytes().into()
}

fn message(sound_id: &str, hash: &str, user_id: &str, expires_at: u64) -> String {
    format!("v1|{sound_id}|{hash}|{user_id}|{expires_at}")
}

pub(super) fn sign(
    key: &[u8; 32],
    sound_id: &str,
    hash: &str,
    user_id: &str,
    expires_at: u64,
) -> String {
    let mut mac = <HmacSha256 as KeyInit>::new_from_slice(key).expect("HMAC accepts any key");
    mac.update(message(sound_id, hash, user_id, expires_at).as_bytes());
    URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes())
}

pub(super) fn digits(value: &str, max: usize) -> bool {
    !value.is_empty() && value.len() <= max && value.bytes().all(|b| b.is_ascii_digit())
}
pub(super) fn hex64(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

pub(super) fn parse_request(
    sound_id: &str,
    file: &str,
    raw_query: Option<&str>,
) -> Option<Request> {
    let hash = file.strip_suffix(".wav")?;
    if !digits(sound_id, 20) || !hex64(hash) {
        return None;
    }
    let (mut user, mut expires, mut signature) = (None, None, None);
    for part in raw_query?.split('&') {
        let (name, value) = part.split_once('=')?;
        let slot = match name {
            "u" => &mut user,
            "ex" => &mut expires,
            "hm" => &mut signature,
            _ => return None,
        };
        if slot.replace(value).is_some() {
            return None;
        }
    }
    let (user_id, ex, signature) = (user?, expires?, signature?);
    if !digits(user_id, 20)
        || !digits(ex, 12)
        || signature.len() != 43
        || !signature
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return None;
    }
    Some(Request {
        sound_id: sound_id.into(),
        hash: hash.into(),
        user_id: user_id.into(),
        expires_at: ex.parse().ok()?,
        signature: signature.into(),
        expires_text: ex.into(),
    })
}

pub(super) fn verify(key: &[u8; 32], request: &Request, now_secs: u64) -> Result<(), Rejection> {
    if request.expires_at < now_secs || request.expires_at > now_secs.saturating_add(600) {
        return Err(Rejection::Expired);
    }
    let signature = URL_SAFE_NO_PAD
        .decode(&request.signature)
        .map_err(|_| Rejection::Forged)?;
    let mut mac = <HmacSha256 as KeyInit>::new_from_slice(key).expect("HMAC accepts any key");
    mac.update(
        format!(
            "v1|{}|{}|{}|{}",
            request.sound_id, request.hash, request.user_id, request.expires_text
        )
        .as_bytes(),
    );
    mac.verify_slice(&signature).map_err(|_| Rejection::Forged)
}

#[cfg(test)]
mod tests {
    use super::*;
    const HASH: &str = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
    #[test]
    fn vector_and_verification() {
        let key = derive_key(b"test-media-proxy-secret");
        assert_eq!(
            key.iter().map(|b| format!("{b:02x}")).collect::<String>(),
            "f94f48edb1743c851297979b29fa3ed6d82145580654c1fd1fe3eafe930591d7"
        );
        let sig = sign(
            &key,
            "1300000000000000001",
            HASH,
            "1300000000000000002",
            1767225600,
        );
        assert_eq!(sig, "jk09gBDiQTndLDXjpg1n_GIqP7Rk2vnKCxd2SCdPYXk");
        let req = parse_request(
            "1300000000000000001",
            &format!("{HASH}.wav"),
            Some(&format!("hm={sig}&ex=1767225600&u=1300000000000000002")),
        )
        .unwrap();
        assert_eq!(verify(&key, &req, 1767225600), Ok(()));
        assert_eq!(verify(&key, &req, 1767225601), Err(Rejection::Expired));
        assert_eq!(verify(&key, &req, 1767224999), Err(Rejection::Expired));
        assert_eq!(
            verify(&derive_key(b"wrong"), &req, 1767225600),
            Err(Rejection::Forged)
        );
    }
    #[test]
    fn rejects_malformed_parts() {
        let file = format!("{HASH}.wav");
        let sig = "A".repeat(43);
        let valid = format!("u=1&ex=1&hm={sig}");
        for id in ["", "a", "123456789012345678901"] {
            assert!(parse_request(id, &file, Some(&valid)).is_none());
        }
        for f in ["bad.wav", "a.mp3", &format!("{}.wav", "A".repeat(64))] {
            assert!(parse_request("1", f, Some(&valid)).is_none());
        }
        for q in [
            "".into(),
            "u=1&ex=1".into(),
            format!("{valid}&x=1"),
            format!("{valid}&u=2"),
            format!("u=x&ex=1&hm={sig}"),
            format!("u=1&ex=-1&hm={sig}"),
            "u=1&ex=1&hm=bad".into(),
            format!("u=1&ex=1&hm={sig}="),
        ] {
            assert!(parse_request("1", &file, Some(&q)).is_none(), "{q}");
        }
        assert!(parse_request("1", &file, None).is_none());
    }
}
