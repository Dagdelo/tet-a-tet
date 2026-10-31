# CI/CD for Tetatet

This repo follows trunk-based development. Short-lived branches merge into `main` through PRs, and every release builds one image that is promoted unchanged from UAT to prod. Environments are deployment targets, not branches.

## Flow

```
feat/x ──PR──> main ──> release-prepare opens "chore(release): vX.Y.Z"
                          │ operator merges
                          v
                       release.yaml: build image once ─> tag vX.Y.Z ─> GitHub Release ─> deploy UAT
                          │ operator checks UAT
                          v
                       deploy.yaml (manual, prod) ─> VPS applies digest ─> changelog.yaml ─> tetatet.app.br/changelog
```

## Workflows

| File | Trigger | Does |
|---|---|---|
| `ci.yaml` | PR to `main` | `pr-title` (conventional commit), `changes`, `typecheck`, `test`, `lint`, `rust`, `gateway`, `tetatet`. All are required checks; see [CI jobs](#ci-jobs) |
| `release-prepare.yaml` | Push to `main`, manual | Runs `tetatet/scripts/release.py`, keeps the release PR on `release/next` up to date |
| `release.yaml` | Push to `main` that changes `tetatet/VERSION` (the merged release PR) | Builds `ghcr.io/dagdelo/tetatet-app-proxy:vX.Y.Z` (amd64) with a BuildKit provenance record, creates the tag and GitHub Release, attaches the source archive, calls `desktop.yaml` and `deploy.yaml` for UAT |
| `desktop.yaml` | Called by `release.yaml` after the GitHub Release exists; or run by hand against a draft release | Builds the desktop apps (Linux x64 AppImage and deb, Windows x64 unsigned Setup.exe and portable ZIP, Velopack packages) and calls `installer.yaml` for the stub installer of its channel. Checks their architecture and that they boot, and attaches them with `SHA256SUMS` and `desktop.json` to the release. `bin/publish-desktop` in the deploy repo then copies them to pkgs.tetatet.app.br and signs the feeds |
| `installer.yaml` | PR to `main` that changes `tetatet/installer/` or the workflow; manual; called by `desktop.yaml` | Tests the Windows stub installer on Linux, then builds it on Windows with a 3 MB size check and uploads it as an artifact (`installer-stable` with `tetatet-setup.exe`, `installer-test` with `tetatet-test-setup.exe`). PRs and manual runs build both channels; `desktop.yaml` passes `channel` and gets only its own |
| `deploy.yaml` | Called by `release.yaml` for UAT; manual for prod and rollbacks | Resolves the release digest and records a GitHub deployment (task `tetatet-vps`) for the VPS to apply |
| `changelog.yaml` | A successful prod deployment status | Sends the release notes to the site Worker: `tetatet/release-notes/<version>.md` from `main` when it exists (pt-BR, for people), otherwise the `CHANGELOG.md` section |

## CI jobs

| Job | Runs | Does |
|---|---|---|
| `pr-title` | Always | Checks the title is a conventional commit |
| `typecheck` | Unless the PR only touches docs | `pnpm -r typecheck` after codegen, including the wasm build |
| `test` | Unless the PR only touches docs | Every workspace package's `test` script (vitest), then the `fluxer_api` tests. Includes `fluxer_app`'s theme tests |
| `lint` | Always | `biome ci .`, eslint, the `data-flx` check and the self-host env check |
| `tetatet` | Always | `python3 -m unittest` over `tetatet/scripts/test_*.py` (the release script) |
| `rust` | Rust sources, `Cargo.*`, `deny.toml`, the Rust crates' directories, `packages/fonts/` or `ci.yaml` change | cargo-deny (licenses, bans, sources, advisories in every `Cargo.lock`), `cargo fmt --check`, `cargo test --workspace --exclude fluxer-ci` against source-built FFmpeg and libheif. Upstream also ran clippy; we don't. `fluxer-ci` (`tools/ci`) is left out because its tests read upstream workflows we deleted |
| `gateway` | `fluxer_gateway/`, `tools/ci/src/gateway.rs` or `ci.yaml` change | Erlang format check, compile, dialyzer |

A job skipped by its `if:` counts as passed for the ruleset. The workflow only runs on PRs, so its caches are scoped to one PR: the first `rust` run of each PR builds FFmpeg and the workspace from scratch.

`rust` checks advisories against the live RustSec database, so a new advisory can fail it on a PR that didn't touch the affected crate. Fix it by updating the crate or, if it doesn't apply, adding it to `deny.toml` with a reason.

## Versioning

`tetatet/scripts/release.py` reads first-parent commits on `main` since the last `v*` tag. Squash-merged PRs and upstream sync merge commits are first-parent; upstream's own commits are not, so they never flood the changelog.

| Commit | Bump |
|---|---|
| `type!:` or `BREAKING CHANGE:` footer | major |
| `feat`, `feat(upstream)` | minor |
| `fix`, `perf`, `revert` | patch |
| `docs`, `ci`, `chore`, `refactor`, `test`, `build` | none |

Fluxer's own build version (CalVer `YYYY.MDD.MICRO`) is still set inside the image, because the app's update prompt compares it. Each GitHub Release lists both.

## Release token

GitHub starts no workflows for pushes or PRs made with `GITHUB_TOKEN`. So that `ci.yaml` runs on the release PR, `release-prepare.yaml` pushes `release/next` and opens or edits the PR with the repo secret `RELEASE_TOKEN` when it is set, and falls back to `GITHUB_TOKEN` when it is not. The checkout keeps `persist-credentials: false`; `gh auth setup-git` hands the token to `git push` through gh's credential helper, so it never sits in `.git/config` or in argv.

`RELEASE_TOKEN` is a fine-grained personal access token:

- Resource owner `Dagdelo`, repository access only `Dagdelo/tet-a-tet`.
- Repository permissions: Contents read and write, Pull requests read and write. Metadata read is added automatically. Nothing else.
- Expiry 1 year. Put the date in your calendar.

Create it at https://github.com/settings/personal-access-tokens/new and store it without echoing it:

```bash
gh secret set RELEASE_TOKEN -R Dagdelo/tet-a-tet   # prompts for the value
```

To rotate it, make a new token, run the same command, then delete the old token.

Fallback, while the secret is missing: the release PR shows no checks. Close and reopen it from your own account (`gh pr close <n> && gh pr reopen <n>`); the `reopened` event starts `ci.yaml`. A set but expired or revoked token fails the push step instead. Rotate it, or delete the secret (`gh secret delete RELEASE_TOKEN -R Dagdelo/tet-a-tet`) to go back to the fallback, then rerun `gh workflow run release-prepare.yaml`.

## Environments and the deploy agent

GitHub Environments `uat` and `prod` only allow deployments from `main`. The account's plan has no required reviewers on private repos, so the gate for prod is that only the operator starts `deploy.yaml` for it.

CI never connects to the VPS. `deploy.yaml` creates a GitHub deployment whose payload holds the image, digest and version. The VPS applies it in one of two ways:

- **Manual (now):** the operator runs `bin/deploy <env> <deployment id>` in the deploy repo. It pulls by digest, switches the stack, checks health, and sets the deployment status.
- **Agent (later, environment variable `DEPLOY_AGENT=on`):** a timer on the VPS polls for queued `tetatet-vps` deployments with a fine-grained token (deployments read/write, packages read), applies them the same way, and reports back. `deploy.yaml` waits for the result.

## Desktop apps

`desktop.yaml` builds the apps from the release commit with the Fluxer build version of the image, so the app's version is the CalVer the feed compares. The renderer is bundled (no module feed), and the apps never update themselves: they read `https://pkgs.tetatet.app.br/desktop/stable/<platform>/<arch>/latest` and send the user to https://tetatet.app.br/download. Builds are unsigned; macOS is held until someone can test it on a real Mac.

Friends can't download from this private repo. After a release, the operator runs `bin/publish-desktop vX.Y.Z` in the deploy repo (WSL). It downloads the release files, checks them against `SHA256SUMS`, uploads them to the R2 bucket `tetatet-releases` behind `pkgs.tetatet.app.br` and then moves the `latest` selectors. `--withdraw vX.Y.Z` points the selectors back at the previous release. The download page reads `latest` and lists each file with its size and SHA-256.

The upload job never replaces files already on a release: builds are not reproducible, and R2 may already hold the first build. To rebuild, delete the release's desktop files on purpose first. Build artifacts are kept for one day.

To test a change to `desktop.yaml` before a release, create a draft release (a draft makes no tag), then run the workflow by hand from the branch: `gh release create v0.0.0-test --draft --target <branch> --title test --notes test`, then `gh workflow run desktop.yaml --ref <branch> -f version=v0.0.0-test -f build_version=<YYYY.MDD.MICRO>`. A manual run refuses to upload to a published release. Delete the draft and the run's artifacts afterwards: a run costs about 140 billed Actions minutes and leaves about 1.8 GB of artifacts for a day.

## Source archive

The apps and the image are AGPL-3.0 object code, and this repo is private, so each release carries its Corresponding Source (D19 in the deploy repo). The `source` job in `release.yaml` runs `tetatet/scripts/source-archive.sh`, which writes `tetatet-source-vX.Y.Z.tar.gz` (`git archive` of every tracked file at the release commit, under `tetatet-source-vX.Y.Z/`, about 170 MB) and `tetatet-source-vX.Y.Z.tar.gz.sha256`, and attaches both to the GitHub Release. Like the desktop files, it never replaces an archive already on a release. `desktop.yaml`'s upload check ignores `tetatet-source-*` files.

After a release, the operator runs `bin/publish-desktop --source vX.Y.Z` in the deploy repo, which copies the archive to `https://pkgs.tetatet.app.br/source/vX.Y.Z/` and adds it to `source/index.json`. https://tetatet.app.br/about#codigo-fonte lists every archive with its SHA-256, and the desktop Help menu's source item opens that page. `bin/publish-desktop vX.Y.Z` refuses to publish desktop apps whose source archive is not on pkgs yet.

For a release made before the `source` job existed, build the archive from its tag with the same script and attach it by hand: `tetatet/scripts/source-archive.sh vX.Y.Z vX.Y.Z <dir>`, then `gh release upload vX.Y.Z <dir>/tetatet-source-vX.Y.Z.tar.gz <dir>/tetatet-source-vX.Y.Z.tar.gz.sha256` (no `--clobber`). v1.0.0 was handled this way.

The icons come from `tetatet/branding/` through `tetatet/scripts/desktop-icons.py` (needs `rsvg-convert`). Rerun it after changing the brand files or after a sync that touches `fluxer_desktop/build_resources/icons-stable/`.

## UAT

`uat.tetatet.app.br` runs a second, smaller stack on the same VPS, with its own memory limit, Postgres and media bucket, behind Cloudflare Access. Voice is off there. The setup is in the deploy repo (branch `fluxxer`).

## Runners

Jobs run on the owner's PC when these repository variables are set, and on GitHub's runners when they are not:

| Variable | Value | Used by |
|---|---|---|
| `TT_RUNNER_LINUX` | `["self-hosted","linux","tetatet"]` | every Linux job except the desktop build |
| `TT_RUNNER_LINUX_JAMMY` | `["self-hosted","linux","tetatet-jammy"]` | the desktop Linux build, which needs Ubuntu 22.04 (glibc 2.35 floor) |
| `TT_RUNNER_WINDOWS` | `["self-hosted","windows","tetatet"]` | the desktop Windows build and the stub installer |

To go back to GitHub's runners, delete the variable. Nothing else changes.

The Linux runners are Docker containers on Docker Desktop (`~/Projects/tetatet-runners` in WSL, `bash register.sh`). Each has its own Docker-in-Docker engine, so jobs never see Docker Desktop's images or containers. They restart with Docker Desktop at sign-in. The Windows runner is a service running as NETWORK SERVICE that starts at boot (`C:\Users\Henrique\Projects\tetatet-runners-windows\install-windows-runner.ps1`, run once from an elevated PowerShell). All of them connect out to GitHub; nothing on the PC accepts connections.

The disk cleanup steps (`Free runner disk`) delete system folders and prune every Docker image, so they run only when `runner.environment` is `github-hosted`.

## Repo settings this relies on

- Ruleset `main protection`: no deletion, no force-push, PR required, squash or merge commits only, required checks `pr-title`, `changes`, `typecheck`, `test`, `lint`, `rust`, `gateway`, `tetatet`. Release PRs pass the same checks as any other PR once `RELEASE_TOKEN` is set (see [Release token](#release-token)).
- Actions may create PRs (for `release-prepare.yaml`).
- Repo secret `RELEASE_TOKEN`, the fine-grained token `release-prepare.yaml` pushes and opens the release PR with.
- Repo secret `SITE_CHANGELOG_TOKEN`, the bearer token for `POST https://tetatet.app.br/api/changelog`.
