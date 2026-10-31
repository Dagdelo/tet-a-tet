# tetatet stub installer

The small Windows installer from `tetatet/docs/updater.md` (section 4.3). It fetches `latest` and `latest.sig` from its channel's feed on `pkgs.tetatet.app.br`, runs the signature checks of section 4.2 (no rollback store), downloads Setup.exe to `%TEMP%` while hashing it, checks the size and sha256 again through a handle that keeps writers out, runs it, waits, and deletes it. Errors offer Retry or the download page. HTTP goes through WinHTTP, so the stub uses the system proxy and certificate store and ships no TLS library.

The stub is run from the Downloads folder, so it loads DLLs from System32 only: the linker sets DependentLoadFlags to 0x800 (`LOAD_LIBRARY_SEARCH_SYSTEM32`, see `build.rs`) and `main` calls `SetDefaultDllDirectories` with the same flag for later loads. CI fails if the flag is missing, and runs `--version` with a fake `winhttp.dll` and `comctl32.dll` next to the stub.

The channel is fixed at build time from `TETATET_UPDATE_CHANNEL` (`stable` when unset, or `test`). The feed base, host and the public keys `tk1` and `tk2` are in `src/config.rs`.

## Build and test

```sh
cd tetatet/installer
cargo test --locked                                    # feed checks; runs on Linux
TETATET_UPDATE_CHANNEL=test cargo test --locked
cargo build --locked --release --target x86_64-pc-windows-msvc   # on Windows, with rc.exe on PATH
```

CI (`.github/workflows/installer.yaml`) builds both channels on Windows for pull requests and uploads `tetatet-setup.exe` and `tetatet-test-setup.exe`. `desktop.yaml` calls it with the release's channel and attaches that stub to the GitHub Release.

`--dry-run` does everything except start Setup.exe and prints the result instead of showing dialogs. `--version` prints the version, channel and feed base and exits without touching the network.

## Local feed tests

Debug builds with `--features local-feed` read the feed base from `TETATET_STUB_FEED_BASE`, which may be `http://127.0.0.1:<port>/...`. build.rs refuses that feature in release builds. Setup URLs inside the signed `latest` must then also be on `http://127.0.0.1:<port>/` or on the real host.

From WSL, a cross build needs a Rust toolchain with the `x86_64-pc-windows-gnullvm` target and [llvm-mingw](https://github.com/mstorsjo/llvm-mingw) on `PATH`:

```sh
export RC=x86_64-w64-mingw32-windres CARGO_TARGET_X86_64_PC_WINDOWS_GNULLVM_LINKER=x86_64-w64-mingw32-clang
cargo build --features local-feed --target x86_64-pc-windows-gnullvm
```
