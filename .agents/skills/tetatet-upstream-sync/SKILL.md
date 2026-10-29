---
name: tetatet-upstream-sync
description: Bring a new upstream Fluxer release into the Tetatet fork through a merge-commit PR, keeping our patches. Use when asked to update, sync or upgrade Fluxer.
---

# Syncing upstream

Upstream releases are tags `fluxer-release@<id>` on https://github.com/fluxerapp/fluxer. The current base is in `tetatet/UPSTREAM`. The cadence is monthly, plus security fixes.

1. Fetch and pick the target:
   ```bash
   git remote get-url upstream || git remote add upstream https://github.com/fluxerapp/fluxer.git
   git fetch upstream --tags
   git tag -l 'fluxer-release@*' --sort=-creatordate | head
   ```
2. Branch from `main` and merge the tag. Use a merge, not a rebase or a squash, so later syncs know what is already in:
   ```bash
   git switch -c sync/fluxer-release-<id> origin/main
   git merge --no-ff fluxer-release@<id> -m "feat(upstream): sync fluxer-release@<id>"
   ```
3. Resolve conflicts:
   - `.github/workflows/`: upstream workflows stay deleted (`git rm` any that come back). Ours are `ci.yaml`, `release-prepare.yaml`, `release.yaml`, `desktop.yaml`, `deploy.yaml` and `changelog.yaml`.
   - Files in `tetatet/PATCHES.md`: keep our change applied on top of upstream's new version. If upstream fixed the same thing, drop our patch and its line.
   - Everything else: take upstream.
4. Update `tetatet/UPSTREAM` to `fluxer-release@<id> <commit sha of that tag>` and commit.
5. Run the checks in `AGENTS.md` under Verify. Read upstream's release notes for database migrations and config changes, and list them in the PR body under "Migrations and config", because the deploy repo may need changes too.
6. Open the PR with title `feat(upstream): sync fluxer-release@<id>`.
7. The operator merges it with a merge commit, not a squash:
   ```bash
   gh pr merge <n> --merge --subject "feat(upstream): sync fluxer-release@<id> (#<n>)"
   ```
   That subject is what `release.py` reads, so the sync shows up as one changelog line and bumps minor.
