---
paths:
  - ".github/**"
---

# GitHub Actions in this repo

- Pin every third-party action to a full commit SHA, with the version in a comment if it helps. Never use a branch or a bare tag.
- Default to `permissions: contents: read` at the top and grant more per job, only what that job needs.
- Never use `pull_request_target`, and never run untrusted PR code with secrets.
- Pass secrets and `${{ }}` values into `run:` through `env:`, never inline in the script, which is a shell injection risk with PR titles and branch names. Send tokens to curl with `--config <(printf ...)`, never in argv.
- Secrets that can change prod live in the `prod` environment. The site changelog token is a repo secret because `changelog.yaml` runs on tag refs, which the environment's `main`-only policy refuses.
- The job names `pr-title`, `changes`, `typecheck`, `test`, `lint`, `rust`, `gateway` and `tetatet` in `ci.yaml` are required checks in the `main protection` ruleset. Don't rename them without updating the ruleset in the same change. Gate slow jobs with an output of the `changes` job; a skipped job counts as passed, a job that never starts does not.
- Upstream workflows stay deleted. Don't restore them. They need fluxerapp secrets and spend this private repo's Actions minutes. The `lint`, `rust` and `gateway` jobs in `ci.yaml` are copied from upstream's `tests.yaml`; when upstream changes those jobs, port the change by hand.
- Events made with `GITHUB_TOKEN` start no workflows. `release-prepare.yaml` pushes `release/next` and opens the release PR with `secrets.RELEASE_TOKEN || github.token` so `ci.yaml` runs on it. `RELEASE_TOKEN` is a fine-grained PAT owned by `Dagdelo`, repository access only `Dagdelo/tet-a-tet`, Contents and Pull requests read/write, 1-year expiry, stored with `gh secret set RELEASE_TOKEN -R Dagdelo/tet-a-tet`. Without it, close and reopen the release PR to start CI. Keep `persist-credentials: false` on the checkout and let `gh auth setup-git` supply the token to `git push`.
- Images are built only in `release.yaml`, once per release. `deploy.yaml` deploys by digest and must never build.
- Nothing in CI may hold SSH keys or credentials for the VPS. Deploys go through GitHub deployments that the VPS pulls.
- GitHub artifact attestations (`actions/attest-build-provenance`) are unavailable for private repos owned by a personal account. The provenance record comes from BuildKit (`provenance: mode=min`) instead.
