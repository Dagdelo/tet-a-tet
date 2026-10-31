// SPDX-License-Identifier: AGPL-3.0-or-later
//! Picks the update channel from TETATET_UPDATE_CHANNEL at build time and, for Windows targets,
//! compiles res/app.rc (manifest, icon, version info) into the binary.

use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

fn main() {
    println!("cargo:rerun-if-env-changed=TETATET_UPDATE_CHANNEL");
    println!("cargo:rerun-if-env-changed=RC");
    println!("cargo:rerun-if-changed=res/app.rc");
    println!("cargo:rerun-if-changed=res/app.manifest");
    println!("cargo:rustc-check-cfg=cfg(tetatet_channel_test)");

    let channel = env::var("TETATET_UPDATE_CHANNEL").unwrap_or_default();
    match channel.as_str() {
        "" | "stable" => {}
        "test" => println!("cargo:rustc-cfg=tetatet_channel_test"),
        other => panic!("TETATET_UPDATE_CHANNEL must be stable or test, got {other:?}"),
    }

    let profile = env::var("PROFILE").unwrap_or_default();
    if env::var_os("CARGO_FEATURE_LOCAL_FEED").is_some() && profile != "debug" {
        panic!("the local-feed feature is for debug builds only");
    }

    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        compile_resources();
        system32_only_imports();
    }
}

/// Users run the stub from their Downloads folder, so a DLL dropped there must not load in
/// place of a system one (winhttp.dll and comctl32.dll are not KnownDLLs). DependentLoadFlags
/// 0x800 (LOAD_LIBRARY_SEARCH_SYSTEM32) makes the loader resolve static imports from System32
/// only. CI checks the flag in the built binary.
fn system32_only_imports() {
    if env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc") {
        println!("cargo:rustc-link-arg-bins=/DEPENDENTLOADFLAG:0x800");
    } else {
        println!("cargo:rustc-link-arg-bins=-Wl,--dependent-load-flag=0x800");
    }
}

fn rc_path(p: &Path) -> String {
    p.display().to_string().replace('\\', "/")
}

fn compile_resources() {
    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap());
    let out_dir = PathBuf::from(env::var("OUT_DIR").unwrap());
    let res = manifest_dir.join("res");
    let icon = manifest_dir.join("../../fluxer_desktop/build_resources/icons-stable/icon.ico");
    println!("cargo:rerun-if-changed={}", icon.display());

    let version = env::var("CARGO_PKG_VERSION").unwrap();
    let mut nums: Vec<String> = version.split('.').map(str::to_owned).collect();
    nums.resize(4, "0".into());
    let template = fs::read_to_string(res.join("app.rc")).unwrap();
    let rc_text = template
        .replace("@VERSION_NUM@", &nums.join(","))
        .replace("@VERSION_STR@", &version)
        .replace("@MANIFEST@", &rc_path(&res.join("app.manifest")))
        .replace("@ICON@", &rc_path(&icon));
    let rc_file = out_dir.join("app.rc");
    fs::write(&rc_file, rc_text).unwrap();

    let msvc = env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc");
    // RC can name any rc.exe-compatible compiler (rc.exe, llvm-rc) or a windres.
    let rc = env::var("RC").unwrap_or_else(|_| {
        if msvc {
            "rc.exe".into()
        } else {
            "x86_64-w64-mingw32-windres".into()
        }
    });
    let (out, status) = if rc.contains("windres") {
        let out = out_dir.join("app_res.o");
        let status = Command::new(&rc)
            .arg("--input-format=rc")
            .arg("--output-format=coff")
            .arg("-i")
            .arg(&rc_file)
            .arg("-o")
            .arg(&out)
            .status();
        (out, status)
    } else {
        let out = out_dir.join("app.res");
        let status = Command::new(&rc)
            .arg("/nologo")
            .arg("/fo")
            .arg(&out)
            .arg(&rc_file)
            .status();
        (out, status)
    };
    match status {
        Ok(s) if s.success() => {}
        Ok(s) => panic!("{rc} failed with {s}"),
        Err(e) => panic!("cannot run {rc} (set RC to a resource compiler): {e}"),
    }
    println!("cargo:rustc-link-arg-bins={}", out.display());
    if msvc {
        // The manifest comes from the resource; stop link.exe from adding its own.
        println!("cargo:rustc-link-arg-bins=/MANIFEST:NO");
    }
}
