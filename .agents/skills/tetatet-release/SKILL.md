---
name: tetatet-release
description: Cut or inspect a Tetatet release (SemVer tag, GitHub Release, changelog, UAT deploy). Use when asked to release, to explain what the next release contains, or to debug the release workflows.
---

# Releasing

Releases are automatic up to UAT. The operator decides when to merge a release and when it goes to prod.

## See what the next release contains

```bash
git fetch origin --tags && git switch --detach origin/main
python3 tetatet/scripts/release.py plan | jq .
gh pr list --head release/next --state open
```

## Cut a release

1. `release-prepare.yaml` keeps the PR `chore(release): vX.Y.Z` up to date after each merge. To refresh it by hand, run `gh workflow run release-prepare.yaml`.
2. Read the PR's changelog section. Wrong entries come from wrong PR titles. Fix them by editing nothing in `release/next`: the next merge to `main` regenerates it, or say what is wrong in the PR.
3. The operator merges the release PR (`gh pr merge <n> --squash`) once its checks pass. They run because `release-prepare` uses the `RELEASE_TOKEN` secret. If the PR shows no checks, the secret is missing: close and reopen the PR to start them (`tetatet/docs/cicd.md`, Release token).
4. `release.yaml` builds the image, tags `vX.Y.Z`, publishes the GitHub Release and deploys to UAT. Watch it with `gh run watch $(gh run list -w release -L1 --json databaseId -q '.[0].databaseId')`.
5. Continue with the `tetatet-deploy` skill for prod.

## Rules

- Never create or move `v*` tags by hand, and never edit `CHANGELOG.md` or `tetatet/VERSION` outside the release PR.
- A failed `release.yaml` run doesn't create the tag. Fix the cause in a normal PR. `release-prepare` then reopens the same version.
- The image is built once per release. Prod gets the UAT digest, never a rebuild.
