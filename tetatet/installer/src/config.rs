// SPDX-License-Identifier: AGPL-3.0-or-later
//! Build-time constants. build.rs sets `tetatet_channel_test` when TETATET_UPDATE_CHANNEL=test.

/// The only host the stub talks to.
pub const FEED_HOST: &str = "pkgs.tetatet.app.br";

/// Platform and arch, as the signed payload names them.
pub const TARGET: &str = "win32/x64";

/// The feed file the stub reads.
pub const LATEST_NAME: &str = "latest";

#[cfg(not(tetatet_channel_test))]
pub const CHANNEL: &str = "stable";
#[cfg(not(tetatet_channel_test))]
pub const FEED_BASE: &str = "https://pkgs.tetatet.app.br/desktop/stable/win32/x64/";

#[cfg(tetatet_channel_test)]
pub const CHANNEL: &str = "test";
#[cfg(tetatet_channel_test)]
pub const FEED_BASE: &str = "https://pkgs.tetatet.app.br/desktop/test/win32/x64/";

/// Opened when anything fails and the user asks for the manual download.
pub const DOWNLOAD_PAGE: &str = "https://tetatet.app.br/download";

/// Ed25519 public keys (raw 32 bytes, base64). tk1 signs today; tk2 is the next key.
pub const FEED_KEYS: &[(&str, &str)] = &[
    ("tk1", "+MqyKHCEk3uNDY9N91mrLPMwl0kKFPS7mdbg2cI8Pjc="),
    ("tk2", "hCIpfAXk/EKI0VKDr7tufzKbDhSI8DqKKEUZjtQNm7E="),
];

/// Upper bound for `latest` and `latest.sig`.
pub const MAX_FEED_BYTES: usize = 1 << 20;

/// Upper bound for Setup.exe, far above the ~350 MB it is today.
pub const MAX_SETUP_BYTES: u64 = 4_000_000_000;
