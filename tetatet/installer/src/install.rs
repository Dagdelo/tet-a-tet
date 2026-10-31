// SPDX-License-Identifier: AGPL-3.0-or-later
//! The install flow: verify `latest`, download Setup.exe to %TEMP% while hashing, check size
//! and sha256 again on disk with the file locked against writes, run it, wait, delete it.

use crate::config;
use crate::feed::{self, Expect, UrlPolicy, Verified};
use crate::net::{Cancel, NetError, Session};
use crate::ui::{self, ErrorChoice, Progress, PHASE_DOWNLOAD, PHASE_VERIFY};
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::os::windows::fs::OpenOptionsExt;
use std::path::PathBuf;
use std::process::Command;
use std::sync::atomic::Ordering;
use windows_sys::Win32::Foundation::ERROR_CANCELLED;
use windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ;
use windows_sys::Win32::System::Console::{
    AttachConsole, GetStdHandle, ATTACH_PARENT_PROCESS, STD_OUTPUT_HANDLE,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    Network,
    Missing,
    Verify,
    Disk,
    Launch,
    Cancelled,
}

#[derive(Debug)]
struct Failure {
    kind: Kind,
    detail: String,
}

fn fail(kind: Kind, detail: impl Into<String>) -> Failure {
    Failure {
        kind,
        detail: detail.into(),
    }
}

struct Prepared {
    path: PathBuf,
    /// Read handle that denies writers while Setup.exe runs.
    lock: File,
    verified: Verified,
}

fn policy() -> UrlPolicy<'static> {
    UrlPolicy {
        host: config::FEED_HOST,
        allow_loopback_http: cfg!(feature = "local-feed"),
    }
}

fn feed_base() -> String {
    #[cfg(feature = "local-feed")]
    if let Ok(base) = std::env::var("TETATET_STUB_FEED_BASE") {
        return base;
    }
    config::FEED_BASE.to_owned()
}

fn user_agent() -> String {
    format!(
        "tetatet-setup/{} ({}; win32; x64)",
        env!("CARGO_PKG_VERSION"),
        config::CHANNEL
    )
}

fn net_fail(what: &str, url: &feed::Url, e: NetError) -> Failure {
    let kind = match e {
        NetError::Status(404) | NetError::Status(403) => Kind::Missing,
        NetError::Cancelled => Kind::Cancelled,
        NetError::Sink(_) => Kind::Disk,
        NetError::TooLarge => Kind::Verify,
        _ => Kind::Network,
    };
    fail(kind, format!("{what}: {e} ({url})"))
}

fn sha256_file(file: &mut File, cancel: &Cancel) -> std::io::Result<[u8; 32]> {
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        if cancel.is_set() {
            return Err(std::io::ErrorKind::Interrupted.into());
        }
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hasher.finalize().into())
}

fn prepare(progress: &Progress, report: bool) -> Result<Prepared, Failure> {
    let base = feed_base();
    if !base.ends_with('/') {
        return Err(fail(
            Kind::Network,
            format!("feed base {base} must end with /"),
        ));
    }
    let policy = policy();
    let latest_url = feed::parse_url(&format!("{base}{}", config::LATEST_NAME), policy)
        .map_err(|e| fail(Kind::Network, format!("feed base {base}: {e}")))?;
    let sig_url = feed::parse_url(&format!("{base}{}.sig", config::LATEST_NAME), policy)
        .map_err(|e| fail(Kind::Network, format!("feed base {base}: {e}")))?;

    let session = Session::new(&user_agent()).map_err(|e| fail(Kind::Network, e.to_string()))?;
    let latest = session
        .get(&latest_url, config::MAX_FEED_BYTES, &progress.cancel)
        .map_err(|e| net_fail("latest", &latest_url, e))?;
    let sig = session
        .get(&sig_url, config::MAX_FEED_BYTES, &progress.cancel)
        .map_err(|e| net_fail("latest.sig", &sig_url, e))?;
    let expect = Expect {
        channel: config::CHANNEL,
        target: config::TARGET,
        name: config::LATEST_NAME,
    };
    let verified = feed::verify_latest(
        &latest,
        &sig,
        config::FEED_KEYS,
        &expect,
        config::MAX_SETUP_BYTES,
        policy,
    )
    .map_err(|e| fail(Kind::Verify, e.to_string()))?;
    if report {
        println!(
            "feed ok: channel={} build={} release={} key={} ts={}",
            config::CHANNEL,
            verified.build,
            verified.release.as_deref().unwrap_or("-"),
            verified.key_id,
            verified.ts
        );
        println!(
            "setup: {} size={} sha256={}",
            verified.setup.url,
            verified.setup.size,
            feed::hex(&verified.setup.sha256)
        );
    }

    let size = verified.setup.size;
    let want = verified.setup.sha256;
    progress.total.store(size, Ordering::Relaxed);
    progress.phase.store(PHASE_DOWNLOAD, Ordering::Relaxed);

    let path = std::env::temp_dir().join(format!(
        "tetatet-setup-{}-{}.exe",
        feed::hex(&want[..8]),
        std::process::id()
    ));
    let mut out = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .share_mode(0)
        .open(&path)
        .map_err(|e| fail(Kind::Disk, format!("{}: {e}", path.display())))?;
    let mut hasher = Sha256::new();
    let got = session.fetch(&verified.setup.url, size, &progress.cancel, |chunk| {
        hasher.update(chunk);
        out.write_all(chunk)?;
        progress
            .done
            .fetch_add(chunk.len() as u64, Ordering::Relaxed);
        Ok(())
    });
    let flushed = out.flush();
    drop(out);
    let discard = |f: Failure| {
        let _ = fs::remove_file(&path);
        Err(f)
    };
    let got = match got {
        Ok(n) => n,
        Err(e) => return discard(net_fail("Setup.exe", &verified.setup.url, e)),
    };
    if let Err(e) = flushed {
        return discard(fail(Kind::Disk, format!("{}: {e}", path.display())));
    }
    if got != size {
        return discard(fail(
            Kind::Verify,
            format!("Setup.exe is {got} bytes, latest says {size}"),
        ));
    }
    let digest: [u8; 32] = hasher.finalize().into();
    if digest != want {
        return discard(fail(
            Kind::Verify,
            format!(
                "Setup.exe sha256 {} differs from latest {}",
                feed::hex(&digest),
                feed::hex(&want)
            ),
        ));
    }

    // Hash what is on disk once more through a handle that keeps writers out until Setup.exe
    // has run, so nothing can swap the file between the check and the launch.
    progress.phase.store(PHASE_VERIFY, Ordering::Relaxed);
    let mut lock = match OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .open(&path)
    {
        Ok(f) => f,
        Err(e) => return discard(fail(Kind::Disk, format!("{}: {e}", path.display()))),
    };
    let on_disk = match sha256_file(&mut lock, &progress.cancel) {
        Ok(d) => d,
        Err(_) if progress.cancel.is_set() => {
            drop(lock);
            return discard(fail(Kind::Cancelled, "cancelled"));
        }
        Err(e) => {
            drop(lock);
            return discard(fail(Kind::Disk, format!("{}: {e}", path.display())));
        }
    };
    if on_disk != want || lock.metadata().map(|m| m.len()).ok() != Some(size) {
        drop(lock);
        return discard(fail(
            Kind::Verify,
            "Setup.exe changed on disk after the download",
        ));
    }
    Ok(Prepared {
        path,
        lock,
        verified,
    })
}

fn run_setup(prep: Prepared) -> Result<i32, Failure> {
    let status = Command::new(&prep.path).status();
    drop(prep.lock);
    let _ = fs::remove_file(&prep.path);
    match status {
        Ok(s) => Ok(s.code().unwrap_or(1)),
        Err(e) => Err(fail(Kind::Launch, format!("{}: {e}", prep.path.display()))),
    }
}

fn message(text: &ui::Text, kind: Kind) -> &'static str {
    match kind {
        Kind::Network | Kind::Cancelled => text.err_network,
        Kind::Missing => text.err_missing,
        Kind::Verify => text.err_verify,
        Kind::Disk => text.err_disk,
        Kind::Launch => text.err_launch,
    }
}

fn gui() -> i32 {
    let text = ui::text();
    loop {
        let progress = Progress::new();
        let result = std::thread::scope(|s| {
            let worker = s.spawn(|| {
                let r = prepare(&progress, false);
                progress.finished.store(true, Ordering::Release);
                r
            });
            if ui::run_progress(&progress) {
                progress.cancel.cancel();
            }
            worker
                .join()
                .unwrap_or_else(|_| Err(fail(Kind::Network, "worker failed")))
        });
        if progress.cancel.is_set() {
            if let Ok(prep) = result {
                drop(prep.lock);
                let _ = fs::remove_file(&prep.path);
            }
            return ERROR_CANCELLED as i32;
        }
        let failure = match result.and_then(run_setup) {
            Ok(code) => return code,
            Err(f) => f,
        };
        match ui::show_error(message(text, failure.kind), &failure.detail) {
            ErrorChoice::Retry => continue,
            ErrorChoice::OpenPage => {
                ui::open_url(config::DOWNLOAD_PAGE);
                return 1;
            }
            ErrorChoice::Close => return 1,
        }
    }
}

fn print_version() {
    println!(
        "tetatet-installer {} channel={} feed={}",
        env!("CARGO_PKG_VERSION"),
        config::CHANNEL,
        feed_base()
    );
}

/// `--dry-run`: everything except running Setup.exe, reported on stdout, no windows.
fn dry_run() -> i32 {
    print_version();
    let progress = Progress::new();
    match prepare(&progress, true) {
        Ok(prep) => {
            println!(
                "download ok: {} bytes, sha256 matches, verified on disk at {}",
                prep.verified.setup.size,
                prep.path.display()
            );
            drop(prep.lock);
            let _ = fs::remove_file(&prep.path);
            println!("dry run: Setup.exe not started, file deleted");
            0
        }
        Err(f) => {
            println!("error ({:?}): {}", f.kind, f.detail);
            2
        }
    }
}

pub fn main() -> i32 {
    let has = |flag: &str| std::env::args().skip(1).any(|a| a == flag);
    let (dry, version) = (has("--dry-run"), has("--version"));
    if dry || version {
        // A GUI-subsystem program has no console; borrow the parent's unless stdout is already
        // redirected (a pipe or a file).
        unsafe {
            let h = GetStdHandle(STD_OUTPUT_HANDLE);
            if h.is_null() || h as isize == -1 {
                AttachConsole(ATTACH_PARENT_PROCESS);
            }
        }
    }
    if version {
        // No network. CI runs it to check that a planted DLL is not loaded.
        print_version();
        return 0;
    }
    if dry {
        return dry_run();
    }
    gui()
}
