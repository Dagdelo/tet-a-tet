# Tetatet

Tetatet is a private, invite-only chat for a small group of friends, live at https://chat.tetatet.app.br. This repository is our fork of [Fluxer](https://github.com/fluxerapp/fluxer) (AGPL-3.0-or-later). Infrastructure (the VPS, Cloudflare, Neon, R2, `bin/fx`, runbooks) is not here. It lives on branch `fluxxer` of this repo and in the operator's WSL checkout `~/Projects/tetatet-deploy`. Never copy infrastructure files or secrets into `main`.

These instructions apply to every agent (Claude Code, Codex, OpenCode, Copilot) and to people. The full process is in [tetatet/docs/cicd.md](tetatet/docs/cicd.md). Skills in `.agents/skills/` walk through each task.

## Rules

1. **Never push to `main`.** Every change goes through a branch and a PR. The `main protection` ruleset enforces this. Do not disable it, bypass it, or ask to.
2. **Never force-push `main`, delete or move a `v*` tag, or edit a published release.** A bad release is fixed by the next release.
3. **PR titles are conventional commits** (`feat(app): ...`, `fix(api): ...`). PRs are squash-merged, so the title becomes the commit on `main` and drives the version and the changelog. Use `!` or a `BREAKING CHANGE:` footer for breaking changes.
4. **One merge method per kind of PR.** Squash for everything, except upstream syncs, which use a merge commit titled `feat(upstream): sync fluxer-release@<id>` (skill `tetatet-upstream-sync`).
5. **Keep the diff from upstream small.** Put Tetatet-only code in `fluxer_app/src/features/tetatet/`, `fluxer_app/src/features/theme/bundled/` or `tetatet/`. Server code that has to build inside its own package goes in a `tetatet/` folder of that package: `fluxer_api/src/api/tetatet/`, `fluxer_api/src/api/worker/tasks/tetatet/`, `packages/schema/src/domains/tetatet/` and `fluxer_media_proxy/src/server/routes/tetatet/`. When you must edit an upstream file, change as little as possible and add the change to [tetatet/PATCHES.md](tetatet/PATCHES.md).
6. **Deploys only through the pipeline.** The same image digest goes to UAT, then prod. No `docker`, `ssh` or `bin/fx` deploys by agents. Agents never start a prod deploy unless the operator asks for that exact version in the conversation.
7. **No secrets anywhere in the repo**: not in code, logs, PR text, issue text or workflow output. CI secrets live in GitHub Environments (`uat`, `prod`) or repo secrets.
8. **Run the checks before asking for review** (see Verify). CI runs `pr-title`, `changes`, `typecheck`, `test`, `lint`, `rust`, `gateway` and `tetatet` on every PR, and all of them must pass. `rust` and `gateway` only run when their paths change, and `typecheck` and `test` skip docs-only PRs; a skipped job counts as passed.
9. **Open PRs, don't merge them,** unless the operator asks you to merge.

## Branches

| Branch | Purpose |
|---|---|
| `main` | Trunk. Always releasable. Protected. |
| `feat/<topic>`, `fix/<topic>`, `chore/<topic>`, `ci/<topic>`, `docs/<topic>` | One short-lived branch per PR, deleted after merge |
| `sync/fluxer-release-<id>` | One upstream sync |
| `release/next` | Owned by `release-prepare.yaml`. Never edit it by hand |
| `fluxxer` | The deploy repo (unrelated history). Not merged into `main` |
| `archive/*` | Frozen history of the project this repo used to hold. Read-only |

## Environments

| Environment | Where | Gets |
|---|---|---|
| dev | The operator's WSL machine | Any branch |
| uat | https://uat.tetatet.app.br on the VPS, behind Cloudflare Access, with its own data | Every release, automatically |
| prod | https://chat.tetatet.app.br | A release the operator deploys by hand after checking UAT |

## Releases

Versions are SemVer tags `vX.Y.Z`, computed from first-parent commits on `main` since the last tag: a breaking change bumps major, `feat` and upstream syncs bump minor, `fix`, `perf` and `revert` bump patch. `docs`, `ci`, `chore`, `refactor`, `test` and `build` don't trigger a release.

1. After every merge, `release-prepare.yaml` opens or updates the PR `chore(release): vX.Y.Z` (`tetatet/VERSION` and `CHANGELOG.md`).
2. The operator merges it. `release.yaml` builds the image once, pushes `ghcr.io/dagdelo/tetatet-app-proxy:vX.Y.Z` with a BuildKit provenance record, tags `vX.Y.Z`, publishes the GitHub Release and deploys to UAT.
3. The operator checks UAT, then runs `gh workflow run deploy.yaml -f environment=prod -f version=vX.Y.Z`. Rollback is the same command with the previous version.
4. When prod reports success, `changelog.yaml` publishes the notes to https://tetatet.app.br/changelog.

## Verify

```bash
corepack pnpm install --frozen-lockfile        # if corepack fails, run node ~/.cache/node/corepack/pnpm/<version>/bin/pnpm.cjs
pnpm -C fluxer_app typecheck                   # needs Rust 1.98.1 with wasm32-unknown-unknown; CI has it
pnpm exec biome ci .                           # the lint job also runs eslint and two fluxer_app/config checks
pnpm -C fluxer_app test                        # vitest, e.g. the built-in theme tests
python3 -m unittest discover -s tetatet/scripts -p 'test_*.py'
python3 tetatet/scripts/release.py plan        # what the next release would contain
```

Without Rust 1.98.1, `pnpm -C fluxer_app typecheck` fails in the wasm codegen. Run the other codegen steps and `pnpm -C fluxer_app typecheck:only`, then report the wasm errors as expected rather than hiding them.

The `rust` job (cargo-deny, `cargo fmt`, `cargo test` with source-built FFmpeg) and the `gateway` job (Erlang format, compile, dialyzer) need Rust 1.98.1 and OTP 28. If you can't run them locally, say so in the PR and let CI run them.

## Skills

| Skill | Use it when |
|---|---|
| `tetatet-change` | Making any code or config change |
| `tetatet-release` | Cutting, checking or explaining a release |
| `tetatet-deploy` | Deploying to UAT or prod, or rolling back |
| `tetatet-upstream-sync` | Bringing in a new Fluxer release |
