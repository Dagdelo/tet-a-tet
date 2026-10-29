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
| `release.yaml` | Push to `main` that changes `tetatet/VERSION` (the merged release PR) | Builds `ghcr.io/dagdelo/tetatet-app-proxy:vX.Y.Z` (amd64) with a BuildKit provenance record, creates the tag and GitHub Release, calls `deploy.yaml` for UAT |
| `deploy.yaml` | Called by `release.yaml` for UAT; manual for prod and rollbacks | Resolves the release digest and records a GitHub deployment (task `tetatet-vps`) for the VPS to apply |
| `changelog.yaml` | A successful prod deployment status | Sends the release notes to the site Worker |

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

## Environments and the deploy agent

GitHub Environments `uat` and `prod` only allow deployments from `main`. The account's plan has no required reviewers on private repos, so the gate for prod is that only the operator starts `deploy.yaml` for it.

CI never connects to the VPS. `deploy.yaml` creates a GitHub deployment whose payload holds the image, digest and version. The VPS applies it in one of two ways:

- **Manual (now):** the operator runs `bin/deploy <env> <deployment id>` in the deploy repo. It pulls by digest, switches the stack, checks health, and sets the deployment status.
- **Agent (later, environment variable `DEPLOY_AGENT=on`):** a timer on the VPS polls for queued `tetatet-vps` deployments with a fine-grained token (deployments read/write, packages read), applies them the same way, and reports back. `deploy.yaml` waits for the result.

## UAT

`uat.tetatet.app.br` runs a second, smaller stack on the same VPS, with its own memory limit, Postgres and media bucket, behind Cloudflare Access. Voice is off there. The setup is in the deploy repo (branch `fluxxer`).

## Repo settings this relies on

- Ruleset `main protection`: no deletion, no force-push, PR required, squash or merge commits only, required checks `pr-title`, `changes`, `typecheck`, `test`, `lint`, `rust`, `gateway`, `tetatet`. The admin bypass is used for release PRs, which `GITHUB_TOKEN` opens, so CI doesn't run on them.
- Actions may create PRs (for `release-prepare.yaml`).
- Repo secret `SITE_CHANGELOG_TOKEN`, the bearer token for `POST https://tetatet.app.br/api/changelog`.
