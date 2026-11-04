# Desktop updater design (issue #228)

Status: approved by the owner on 2026-10-31, with the decisions in section 9. Written 2026-10-31 against tet-a-tet main at v1.1.0 (5d9db5c58631). Line citations are on that commit unless they say otherwise. Sizes are decimal MB. Every figure says whether it was measured or estimated.

## 1. Goal and requirements

Give tetatet desktop a small Windows installer and in-app updates that never download or install anything without asking. The owner fixed these requirements:

1. Windows gets a small installer (target 3-5 MB). It downloads the app from https://pkgs.tetatet.app.br, checks the sha256 from the feed before running anything, and installs. A trimmed Velopack Setup.exe is the fallback if a stub is not feasible.
2. The app checks at launch and then every few hours. A new version shows a notification and asks "download?". The download runs in the background and the app stays usable. Then it asks "install and restart?". Declining either prompt keeps the app working and it asks again later. Nothing downloads or installs without consent, at startup included.
3. Linux: the AppImage updates itself with the same two prompts. The .deb shows a "new version" notice that links to https://tetatet.app.br/download.
4. Safety: sha256 for every feed file, checked before use. Only pkgs.tetatet.app.br. No fluxer.com endpoints, canary included. Rebranded User-Agent. The `FLUXER_DESKTOP_PACKAGE_ORIGIN` override goes away. Builds stay unsigned for now (no Authenticode certificate; Azure Trusted Signing does not serve Brazil), so feed signing is in scope.
5. v1.1.0 users reinstall once. That is accepted.
6. Hosting is the R2 bucket `tetatet-releases` behind pkgs.tetatet.app.br. It holds 2.96 GB today and publish refuses above 4 GB, so it needs a retention policy.
7. Upstream merge cost stays low. Every upstream file edit is a row in tetatet/PATCHES.md.
8. The next release is v1.2.0. W4 needs a `test` channel: install test.1, publish test.2, update.

## 2. Decision

**Chosen: approach B. Velopack only, with deltas on, and the module system stays compiled out.** A new tetatet-only file, `fluxer_desktop/src/main/tetatet/ShellUpdater.ts`, owns the check, both prompts, the background download and the apply. It plugs into upstream's existing `DesktopUpdateGate`, so the tray, the app menu and the renderer's update icon all lead to the same prompts. Windows updates through the Velopack `UpdateManager` with BestSpeed deltas. The AppImage reuses upstream's `AppImageUpdate.ts`. The deb and the Windows portable zip keep the manual notice. publish-desktop signs the feed files with Ed25519 and the app and stub verify them. The small Windows installer is a Rust stub that reads the signed `latest`, downloads Setup.exe, checks its sha256 and runs it.

Both judges picked B.

| Approach | Judge | Download size | Safety | Effort | Merge cost | Consent fit | Total |
|---|---|---|---|---|---|---|---|
| A. Module system on, pruned shell, Velopack deltas, Rust stub | 1 | 7 | 6 | 3 | 4 | 6 | 26 |
| | 2 | 9 | 6 | 3 | 4 | 6 | 28 |
| B. Velopack only, deltas, modules off, ShellUpdater, Rust stub | 1 | 4 | 7 | 6 | 8 | 9 | **34** |
| | 2 | 4 | 8 | 7 | 9 | 9 | **37** |
| C. electron-builder nsis-web stub, electron-updater blockmap diffs | 1 | 6 | 5 | 6 | 6 | 8 | 31 |
| | 2 | 7 | 5 | 5 | 6 | 7 | 30 |

Why B:

- It is the cheapest to merge. It adds two or three PATCHES rows and removes one (P34). The other edits go into rows that already exist. The renderer is not touched unless spike W3-7 says it must be.
- All consent lives in one main-process state machine. Nothing in upstream's module updater runs, so there is no startup download path to defend.
- App-only updates come out around 9-10 MB. That was measured on the real v1.0.0 and v1.1.0 Windows trees with zstd 1.5.7 using vpk BestSpeed's arguments. It is a proxy, not a real vpk run.
- The effort is realistic, about 22 days (estimate, section 5). It is new code on top of helpers upstream already has.

What B costs, stated plainly:

- First install stays large, about 352 MB (estimate). The stub hides that download, it does not shrink it. Fonts, grammars, DeepFilter and camera effects all keep shipping, about 190 MB compressed (measured).
- Every AppImage update is a whole file, about 300 MB (estimate).
- Velopack keeps a copy of the full package on the user's disk for deltas, about 350 MB (inference).

Why not A. A has the smallest first install, about 191-198 MB (measured base, extrapolated overhead). But it switches on upstream's whole module subsystem (store, rollback, floors, BLOCKED states) for unsigned builds, in a forced `updateOnDemand` mode no upstream test covers. It puts 7 hunks into Bootstrap.ts, a 859-line file that is upstream's merge hotspot. Its 24 days omit the work of getting upstream's module CI steps to run in our workflow. And fonts and grammars would download on first use with no prompt, which conflicts with requirement 2.

Why not C. C has the best update sizes (14.6 MB Windows, 12.5 MB AppImage, measured) and no delta files on R2. But the stock nsis-web stub in our pinned electron-builder 27.0.0-alpha.8 does not verify the package it downloads. C's own check runs only after the archive is already extracted into the install folder, and it checks a SHA-512 baked at build time, not the sha256 from the feed (requirement 1). Each stub is tied to one version and breaks once retention prunes its package. C also needs `verifyUpdateCodeSignature:false`, an electron-updater 7 alpha with unsafe defaults, a move of every Windows install to a new folder, and it leaves upstream's Velopack and AppImage code for good.

Ideas taken from A and C:

- From A: hash the package Velopack rebuilds from deltas before prompt 2. Velopack does not do it (see corrections below). W3-3 showed the rebuild never matches the full package byte for byte, so the check uses a content digest (section 4.2).
- From A: the AppImage URL and sha256 come from `files.appimage` in the signed `latest`, not from upstream's `${base}/${version}/appimage` path (ShellSelfUpdate.ts:216). Our host does not serve that path.
- From A: the signed payload names the channel, target, file, build and timestamp. `releases.win.json` must use bare file names. A signature then cannot be replayed onto another channel or file, and asset URLs cannot leave the host.
- From A: stall detection (120 s without progress) instead of a fixed deadline. A staged v1 is dropped when v2 appears.
- From A: per-class retention, and pruning v1.0.0 before W4.
- From A and B: dropping the CJK font dirs is an owner decision (section 9).
- From A and C: rebrand the `Fluxer/` User-Agent at ShellSelfUpdate.ts:55 even though only the macOS path uses it. It is one line.
- From C: a 404 feed means "no update", not an error.
- From C: a two-line hook in Updater.ts `registerUpdater` (:217) if spike W3-7 shows a double prompt or the #201 crash.
- From C: the download page links the stub, shows the sha256 from the signed `latest`, and explains the one-time reinstall.
- From C, later: electron-updater's blockmap `AppImageUpdater` for Linux only, if 300 MB AppImage updates become a complaint. Not in this plan.

Claims from the proposals that this doc drops or corrects:

- B said Velopack checks size and SHA256 of the full package it rebuilds from deltas. It does not. In velopack 1.2.0 and 1.2.161, `verify_package_checksum(TargetFullRelease)` runs only on a full download and on the fallback after a failed delta. The delta path checks each delta file and then runs `Update.exe patch` with no hash of its output. We add that check (work item S2). It cannot compare the signed SHA256 of the full package, because W3-3 found the rebuild has the same entries in different zip bytes. S2 compares a content digest instead.
- B placed the Bootstrap hook at Bootstrap.ts:70. The `DISABLED_BY_BUILD` branch is at Bootstrap.ts:846-849. Line 70 is the `MODULE_SYSTEM_LAUNCH` declaration.
- B's AppImage flow used `${base}/${v}/appimage`. The live feed names `.../v1.1.0/tetatet-1.1.0-linux-x64.AppImage` in `files.appimage.url`.
- A judge could not confirm that velopack 1.2.161 exists. The npm registry lists it, published 2026-09-29T11:41Z (checked 2026-10-31). The registry's `latest` tag is 1.3.39-g8d2844f, a prerelease we do not use.
- C said the stock nsis-web stub never hash-checks a download. True for our pinned alpha.8. electron-builder master checks when it derives the URL itself, but not with an explicit `appPackageUrl`. This does not change the decision.
- B's asar prune of node_modules (0.93 MB compressed, measured) is dropped. It is not worth a larger patch.

## 3. Current state

### Why v1.1.0 cannot update itself

- P34 forces every packaged build onto the manual plan. `resolveShellUpdatePlan` returns `MANUAL_DOWNLOAD` with reason `platform` (fluxer_desktop/src/main/ShellUpdateCapability.ts:83-86; PATCHES.md row "ShellUpdateCapability.ts"). The compiled v1.1.0 asar contains that return.
- The module system is compiled out (`modulesEnabled false` in the asar; .github/workflows/desktop.yaml:5-8,311-318). Upstream's shell self-update runs only from the module bootstrap, through `ModuleUpdater.selfUpdateShellFirst` at launch and `DesktopUpdateRun` on Install (fluxer_desktop/src/main/Bootstrap.ts:348-361,446-467,744-779). That bootstrap runs only with `FLUXER_MODULES=1` (fluxer_desktop/src/common/ModuleSystem.ts:7,75-77; Bootstrap.ts:838-849).
- So v1.1.0 only notices a newer `latest` and sends the user to tetatet.app.br/download (fluxer_desktop/src/main/Updater.ts:52-96,200-215; UpdaterDownloads.ts:18-20). Publishing new files does not change compiled code. That notice is also how v1.1.0 users will learn about v1.2.0 (section 8).

Removing P34 alone would make things worse. Under a self-update plan, `registerSelfUpdater` ignores every non-`user` check. A `user` check goes to an unarmed gate that returns `available:false`, and the renderer gets `not-available` (Updater.ts:185-198,217-222; DesktopUpdateGate.ts:91-107). With modules off nothing arms the gate (Bootstrap.ts:838-859). The app would lose even its current notice. That is why ShellUpdater must arm the gate.

Other facts about today's code that this design has to handle:

- Consent is one step today. One Install/Later prompt, then download and apply run together with the app closed (DesktopUpdatePrompt.ts:122-134; DesktopUpdateRun.ts:78-98,140-171).
- `runVelopackSelfUpdate` goes from `downloadUpdateAsync` straight to `waitExitThenApplyUpdate(staged, true, true)` and `app.quit()` with nothing in between (ShellSelfUpdate.ts:99-182).
- Bootstrap never calls `setAutoApplyOnStartup(false)` (Bootstrap.ts:33-49). Velopack's default applies a downloaded update at the next launch.
- The module poll runs every 90 s ±15% (fluxer_desktop/src/common/ModulePollPlan.ts:3-4). The renderer store checks every 5 minutes while visible (fluxer_app/src/features/app/state/Updater.ts:66-69,245-255). Under a self-update plan main ignores those background checks (Updater.ts:185-198).
- The update run has a 600 s total deadline (DesktopUpdateRun.ts:46). That covers a full download only at about 5 Mbit/s or faster.
- The feed User-Agent is `Fluxer/<version>` and only the macOS autoUpdater path sends it (ShellSelfUpdate.ts:54-56,408-412). velopack 1.2.0 sends no custom User-Agent.
- CI packs with `--delta None` (desktop.yaml:409). Upstream fails the build if a delta exists (tools/ci/src/desktop.rs:3121-3124).
- `FLUXER_DESKTOP_PACKAGE_ORIGIN` replaces the feed origin (ShellDownloadFormats.ts:12-25), and canary still points at https://pkgs.fluxer.com (ShellDownloadFormats.ts:15). release-check.mjs:378 sets the override to point the CI boot at an unreachable origin.
- Windows builds are unsigned (desktop.yaml:398).

### Feed on pkgs.tetatet.app.br today

```
desktop/stable/win32/x64/latest                       no-store, 200
desktop/stable/win32/x64/v1.1.0/tetatet-1.1.0-win-x64-setup.exe     immutable
desktop/stable/win32/x64/v1.1.0/tetatet-1.1.0-win-x64-portable.zip  immutable
desktop/stable/linux/x64/latest                       no-store, 200
desktop/stable/linux/x64/v1.1.0/tetatet-1.1.0-linux-x64.AppImage    immutable
desktop/stable/linux/x64/v1.1.0/tetatet-1.1.0-linux-x64.deb         immutable
source/v1.1.0/tetatet-source-v1.1.0.tar.gz
(v1.0.0 objects alongside)
latest.json, modules.json, releases.win.json, RELEASES.json: 404
```

publish-desktop writes the version folders with `max-age=31536000, immutable` and `latest` with no-store (tetatet-deploy/bin/publish-desktop.py:18-23,193-210,238-251). It accepts only `.AppImage/.deb/.exe/.zip` (publish-desktop.py:45-47). The bucket guard is 4,000,000,000 B, and its comment puts a release at about 1.3 GB (publish-desktop.py:49-50).

The live linux `latest` (fetched 2026-10-31) is:

```json
{
  "files": {
    "appimage": {"name": "tetatet-1.1.0-linux-x64.AppImage", "sha256": "db61d4...", "size": 313232449,
                 "url": "https://pkgs.tetatet.app.br/desktop/stable/linux/x64/v1.1.0/tetatet-1.1.0-linux-x64.AppImage"},
    "deb": {"name": "tetatet-1.1.0-linux-x64.deb", "sha256": "6629aa...", "size": 265668988, "url": "..."}
  },
  "pub_date": "2026-10-30T21:28:34Z",
  "release": "v1.1.0",
  "source": {"archive": "https://pkgs.tetatet.app.br/source/v1.1.0/tetatet-source-v1.1.0.tar.gz", "sha": "2897d3...", "url": "https://tetatet.app.br/about#codigo-fonte"},
  "version": "2026.1030.191651"
}
```

The win32 `latest` has the same shape with `files.setup` and `files.zip`.

### Sizes

What makes up the v1.1.0 Windows build (unpacked at `~/scratch-zip/x/`):

| Part | Unpacked | Compressed | Status |
|---|---|---|---|
| Whole tree | 815.0 MB | 364.2 MB zip entry data | measured |
| tetatet.exe | 246.6 MB | about 107-110 MB deflate | measured raw; deflate measured by B |
| Renderer, all of it | 402.2 MB | | measured |
| fluxer_renderer core | 64.0 MB | about 28 MB | measured raw; compressed from task facts |
| Fonts sc, tc, jp, kr | | 90.1 MB | measured (woff2, barely compresses) |
| 103 grammars | 196.5 MB | 33.2 MB xz / about 51 MB zip | measured (xz); zip figure from task facts |
| DeepFilter | 24.4 MB | 10.6 MB xz | measured |
| Camera effects | 27.2 MB | 4.0 MB xz | measured |
| 55 Chromium locales | 50.6 MB | 13.1 MB | measured; keeping en-US and pt-BR saves 49.4 MB raw, 13.06 MB compressed |

Download sizes under the chosen design:

| Item | Size | Status and how |
|---|---|---|
| v1.1.0 Setup.exe today | 371,204,588 B | measured, live `latest` |
| v1.1.0 portable zip | 364,683,317 B | measured, live `latest` |
| v1.1.0 AppImage | 313,232,449 B | measured, live `latest` |
| v1.1.0 deb | 265,668,988 B | measured, live `latest` |
| Stub installer | about 0.5 MB | measured: 483,840 B for the msvc release build (Rust, WinHTTP, sha2, ed25519-dalek, TaskDialog, LTO and strip, static CRT) |
| Full nupkg v1.2.0 with 2 locales | about 351 MB | estimate: 364.19 - 13.06 MB |
| First Windows install (stub, then Setup.exe) | about 352-353 MB | estimate: nupkg plus 1-2 MB Velopack setup overhead |
| Same, with the CJK font dirs dropped | about 261 MB | estimate: minus 90.1 MB measured fonts. Owner decision |
| App-only update, same Electron | about 9-10 MB | measured proxy on v1.0.0 to v1.1.0: 14 changed files patch to 57,313 B with `zstd --patch-from --long=29` (tetatet.exe differed in 73 bytes and patched to 42 KB), 58 new renderer chunks are 8.8 MB, plus an estimated 0.6 MB of per-file entries. A real vpk run is spike W3-1 |
| Renderer-heavy update (upstream sync) | about 30-40 MB | estimate: every core renderer chunk changes (29.0 MB compressed, measured) |
| Electron upgrade | 70-350 MB | unverified; tetatet.exe alone is about 110 MB compressed, the full nupkg is the ceiling |
| AppImage update | about 300 MB | estimate: 313.2 MB minus about 13 MB of locales. Whole file every time |
| deb update | 0 B | notice only; the user downloads the new deb |
| Disk use on Windows | about 815 MB app plus about 350 MB kept package | inference from Velopack install.rs@1.2.161:200-217 |

For comparison, A's trimmed tree measured 183.2 MB as a deflate-9 zip, and C's nsis-web package measured 291.6 MB (282.6 MB with 2 locales).

### Open questions from discovery, and where they stand

| Question | Answer |
|---|---|
| Module feed or shell-only rewire? | Shell-only (this decision). |
| Can vpk build Setup.exe without the embedded package? | No. Release Setup reads only the embedded bundle (setup.rs@1.2.161:104-112,148-181). Hence the stub. |
| Do installs keep the full nupkg that deltas need? | Yes, install.rs@1.2.161:200-217 copies it to `packages`. W3-3 saw it on a real install in W4 (2026-10-31). |
| `checkForUpdatesAsync` on a 404 feed? | Unknown. Spike W3-4. We treat 404 as "no update" either way. |
| Does Velopack verify hashes? Does it sign feeds? | It checks size and SHA256 of each downloaded file. It does not hash the package it rebuilds from deltas. It signs nothing. We add both: a signed feed, and a content digest of the rebuilt package (the rebuild is not byte-identical, W3-3). |
| Unsigned app and Update.exe under SmartScreen? | Unknown. Spike W3-12. |
| Real nupkg size, real delta size? | Estimated about 351 MB and measured-by-proxy about 9-10 MB. Spike W3-1 confirms. |
| Electron upgrade delta size? | Unknown, 70-350 MB. Measured at the next Electron bump. |
| Does a pruned shell boot? | Moot: we do not prune. |
| How upstream fills pkgs.fluxer.com | Moot: we never call it. |
| #201 MobX crash cycle | Found. The renderer update modals read `RuntimeConfig.productName` before an instance runtime is active. They now use `getActiveInstanceProductName()` (PATCHES.md). |
| Does Windows "Download installer" save the HTML page? | Still open. Work item X7. |
| Per-module sizes | Re-measured (table above). |
| velopack 1.2.161 and 1.3.x | 1.2.161 exists on npm (2026-09-29). We pin it. 1.3.x is a prerelease. |

## 4. Design

### 4.1 Feed layout

`<ch>` is `stable` or `test`. The test channel is only a different path prefix, so a stable client can never see a test build.

```
desktop/<ch>/win32/x64/
  latest                                   no-store   today's JSON plus files.stub
  latest.sig                               no-store
  releases.win.json                        no-store   Velopack feed, written by publish-desktop
  releases.win.json.sig                    no-store
  tetatet-setup.exe                        max-age=300   the stub for this channel (versionless)
  tetatet_desktop-<build>-full.nupkg       immutable  flat, Velopack's native layout
  tetatet_desktop-<build>-delta.nupkg      immutable
  v<X.Y.Z>/tetatet-<X.Y.Z>-win-x64-setup.exe     immutable
  v<X.Y.Z>/tetatet-setup.exe               immutable  copy of the stub built with that release
desktop/<ch>/linux/x64/
  latest, latest.sig                       no-store
  v<X.Y.Z>/tetatet-<X.Y.Z>-linux-x64.AppImage    immutable
  v<X.Y.Z>/tetatet-<X.Y.Z>-linux-x64.deb         immutable (stable only)
source/v<X.Y.Z>/tetatet-source-v<X.Y.Z>.tar.gz   unchanged
```

Packages sit flat in the feed base because Velopack names the local file with `get_safe_filename(FileName)`. A `v1.2.0/...` FileName would download, but a slash in the local name is untested. We pass no `--channel` to vpk, so Velopack reads `releases.win.json` (Windows default channel `win`). Upstream warns against `--channel` (desktop.rs:3114).

Velopack appends `?localVersion=&id=&stagingId=` to the feed request. The feed is no-store, so Cloudflare must not cache it by query string. Spike W3-4 checks this.

`latest` for win32 keeps today's shape so v1.1.0 clients still read `version`:

```json
{
  "version": "2026.1105.120000",
  "release": "v1.2.0",
  "pub_date": "2026-11-05T12:00:00Z",
  "files": {
    "setup": {"name": "tetatet-1.2.0-win-x64-setup.exe", "url": "https://pkgs.tetatet.app.br/desktop/stable/win32/x64/v1.2.0/tetatet-1.2.0-win-x64-setup.exe", "sha256": "<hex>", "size": 352000000},
    "stub":  {"name": "tetatet-setup.exe", "url": "https://pkgs.tetatet.app.br/desktop/stable/win32/x64/v1.2.0/tetatet-setup.exe", "sha256": "<hex>", "size": 1200000},
    "zip":   {"name": "...", "url": "...", "sha256": "<hex>", "size": 0}
  },
  "source": {"archive": "...", "sha": "<git sha>", "url": "https://tetatet.app.br/about#codigo-fonte"}
}
```

Linux `latest` keeps today's shape (`files.appimage`, `files.deb`). Test builds publish no deb.

`releases.win.json` is Velopack's own format. publish-desktop writes it from the bucket inventory and lists only assets that retention keeps:

```json
{"Assets": [
  {"PackageId": "tetatet_desktop", "Version": "2026.1105.120000", "Type": "Full",
   "FileName": "tetatet_desktop-2026.1105.120000-full.nupkg", "SHA1": "<hex>", "SHA256": "<hex>", "Size": 351000000,
   "NotesMarkdown": "", "NotesHtml": ""},
  {"PackageId": "tetatet_desktop", "Version": "2026.1105.120000", "Type": "Delta",
   "FileName": "tetatet_desktop-2026.1105.120000-delta.nupkg", "SHA1": "<hex>", "SHA256": "<hex>", "Size": 9800000,
   "NotesMarkdown": "", "NotesHtml": ""}
],
 "TetatetContentSha256": {"tetatet_desktop-2026.1105.120000-full.nupkg": "<64 lowercase hex>"}}
```

`TetatetContentSha256` is ours; Velopack does not use it. It has one entry per Full asset in `Assets`, keyed by FileName, holding the content digest of that nupkg (section 4.2). `Assets` stays exactly as Velopack expects.

`FileName` must be a bare name. Velopack joins it to the base URL (sources/http.rs), so an absolute URL would leave our host. Both publish-desktop and the app reject any FileName containing `/`, `\` or `:`.

### 4.2 Integrity and feed signing

Three layers. TLS to pkgs.tetatet.app.br. sha256 of every binary, listed in a feed file. An Ed25519 signature on every feed file, checked with a public key compiled into the app and the stub. The signature matters because the binaries are unsigned and the hashes come from the same origin as the files. Without it, anyone who can write to the bucket or to Cloudflare can ship code to every user.

**Signature file.** Each signed feed file `F` gets `F.sig`:

```json
{
  "v": 1,
  "key_id": "tk1",
  "payload": "tetatet-feed v1\nch=stable\ntarget=win32/x64\nname=releases.win.json\nbuild=2026.1105.120000\nts=1762344000\nsha256=<hex of F's bytes>",
  "sig": "<base64 Ed25519 signature over the UTF-8 payload>"
}
```

This is plain Ed25519, not minisign. Node's `crypto.verify(null, payload, publicKey, sig)` checks it in the app, and `ed25519-dalek` checks it in the stub. publish-desktop signs with Python `cryptography`.

**Checks, all required, in this order.** The client fetches `F` and `F.sig` and then:

1. `key_id` names a baked key, and the signature verifies over `payload`.
2. sha256 of the fetched bytes of `F` equals `sha256=` in the payload.
3. `ch` equals the channel baked into this build, `target` equals this platform and arch, `name` equals the file requested.
4. `build` equals the version inside `F` (`version` for `latest`, the highest Full `Version` for `releases.win.json`).
5. `ts` is not older than the last `ts` accepted for this `name`, and `build` is not older than the last build accepted. The client stores both in `userData/tetatet-update.json`. An older signed feed is refused. That stops a replay of an old feed with a known bug.
6. Every URL taken from `F` is `https:` with host exactly `pkgs.tetatet.app.br`.

A failure means "no update". The client logs it, retries once after 60 s (to ride out the window where publish has uploaded the new `F` but not yet the new `F.sig`), and then waits for the next tick. The user sees nothing.

**Velopack cross-check.** Velopack fetches `releases.win.json` itself and we cannot hand it our verified copy. So ShellUpdater verifies its own copy first, then calls `checkForUpdatesAsync()`, then requires every asset in the returned `UpdateInfo` (`TargetFullRelease` and each of `DeltasToTarget`) to match an entry in the verified copy on FileName, Version, Size and a non-empty SHA256. Any mismatch stops the update.

**Rebuilt-package check (S2).** Velopack does not hash the package it rebuilds from deltas, so after `downloadUpdateAsync` ShellUpdater checks `<velopack root>/packages/<TargetFullRelease.FileName>` before prompt 2:

- No deltas (a full download): the file's sha256 must equal the signed `SHA256`.
- Deltas: if the file's sha256 equals the signed `SHA256` (Velopack fell back to the full package), that passes. Otherwise its content digest must equal `TetatetContentSha256[TargetFullRelease.FileName]` from the verified `releases.win.json`. A missing entry counts as a failed check. The two hashes run at the same time.

The content digest of a nupkg is the lowercase hex sha256 of the UTF-8 text made of one line `<name>\t<sha256 hex of the entry's uncompressed bytes>\n` per non-directory zip entry, sorted by the bytes of the UTF-8 name. The name goes in as its raw bytes from the zip. A zip has no digest, and fails the check, if it has a duplicate name (directories too), an empty name, a name starting with `/` or a drive letter, a backslash, a `..` segment, a control character (below 0x20, or 0x7f), a non-ASCII name without the UTF-8 flag, invalid UTF-8, an encrypted entry, or a file entry compressed with anything but stored or deflate. `fluxer_desktop/src/main/tetatet/nupkg-content-digest-vector.json` is a copy of tetatet-deploy's `tests/nupkg-content-digest-vector.json`, and the app tests check every case in it, so the publisher and the app follow the same rules. NupkgDigest.ts reads the central directory and streams each entry, stored or deflate, with ZIP64 support. The 264 MB package took about 2.5 s in WSL.

We need the digest because the rebuild is not the vpk-packed file. W3-3 measured this in W4 on 2026-10-31 with velopack 1.2.161 and `Update.exe patch`. The rebuild is deterministic and has the same 648 entries with the same names, contents, compression and dates, but the zip container bytes differ. With a file sha256 check, every delta update failed and fell back to the 264 MB full download. The owner chose the content digest on 2026-10-31.

A failed check deletes the file and throws `UpdateHashMismatchError`, and so does a Velopack checksum error during a delta download. The backend also records the version in `deltaRejected` in `userData/tetatet-update.json`. The error carries the retry offer with the full size, and ShellUpdater shows that one, so a tray "Update now" before the next check already asks for the full download. The next check offers the full size too, and the next download passes Velopack an `UpdateInfo` with no deltas, so it fetches the full package and checks it by file sha256. The mark survives a relaunch and is cleared after a verified download. Without it, Velopack would pick the same deltas again, fail again, and the second failure would stop the version for good (4.4, "Bad hash").

A file the app cannot read (EBUSY, EPERM, EIO) is not a failed check. The error goes up as an ordinary download failure, the file stays, and the version is not marked. Velopack skips the download when the target file already exists, so the next attempt checks the same file again.

The staged record keeps the byte sha256 of the file on disk, whichever check passed, because `restoreStaged` re-hashes the file at the next launch to make sure it has not changed.

**AppImage.** The URL, size and sha256 come from `files.appimage` in the verified `latest`. `stageAppImageUpdate` checks the sha256 of the download (AppImageUpdate.ts:275).

**Stub.** Same checks on `latest`, then size and sha256 of Setup.exe before running it.

**Keys.**

- Generate key `tk1` (in use) and `tk2` (next) offline on the deploy host. Both public keys go into `fluxer_desktop/src/main/tetatet/FeedKeys.ts` and the stub.
- The `tk1` private key lives in the deploy environment and is loaded through `with-secret`, like the R2 keys. CI never sees it, so a compromised CI run cannot sign a feed.
- The `tk2` private key is not stored on the deploy host. It stays in an offline backup (owner decision on where, section 9), along with a backup of `tk1`.
- Rotation: when we move to `tk2`, the release before that bakes `tk2` and a new `tk3`. Then publish signs with `tk2`.
- If `tk1` leaks, sign with `tk2` and ship a release that drops `tk1`. Clients still on the old build accept `tk1` until they update.
- If both keys are lost, every install must reinstall by hand.

### 4.3 Stub installer

A Rust crate at `tetatet/installer/`, Windows only. Rust because CI already pins a Rust toolchain (desktop.rs:44) and Velopack is Rust. It uses WinHTTP from `windows-sys`, so it gets the system proxy and certificate store and ships no TLS library. It adds `sha2` and `ed25519-dalek`, and shows progress in a Win32 TaskDialog. It is built once per channel: the feed base and channel are compile-time constants. Size target is under 3 MB, estimated 0.5-2 MB.

Flow:

1. GET `https://pkgs.tetatet.app.br/desktop/<ch>/win32/x64/latest` and `latest.sig`.
2. Run the signature checks in 4.2 (no rollback store in the stub).
3. Take `files.setup.{url,sha256,size}`. Require https and host `pkgs.tetatet.app.br`.
4. Stream the file to `%TEMP%\tetatet-setup-<sha256 prefix>.exe` while hashing. Abort if the body passes `size`.
5. Compare size and sha256. On mismatch delete the file and show an error.
6. `CreateProcess` on Setup.exe and wait. Delete the file. Exit.

Retry and Cancel buttons sit in the TaskDialog. Any error offers to open https://tetatet.app.br/download. The stub is not tied to a version. It always installs the current `latest`, so retention cannot break an old stub.

Unsigned downloaders often trip antivirus heuristics, and SmartScreen will show "unknown publisher" on the stub. Smart App Control may block both. Spike W3-5 measures this. If the stub is flagged, the fallback from requirement 1 applies: the download page links the trimmed Setup.exe directly. Its integrity then rests on the sha256 shown on the page.

### 4.4 Update state machine

`ShellUpdater.ts` runs in the main process. It starts from the `DISABLED_BY_BUILD` branch of Bootstrap.ts (:846-849), right after `await import(MAIN_PROCESS_ENTRY_URL)`. It reads `resolveShellUpdatePlan()` (ShellUpdateCapability.ts:73) and runs the full flow only for plan `velopack` (Windows installed) or `appimage`. Other plans keep upstream behaviour: the deb is a managed package and Windows portable is manual, and both show the existing notice (Updater.ts:145-154,200-215).

It arms the gate with `armDesktopUpdate({check, start})` (DesktopUpdateGate.ts:82). `check()` only reads the feed and returns `{shellNewer, modulesChanged:false}`. It never prompts or downloads. `start()` resumes the flow from the current state. So the tray "Update now" (DesktopTray.ts:495-500), tray and menu "Check for updates" (via work item X4) and the renderer update icon (UpdaterIcon.tsx:39-56, then IpcHandlers.ts:193-196) all land in the same prompts.

```
IDLE --tick--> CHECKING
CHECKING --404 / no newer build / bad signature--> IDLE
CHECKING --network error--> IDLE, backoff 15, 30, 60 min, capped at 4 h
CHECKING --newer build v, verified and cross-checked--> AVAILABLE(v)
AVAILABLE --prompt 1 "Baixar" --> DOWNLOADING(v)
AVAILABLE --prompt 1 "Agora não"--> SNOOZED(v)
SNOOZED(v) --24 h after the decline, at a tick or launch--> AVAILABLE(v), prompt 1 again
SNOOZED(v) --user clicks tray or update icon--> AVAILABLE(v), prompt 1 now
DOWNLOADING --done--> VERIFYING
DOWNLOADING --error, or 120 s with no progress--> FAILED(v)
VERIFYING --hash matches signed SHA256--> READY(v), prompt 2
VERIFYING --mismatch--> discard file, FAILED(v)
FAILED(v) --next tick--> AVAILABLE(v), prompt 1 again; after 2 failures for v, stop offering v until a newer build
READY --prompt 2 "Reiniciar agora"--> APPLYING
READY --prompt 2 "Depois"--> READY_SNOOZED
READY_SNOOZED --24 h after the decline, at a tick or launch--> READY, prompt 2 again
READY(v1) and the feed shows v2 --> drop v1, AVAILABLE(v2)
APPLYING --> Velopack waitExitThenApplyUpdate(staged, false, true) and app.quit()
            AppImage applyStagedAppImageUpdate, relaunchStableLaunchPath, app.quit()
```

**Ticks.** The first check runs 60 s after the main window is ready. Then every 4 h ±10% jitter. Also on `powerMonitor` `resume` when the last check is over 4 h old, when the network comes back after a failed check, and on any manual check. One check runs at a time.

**Prompts.** Each prompt is an Electron `Notification` plus a `dialog.showMessageBox` with no parent window, so it does not block the main window. One dialog at a time. If the window is hidden in the tray, only the Notification shows, and the dialog opens on notification click or when the window is shown. Strings are pt-BR and en in ShellUpdater, picked by `app.getLocale()`, so MainI18n needs no new keys.

- Prompt 1: "Nova versão do tetatet: v1.2.0. Baixar agora (9,8 MB)? Você pode continuar usando o app." Buttons "Baixar" and "Agora não". The size is the sum of the delta sizes, or the full package size, from the verified `UpdateInfo`.
- Prompt 2: "A atualização v1.2.0 foi baixada. Instalar e reiniciar o tetatet agora?" Buttons "Reiniciar agora" and "Depois".

**Download.** `downloadUpdateAsync(info, onProgress)` runs while the app stays usable. Progress goes to the taskbar (`setProgressBar`) and the tray tooltip. The gate's `updating` flag stays set, so the renderer icon shows the download. velopack 1.2.161 `HttpSource` sends `User-Agent: tetatet/<version> (<platform>; <arch>)`. Its `TimeoutMilliseconds` covers connect plus the whole transfer, so the check uses an `UpdateManager` with 30 s and the download a second one with 0 (no timeout); hangs are left to the 120 s stall rule. Velopack reports progress only in 5% steps (about 17.5 MB of a full package), so while it downloads ShellUpdater also polls `packages/` every 5 s and counts any change in file sizes as progress.

**What each failure does.**

- **Decline prompt 1.** Nothing downloads. The prompt comes back 24 h later, at the first tick or launch after that. The decline time is stored in `tetatet-update.json`. The tray and update icon can reopen it sooner.
- **Decline prompt 2.** The staged package stays on disk. Nothing applies on quit or on the next launch, because Bootstrap sets `setAutoApplyOnStartup(false)` (work item X3). Prompt 2 comes back 24 h later, at the first tick or launch after that (`getUpdatePendingRestart()` returns the staged package, spike W3-2). For the AppImage, ShellUpdater stores the staged path, version and sha256 in `tetatet-update.json`, re-hashes the file at the next launch and asks again. If the file is gone or wrong it calls `sweepAbandonedAppImageUpdates`, which today runs only from the module bootstrap (Bootstrap.ts:255).
- **Offline at start.** The check fails quietly and backs off. The app works as usual. No notification. If the renderer's gate check is the first one that works again, a tick runs right away, so prompt 1 does not wait for the backoff.
- **Bad hash.** Velopack's own check (it rejects with "Checksum did not match" and leaves the `.partial`) or our rebuilt-package check fails. ShellUpdater deletes the file or the `.partial` files, logs it, and shows a notification: "A atualização não passou na verificação e foi descartada." It offers v again once at the next tick, then stops offering v. When the failed check was on a package rebuilt from deltas, that second offer is the full package (4.2, rebuilt-package check).
- **Interrupted download.** Network drop or 120 s without progress marks the download FAILED. velopack has no cancel, so the call may still finish. If it later finishes and verifies, the state moves to READY anyway. If the user quits mid-download, Velopack leaves a `.partial` file and removes it on the next download. At the next launch the state is AVAILABLE again and prompt 1 asks again. An earlier "Baixar" does not carry over across launches.
- **Bad signature or 404.** Treated as no update (4.2).

**Startup.** At launch ShellUpdater only reads the feed. Modules are off, so upstream's startup convergence download (ModuleUpdater.ts:375) never runs. Velopack's own apply-on-launch is off.

**Off switch.** `--disable-module-updates` or `FLUXER_DISABLE_MODULE_UPDATES` (LaunchOptions.ts:27,172) also stops ShellUpdater. release-check uses it instead of pointing the origin at 127.0.0.1 (work item P6). This can only turn updates off. It cannot redirect them.

### 4.5 Linux

- **AppImage.** Plan `appimage` once P34 is gone (ShellUpdateCapability.ts:37-63). Same state machine. After prompt 1, `stageAppImageUpdate` with the URL and sha256 from the signed `latest` (AppImageUpdate.ts:166-282). After prompt 2, `applyStagedAppImageUpdate`, `relaunchStableLaunchPath()` and `app.quit()` (AppImageUpdate.ts:287-294). Every update is the whole file, about 300 MB (estimate). If the AppImage sits in a folder the user cannot write, staging fails and ShellUpdater falls back to the download-page notice.
- **deb.** Plan managed package. ShellUpdater does not run. The existing notice opens https://tetatet.app.br/download (Updater.ts:200-215; UpdaterDownloads.ts:18-20). Requirement 3 is met by code we already ship.

### 4.6 Test channel

- A `update_channel` workflow input (`stable` or `test`) sets `TETATET_UPDATE_CHANNEL`. electron-builder writes it into the packaged package.json as `tetatetUpdateChannel` through `extraMetadata`. ShellUpdater reads it, and anything other than `test` means `stable`.
- The stub is built per channel and named `tetatet-test-setup.exe` on the test channel.
- `BUILD_CHANNEL` stays `stable`. The test build therefore has the same packId (`tetatet_desktop`) and profile folder (`tetatet`) as stable. A test install replaces a stable install on the same machine. The owner approved test installs on the owner's PC, so W4 runs there, with Windows Sandbox for the fresh-install and wrong-hash steps that need a clean machine.
- Build versions are CalVer timestamps, so test.2 is always newer than test.1. Release labels are `v1.2.0-test.1` and `v1.2.0-test.2`.

### 4.7 R2 retention

publish-desktop's `--prune` applies these rules per channel, and never deletes anything the current `latest` or `releases.win.json` names.

| Class | Stable keeps | Test keeps |
|---|---|---|
| `latest`, `releases.win.json`, `.sig` files, `tetatet-setup.exe` | always | always |
| Setup.exe, AppImage, deb, stub copies under `v<X.Y.Z>/` | current and previous release | at most 2 builds |
| Full nupkg | current only | current only |
| Delta nupkg | last 10 | last 2 |
| Portable zip | none on R2 (owner decision; it stays on the GitHub Release) | none |
| `source/` archives | never pruned | not published |

The whole `desktop/test/` prefix is deleted after W4 and before the v1.2.0 stable publish.

Budget (estimates, from the size table):

| Moment | Contents | Total |
|---|---|---|
| Today | v1.0.0 and v1.1.0 | 2.96 GB (measured) |
| Before W4 | prune v1.0.0, keep v1.1.0 (setup 371, zip 365, AppImage 313, deb 266 MB) | about 1.32 GB |
| During W4 | v1.1.0 plus test.1 (setup 352, full 351, AppImage 300 MB) and test.2 (full 351, delta 10, AppImage 300 MB; test.2 needs no Setup.exe for the update test) | about 2.98 GB |
| After v1.2.0 publish | test wiped; v1.1.0 plus v1.2.0 (setup 352, full 351, AppImage 300, deb 266, zip 365 MB) | about 2.95 GB |
| Steady state, zip kept | 2 releases of installers, 1 full, 10 deltas, 1 zip | about 2.65 GB |
| Steady state, no zip on R2 | same without the zip | about 2.29 GB |

This fits under the 4 GB guard only if v1.0.0 goes before W4 and test goes before v1.2.0. The guard is our own number in publish-desktop.py:50. Raising it is an owner decision (section 9).

## 5. Work items

Effort is in days and is an estimate. "Upstream" means the item edits an upstream file and needs a PATCHES.md change. New tetatet-only files need no row.

PATCHES.md net change: new rows for Bootstrap.ts, DesktopUpdatePrompt.ts and ShellSelfUpdate.ts, plus Updater.ts only if spike W3-7 fails. The ShellUpdateCapability.ts row goes away. Rows that already exist grow: electron-builder.config.cjs, package.json, pnpm-lock.yaml, ShellDownloadFormats.ts, release-check.mjs. Net +2 rows, or +3.

### Packaging (7 items; about 5.5 days)

| # | Item | Files | Upstream | Effort | Depends on |
|---|---|---|---|---|---|
| P1 | `electronLanguages: ['en-US','pt-BR']` and `extraMetadata.tetatetUpdateChannel` | fluxer_desktop/electron-builder.config.cjs (top-level config) | yes, existing row | 0.25 | none |
| P2 | Workflow: `update_channel` input; install vpk 1.2.161; `vpk download http --url https://pkgs.tetatet.app.br/desktop/$CH/win32/x64` into `--outputDir`, tolerating 404 on the first release; `--delta BestSpeed` instead of `--delta None`; stage full and delta nupkg | .github/workflows/desktop.yaml:11-40,363-368,397-411,432-452 | no | 1.5 | P7, W3-1 |
| P3 | Rust stub and its CI job on a Windows runner, one build per channel | tetatet/installer/ (new); desktop.yaml (new job) | no | 3 | S5 public keys, W3-5 |
| P4 | Manifest script learns `.nupkg` and the stub | tetatet/scripts/desktop-manifest.py:15-17 | no | 0.25 | P2 |
| P5 | Delete the four `fluxer_fonts_*` dirs before packing (owner decision: drop them) | desktop.yaml (a step after the renderer build) | no | 0.5 | W3-10 |
| P6 | release-check boots with `--disable-module-updates` instead of `FLUXER_DESKTOP_PACKAGE_ORIGIN`; keeps `--expect-source none` | fluxer_desktop/scripts/release-check.mjs:378 | yes, existing row | 0.25 | S3, X1 |
| P7 | velopack npm 1.2.0 to 1.2.161, regenerate lockfile | fluxer_desktop/package.json:28; pnpm-lock.yaml | yes, existing rows | 0.25 | W3-2 |

P2 as built: desktop.yaml also takes a `previous_release` input. When it is set, a separate job (it needs a write token to read a draft) downloads `tetatet_desktop-*-full.nupkg` from that GitHub Release, and vpk packs the delta against it instead of the feed. It covers the window before publish-desktop writes `releases.win.json` (U1), and spikes. Without it, a 404 on the channel's `releases.win.json` means a first release with no delta, and any other HTTP status fails the build.

W3-1 result (2026-10-31, measured, test channel, fonts and 53 locales dropped, vpk 1.2.161 BestSpeed): Setup.exe 271,032,905 B, full nupkg 263,496,777 B, AppImage 220,393,260 B. A second build with one renderer string changed made a delta of 863,325 B (16 files patched, 4 new, 4 removed, 624 unchanged). Pass: full under 370 MB, delta under 20 MB.

### Publishing (4 items; about 4.25 days)

| # | Item | Files | Upstream | Effort | Depends on |
|---|---|---|---|---|---|
| U1 | publish-desktop: accept `.nupkg` and the stub; `--channel test` switches the prefix; write `releases.win.json` from the inventory; write `TetatetContentSha256` (content digest of each Full package, 4.2); sign `latest` (win32 and linux) and `releases.win.json`; reject non-bare FileNames; upload order immutable files, then `.sig`, then the feed file; read back and verify | tetatet-deploy/bin/publish-desktop.py:18-23,42-50,187-260 | no | 2.5 | S5 |
| U2 | Retention rules of 4.7 in `--prune`; self-test | publish-desktop.py:14-15,50-51,271-279; scripts/publish-desktop-selftest.py | no | 1 | U1 |
| U3 | Prune v1.0.0 before W4; wipe `desktop/test/` before v1.2.0; apply the portable-zip decision | operation, logged in tetatet-deploy/log/ | no | 0.25 | U2 |
| U4 | Download page links the stub, shows the sha256 from the signed `latest`, explains the one-time reinstall from v1.1.0, and keeps a direct Setup.exe link as fallback | site repo, tetatet.app.br/download | no | 0.5 | P3 |

### App UX (7 items; about 7.35 days)

| # | Item | Files | Upstream | Effort | Depends on |
|---|---|---|---|---|---|
| X1 | ShellUpdater: scheduler, state machine, two prompts, Notifications, progress, stall detection, Velopack check, download and apply, gate arming, pt-BR and en strings, off switch | fluxer_desktop/src/main/tetatet/ShellUpdater.ts (new); uses DesktopUpdateGate.ts:82-145, ShellUpdateCapability.ts:73 | no | 4 | S1, P7 |
| X2 | AppImage path: stage after prompt 1, apply and relaunch after prompt 2, persist and re-hash across launches, sweep | ShellUpdater.ts; reuses AppImageUpdate.ts:166-303 and LinuxLaunchPath unchanged | no | 1 | X1 |
| X3 | Bootstrap: `.setAutoApplyOnStartup(false)` on the VelopackApp chain; start ShellUpdater after the main import in the `DISABLED_BY_BUILD` branch | fluxer_desktop/src/main/Bootstrap.ts:36-49, 846-849 | yes, new row (about +3 lines) | 0.25 | X1, W3-8 |
| X4 | `offerDesktopUpdate()` calls `startDesktopUpdateFromShell()` instead of its own "will close, install and open again" dialog | fluxer_desktop/src/main/DesktopUpdatePrompt.ts:122-134 | yes, new row | 0.25 | X1 |
| X5 | Delete the P34 override and its PATCHES row | fluxer_desktop/src/main/ShellUpdateCapability.ts:83-86; tetatet/PATCHES.md | yes, row removed | 0.1 | X1, X3 |
| X6 | Renderer with an armed gate: test user checks on the sign-in page and in the app (#201, double prompt). If W3-7 fails, add the hook in `registerUpdater` that answers renderer `updater-check` with `not-available` while ShellUpdater owns updates | fluxer_app/src/features/app/state/Updater.ts:281-351,630-663; fluxer_desktop/src/main/Updater.ts:217 | only if W3-7 fails: new row, +2 lines | 1.25 | X1, X5 |
| X7 | Windows portable "Download installer" may save the HTML page (discovery 8). Confirm; if real, open the browser instead | fluxer_app/src/features/app/state/Updater.ts:633-663; fluxer_app/src/features/ui/utils/NativeUtils.ts:245-269 | yes if fixed, new row | 0.5 | none |

### Safety (6 items; about 3.85 days)

| # | Item | Files | Upstream | Effort | Depends on |
|---|---|---|---|---|---|
| S1 | FeedVerifier: Ed25519 check against two baked keys, payload binding, host and https pin, rollback store, UpdateInfo cross-check | fluxer_desktop/src/main/tetatet/FeedVerifier.ts, FeedKeys.ts (new) | no | 1.5 | S5, W3-9 |
| S2 | Check the delta-rebuilt full nupkg in `packages/` against the signed `TetatetContentSha256` before prompt 2; a full download still matches the signed SHA256 (4.2) | ShellUpdaterBackends.ts, NupkgDigest.ts, FeedVerifier.ts | no | 0.5 | X1, W3-3 |
| S3 | Remove `FLUXER_DESKTOP_PACKAGE_ORIGIN`; canary origin becomes https://pkgs.tetatet.app.br | fluxer_desktop/src/main/ShellDownloadFormats.ts:12-25 | yes, existing row | 0.25 | P6 in the same commit |
| S4 | User-Agent `Fluxer/` to `tetatet/` | fluxer_desktop/src/main/ShellSelfUpdate.ts:54-56 | yes, new row (1 line) | 0.1 | none |
| S5 | Generate `tk1` and `tk2` offline; `tk1` private key in the deploy env via with-secret; offline backup; rotation runbook | tetatet-deploy/bin/publish-desktop (wrapper); runbook in tetatet-deploy | no | 0.5 | owner decision on backup |
| S6 | Unit tests: verifier (bad sig, wrong channel, wrong name, replay, off-host URL), state machine with a fake UpdateManager (both declines, stall, bad hash, v2 during READY) | fluxer_desktop/src/main/tetatet/*.test.ts (new) | no | 1 | S1, X1 |

S5 comes before S1 in the order of work because the keys must exist first. W4 itself (section 7) is about 1.5 days on top. Total about 22.5 days (estimate).

Suggested order: W3 spikes, then S5, S1, P7, X1, S2, X2-X5 with S3 and P6 in one commit, S4, S6, P1, P2, P4, P3, U1, U2, U3, X6, X7, W4, U4, then the v1.2.0 publish.

### Discovery work items and where they went

| Discovery item | Here |
|---|---|
| 1. Choose module feed or shell rewire | Decided: shell rewire (section 2). |
| 2. electronLanguages | P1 |
| 3. Velopack deltas | P2 |
| 4. Bootstrapper stub | P3 |
| 5. AppImage plan (P34) | X5, X2 |
| 6. publish-desktop types and feed files | U1 |
| 7. `PKGS_DOWNLOAD_BASE_URL` | Dropped: modules are off, no module URLs are built. |
| 8. Module packing and manifest CI steps | Dropped: modules are off. |
| 9. Storage retention | U2, U3, 4.7 |
| 10. Two prompts, background download | X1 |
| 11. `setAutoApplyOnStartup(false)` | X3 |
| 12. Startup convergence on Windows | Dropped: it lives in the module updater, which does not run. |
| 13. Poll interval and renderer 5-minute check | Replaced by ShellUpdater's own 4 h timer. ModulePollPlan is unused with modules off, and main ignores renderer background checks under a self-update plan (Updater.ts:185-198). |
| 14. 600 s deadline | Dropped: DesktopUpdateRun is not used. Stall detection in X1 replaces it. |
| 15. #201 and the HTML-download bug | X6, X7 |
| 16. User-Agent | S4, and X1 for Velopack requests |
| 17. Velopack hash checks, feed signing | S1, S2 |
| 18. Stub verifies sha256 | P3 |
| 19. Origin override | S3 |
| 20. Code signing route | Out of scope for this design. Section 9 lists it. |

## 6. Spikes for W3

Run these before writing X1. Each has a pass and a fail.

| # | Unknown | How | Pass | Fail means |
|---|---|---|---|---|
| W3-1 | Real nupkg and delta sizes | Two CI builds from consecutive commits, vpk 1.2.161 BestSpeed | Full nupkg under 370 MB, app-only delta under 20 MB | Delta over 50 MB: inspect, try BestSize, re-weigh C's blockmap approach |
| W3-2 | velopack 1.2.161 in Electron main | Packaged build against a local feed | `HttpSource` sends our User-Agent (seen in server log); main-loop lag stays under 200 ms during download; with auto-apply off, a relaunch does not apply and `getUpdatePendingRestart()` still returns the staged package | Stay on 1.2.0 without the User-Agent, or move the download to a worker |
| W3-3 | `packages/` path and rebuilt-package hash | After a delta update on a VM | `<root>/packages/<TargetFullRelease.FileName>` exists and its sha256 matches the feed | Find the real path; if no rebuilt file is kept, hash the applied tree another way or disable deltas. Result (W4, 2026-10-31): the file exists, but the rebuild is not byte-identical (same 648 entries, names, contents, compression and dates; different zip container). The owner chose a content digest (4.2). |
| W3-4 | Feed edge cases | `checkForUpdatesAsync` against a 404 and an empty `releases.win.json`; curl with Velopack's query string through Cloudflare | 404 gives null or a catchable error; the response has no-store and no `cf-cache-status: HIT` | Handle the error shape; add a Cloudflare cache rule bypassing the feed files |
| W3-5 | Stub build and reputation | Build on windows-latest; run on a clean Windows 11 VM; upload to VirusTotal | Stub under 3 MB; Defender does not quarantine; 2 or fewer VirusTotal detections; SmartScreen and Smart App Control behaviour written down | Ship the direct trimmed Setup.exe link as the main path (requirement 1 fallback) |
| W3-6 | Setup.exe over an existing v1.1.0 install | Install v1.1.0, then run a test Setup.exe of the same packId | Upgrades in place; login, settings and shortcuts survive | Write the reinstall note to tell users to uninstall v1.1.0 first |
| W3-7 | Renderer with an armed gate | User check from the sign-in page and from the app, with an update available | No crash (#201); at most one prompt per user action | Apply the Updater.ts hook in X6 |
| W3-8 | One gate instance across bundles | Arm from the `DISABLED_BY_BUILD` branch; click tray "Update now" | The click reaches ShellUpdater's `start()` | Arm from main's entry instead (look for an existing tetatet hook point) |
| W3-9 | Ed25519 in packaged Electron | `crypto.verify(null, ...)` on a test vector in the packaged app | Valid signature passes, one flipped bit fails | Bundle a small pure-JS Ed25519 verifier |
| W3-10 | CJK font fallback (only if the owner wants P5) | Build without `fluxer_fonts_*`; render Chinese, Japanese and Korean text on Windows 11 and Ubuntu | Text renders with OS fonts; no errors in the log | Keep the fonts |
| W3-11 | AppImage stage and apply | AppImage in `~/Applications` and in a root-owned folder | Writable folder updates and relaunches; root-owned folder falls back to the notice | Fix the fallback before W4 |
| W3-12 | Applying an update to an unsigned app | Velopack apply on Windows 11 with SmartScreen on, and with Smart App Control on if a VM allows it | Apply completes with no SmartScreen or UAC prompt | Document it on the download page; it strengthens the case for a certificate |

## 7. W4 test plan (test channel)

Setup: the owner's Windows 11 PC (approved for unsigned test builds; back up `%APPDATA%\tetatet` first, since a test install replaces stable), Windows Sandbox for the clean-machine steps, and the AppImage in WSL Ubuntu-26.04 with WSLg. Builds `v1.2.0-test.1` and `v1.2.0-test.2` from the same Electron version, published with `--channel test`. test.2 changes some renderer code and one main-process file.

Windows:

1. **Fresh install.** Download `desktop/test/win32/x64/tetatet-setup.exe`. Run it. It verifies `latest`, downloads Setup.exe, checks the hash and installs test.1. The app starts and signs in.
2. **Wrong hash rejected.** In a fresh Windows Sandbox, serve a test `latest` with a changed `files.setup.sha256` and a valid signature (local signing key, local feed). The stub must refuse and run nothing. Then change one byte of `latest` without re-signing. The stub must refuse on the signature.
3. **Offline start.** With test.1 installed, cut the network and start the app. It works, shows no error and no prompt. Restore the network. A check runs within a minute.
4. **Update through both prompts.** Publish test.2. Within one tick (or after a manual check) a Notification and prompt 1 appear, showing the delta size. Accept. Use the app during the download. Prompt 2 appears. Accept. The app restarts on test.2 and the log shows a delta download and "The rebuilt package matches the signed content digest" with the number of deltas.
5. **Decline prompt 1.** Restore to test.1. Decline. Confirm nothing was downloaded (no `.partial`, nothing new in `packages/`). Confirm the prompt returns on next launch and after the next tick (shorten the interval with a test-only setting).
6. **Decline prompt 2.** Accept prompt 1, decline prompt 2. Quit and start again. The app is still test.1, nothing applied, and prompt 2 asks again.
7. **Kill the download halfway.** Accept prompt 1, then cut the network mid-download. After 120 s the state is FAILED and the app still works. Restore the network; the next tick asks prompt 1 again and the download completes. Repeat by quitting the app mid-download.
8. **Wrong hash on update.** Point the client at a local feed whose signed `releases.win.json` lists a wrong SHA256 for the delta. The update must fail before prompt 2 and the file must be gone. Then sign a `releases.win.json` with no `TetatetContentSha256`: the delta rebuild must be discarded, and the next offer must show the full size and download the full package.
9. **Startup never downloads.** Over all runs, the network log shows only `latest`, `releases.win.json` and `.sig` requests before the user accepts prompt 1.

AppImage (WSL Ubuntu-26.04):

10. Fresh install of test.1 AppImage from the test feed, run it from `~/Applications`.
11. Offline start, same as step 3. Finding (W4, 2026-10-31): after the network came back, the update icon showed the update but prompt 1 waited for the 15 min backoff tick. The renderer's gate check reset the failure count and never prompts, so `networkReturned()` had nothing to do. Fixed: when a gate check works after a network failure, ShellUpdater runs a tick right away. The tick checks the feed again, schedules the next check and asks prompt 1 by its usual rules (snooze, decline, the bad-signature retry). The gate check itself still never prompts. On the test channel `TETATET_UPDATE_INTERVAL_SECONDS` now caps the backoff and the 60 s bad-signature retry too, so this step runs in one interval.
12. Update through both prompts, same as step 4. The whole file downloads and its sha256 is checked.
13. Decline each prompt, same as steps 5 and 6, including the re-hash of the staged file at next launch.
14. Kill the download halfway, same as step 7.
15. Wrong hash: a signed `latest` with a wrong `files.appimage.sha256` must be refused before prompt 2.

deb: install a stable deb build, point nothing at test, and confirm the "new version" notice opens https://tetatet.app.br/download when the feed is newer.

Sizes to report in tetatet-deploy/log/W4.md:

- Stub exe size.
- test.1 Setup.exe size and full nupkg size.
- test.2 delta nupkg size, and bytes actually downloaded during step 4.
- AppImage size and bytes downloaded during step 12.
- Installed size on disk on Windows, including `packages/`.
- Download time for steps 4 and 12, with the VM's link speed.
- Bucket total after the test publishes and after the wipe.

## 8. Release and migration

1. Before W4: prune v1.0.0 from R2 (U3).
2. W3 spikes, then the work items, then W4 on the test channel.
3. Wipe `desktop/test/`.
4. Publish v1.2.0 to stable. It ships a full nupkg and no delta, because no earlier release was published as a nupkg. v1.2.1 is the first release with a real delta.
5. v1.1.0 installs see the existing "new version" notice, because `latest.version` goes up. The notice opens https://tetatet.app.br/download. They cannot update in place, and we accepted that.

Note for v1.1.0 users, for the download page and the release notes (pt-BR first):

> **Quem usa a versão 1.1.0 precisa reinstalar uma vez.** Baixe o instalador em https://tetatet.app.br/download e execute. Suas conversas e sua conta continuam iguais. A partir da 1.2.0, o tetatet avisa quando houver uma nova versão e pergunta antes de baixar e antes de instalar.
>
> **If you use version 1.1.0, reinstall once.** Download the installer from https://tetatet.app.br/download and run it. Your account and chats stay as they are. From 1.2.0 on, tetatet tells you when a new version is out and asks before downloading and before installing.

If spike W3-6 shows that Setup.exe does not upgrade a v1.1.0 install in place, the note adds "uninstall the old version first" for Windows. AppImage users replace the file by hand. deb users install the new package.

## 9. Owner decisions

Decided on 2026-10-31:

1. Approach B is approved, with a first Windows install of about 261 MB (estimate, fonts dropped) and AppImage updates of about 210 MB each (estimate, about 300 MB minus the fonts).
2. The CJK font dirs are dropped (P5). Spike W3-10 must still pass. If it fails, the fonts stay and the owner is told.
3. The portable zip is no longer published to R2. It stays on the GitHub Release. The win32 `latest` drops `files.zip`, and the download page links the zip on GitHub.
4. A declined prompt asks again after 24 h. The tray and the update icon can start the update sooner.

Still open:

5. Where the offline backup of the signing keys lives. Until it's decided, `tk1` goes in the deploy secrets and the `tk2` private key is written to a file for the owner to move offline.
6. Whether to raise the 4 GB bucket guard. The owner's limit for all tetatet-* buckets together is about 10 GB. With the zip off R2, the guard holds.
7. Later, outside this design: an OV code-signing certificate, since Azure Trusted Signing is not available in Brazil.
