// SPDX-License-Identifier: AGPL-3.0-or-later
//! tetatet stub installer: reads the signed `latest` for its channel, downloads Setup.exe,
//! checks its size and sha256 and runs it. See tetatet/docs/updater.md, section 4.3.
#![cfg_attr(all(windows, not(test)), windows_subsystem = "windows")]
// Off Windows only the feed checks build, for the tests.
#![cfg_attr(not(windows), allow(dead_code))]

mod config;
mod feed;

#[cfg(windows)]
mod install;
#[cfg(windows)]
mod net;
#[cfg(windows)]
mod ui;

#[cfg(windows)]
fn main() {
    // Static imports already come from System32 only (DependentLoadFlags, see build.rs). This
    // covers DLLs that get loaded later at run time.
    unsafe {
        windows_sys::Win32::System::LibraryLoader::SetDefaultDllDirectories(
            windows_sys::Win32::System::LibraryLoader::LOAD_LIBRARY_SEARCH_SYSTEM32,
        );
    }
    std::process::exit(install::main());
}

#[cfg(not(windows))]
fn main() {
    eprintln!(
        "tetatet-installer runs on Windows only (channel {}, feed {})",
        config::CHANNEL,
        config::FEED_BASE
    );
    std::process::exit(1);
}
