# Deployment runbook: soundboard (#224)

Repo `Dagdelo/tet-a-tet`. Written 2026-11-04 against the five slice PRs as they stood after their final reviews. Follow it top to bottom. Every step says what to do, what you should see, and where the step comes from, so you can check it against the source.

**Citations.** `[S1 5.3.4]` means `plan-slice1.md`, section 5.3, step 4. S2 to S5 are `plan-slice2.md` to `plan-slice5.md`. `[D 6.1]` is `design.md` section 6.1. `[I]` is `issue.md`. `[A]` is `AGENTS.md` and `[CICD]` is `tetatet/docs/cicd.md` in the repo. `[FR1]` to `[FR5]` are `reviews/final-s1-dispositions.md` to `reviews/final-s5-dispositions.md`. `[DEPLOY]` means the deploy repo `~/Projects/tetatet-deploy` (branch `fluxxer`). `[CODE]` means code on branch `feat/224-soundboard-s5`, which holds all five slices, as fetched on 2026-11-04. The plan and review files are the #224 working notes kept outside this repo; ask the developers for them. Host names, paths on the VPS and other infrastructure details live only in the deploy repo [A], so this copy points there instead of repeating them.

**Unconfirmed.** Anything marked "Unconfirmed" was found in neither the plans, the code nor the deploy repo. Each one comes with an operator check. The appendix lists every item from the first draft with how it was resolved.

**Stop rule.** If a step's result differs from what it says you should see, stop. Don't improvise a fix. Write down what you saw and hand it to the developers.

**Read sections 2.3 and 2.4 first.** The release pipeline ships only the web app, and most of the soundboard is server code. Section 2.4 builds and applies the fork's server images by hand, in the same window as the web app, until the pipeline does it.

---

## 1. What ships

All of it sits behind the instance limit toggle `feature_tetatet_soundboard`, which stays off by default in code [FR2 1-2, CODE `packages/limits/src/LimitDefaults.ts:56`]. With the fork's server running, users see no soundboard until you turn it on (section 5.4), apart from the "Use soundboard" permission in role and channel settings, which shows from the deploy on (section 5.3).

| Slice | PR | Base | What a user sees |
|---|---|---|---|
| 1 | #272 | `main` | A soundboard button in DM and group DM calls, next to the watch party button, also opened with Ctrl+Shift+B. An editor that trims, sets gain from -12 to +12 dB and saves a short clip, up to 100 personal sounds. Clicking a sound plays it for everyone in the call who isn't deafened and hasn't blocked the sender, the sender included. A toast names the sender. Rate limits: 10 plays a minute per user, 30 a minute per DM call [S1 1, 5.3]. |
| 2 | #277 | #272's branch | The same in community voice channels. A new permission "Use soundboard" (bit 42) under "Audio & video" in role and channel settings, on by default, and given once to @everyone in every existing community. Server mute, suppress, timeout and self-deafen block playing. A 3 s per-member cooldown and a channel limit of 30 plays a minute [S2 1]. |
| 3 | #283 | #277's branch | Up to 100 community sounds, uploaded from a new "Soundboard" tab in community settings. Managers flag up to 16 as defaults, which every member sees in that community's calls. A policy form: cooldown 0 to 60 s, channel limit 1 to 30 a minute, personal sounds on or off. Six new audit log actions [S3 1, 2.1]. |
| 4 | #288 | #283's branch | Favorites of community sounds (up to 100), which also play in DM calls and in other communities that allow it. A toggle "Allow sounds from other communities". Moderators block one sound in their community. 10 pins, a trending section, a soundboard volume slider that syncs across devices, and a local "mute this sound" [S4 1]. |
| 5 | #293 | #288's branch | "Report a sound you heard" in the picker and "Report sound" on a sound's menu. The report is a user report on the uploader with the clip copied as evidence. Deleting an account now deletes its personal sounds [S5 1]. |

Also in the merge set: #279, `chore(deps): move async-executor off the yanked 1.14.0`, base `main`, CI green. It merges first (section 3).

The CI preview PR (draft, closed after the run) builds the whole stack on top of `main` so every CI job runs once against the combined code. It is not merged. Its result is evidence for section 3, not a step.

### 1.1 Changes from the final reviews

These landed after the plans froze. The UAT steps in section 5 check each one.

- **Slice 3, quota release markers** [FR3 2]. A replayed sound deletion releases each quota scope once, through a per-sound marker `{sb:q:<scope>}:r:<sound_id>`. The marker has no TTL. The nightly retention purge deletes it with `clearQuotaRelease` just before it deletes the sound rows [CODE `SweepSoundboardObjects.ts:111`].
- **Slice 3, picker keyed to the current call** [FR3 1, 3]. The picker keeps defaults per channel, so after a switch from community A to B it never shows A's defaults. Defaults also render while the personal library is still loading or has failed.
- **Slice 3, guild lifecycle keys** [FR3 4]. `sb:guild:lock:<guild_id>` (10 s lock) and `sb:guild:purging:<guild_id>` (7 days). An upload into a community that is being deleted returns 404 `SOUNDBOARD_UNKNOWN_GUILD` [CODE `SoundboardKeys.ts:14-15`].
- **Slice 4, stored pins pass through `setPins`** [FR4 4]. A pin already stored and not stale is accepted unchanged at any index, so a user can reorder pins after a pinned default was unflagged. A new pin still goes through the per-kind rule.
- **Slice 4, reset and session guards** [FR4 1, 2]. Logging out drops in-flight soundboard requests, so the next account never sees the previous account's sounds, favorites, pins or volume. The blocks list in community settings is bound to one community, and a stale response never overwrites a newer block or unblock.
- **Slice 5, account deletion (T8)**. Account deletion first writes a durable settle row (`tetatet_soundboard_account_settle`, `settle_after` one hour out), then deletes every personal sound, the user's quota scopes, favorites, settings and revision key [CODE `SoundboardAccountDeletion.ts:35-90`]. If any sound fails, it logs `Soundboard account deletion left unfinished sounds` and throws before the user row is anonymized, so the account deletion job fails and is retried [CODE `UserDeletionService.ts:488`]. The nightly sweep's settle pass runs the cleanup again for every settle row and removes the row only once a run starts after `settle_after`. Failures log `Soundboard account settle failed` with `attempts` and retry every night [CODE `SoundboardAccountDeletion.ts:102-135`].
- **Slice 5, evidence-delete retries** [FR5 1]. When the prune can't delete a report's clip from the reports bucket, it keeps the side row and the pin, counts `reportRowErrors`, and tries again the next night. Before, the row was dropped and the clip stayed for good.

**Plan amendments, accepted.** The owner accepted both amendments the fixers proposed: Slice 3 finding 4 (the keys, `RELEASE_ONCE` and `clearQuotaRelease` above, recorded in plan 2.4, 2.7, 2.11, T1 checks and the section 6 rollback note) and Slice 4 finding 4 (`setPins` reads the stored pins and lets a stored, non-stale ref pass, plan 2.8). This runbook treats both as part of the plans.

### 1.2 #266 and the screen-share checks

#266 (`feat(desktop): hide tetatet from screen capture`) is merged to `main`. It adds a desktop setting, off by default, that excludes tetatet's windows from screen capture on Windows 19041+ and macOS, and removes tetatet's own windows from its screen-share picker while it is on [#266 body]. It changes what a capture shows, not what it hears. The soundboard recapture risk is about system audio [D 4, `tetatet/docs/soundboard-screen-share.md`], so #266 removes no row from the matrix and adds no fix. Two effects on section 5.12:
- Run every row with "Hide tetatet from screen capture" off, its default, and record the setting in the row.
- With the setting on, a "window" row can't pick the tetatet window at all. If you run a row that way, share a different window and say so.

---

## 2. Before you start

### 2.1 Prerequisites

1. **GitHub CLI** signed in with rights to merge PRs and run workflows on `Dagdelo/tet-a-tet`. Check: `gh auth status`.
2. **Deploy repo** checked out in WSL at `~/Projects/tetatet-deploy`, so you can run `bin/deploy <env> <deployment id>` [CICD "Environments and the deploy agent", DEPLOY `bin/deploy`].
3. **VPS shell access** for logs and KV. The host and each stack's folder on it are in the deploy repo (`scripts/uat-lib.sh`, `runbook-v2.md`); below, `<uat dir>` and `<prod dir>` stand for those folders. Forms that the deploy repo's own scripts use [DEPLOY `scripts/uat-voice.sh:113,132`, `scripts/e4-t8-t10.sh:34`, `runbook-v2.md:1793`]:
   - UAT logs: `cd <uat dir> && FX_STACK=uat bin/fx logs --no-log-prefix --since 2h api`
   - Prod logs: `<prod dir>/bin/fx logs --no-log-prefix --since 2h api`
   - Valkey: `bin/fx exec -T valkey valkey-cli <command>` from the same folder, with `FX_STACK=uat` for UAT. Valkey has no password: the stack connects to `redis://valkey:6379/0` and its healthcheck runs a bare `valkey-cli ping` [DEPLOY `compose/x/docker-compose.yml:61,351`].
   - The UAT copy of `bin/fx` refuses to run without `FX_STACK=uat`, so it can't act on prod by mistake [DEPLOY `bin/fx` header].
   - **There is no `worker` container.** Both stacks run the worker inside `api` (`FLUXER_API_EMBEDDED_WORKER=true`, `FLUXER_WORKER_REPLICAS=0`) [DEPLOY `bin/settings.env`, `uat/settings.env`, `runbook-v2.md:1396`]. Every "worker log" line in this runbook is in the `api` log, and restarting the worker means `bin/fx restart api`, as E4 did [DEPLOY `log/E4.md:138`]. That restart drops API requests and gateway-dispatched work for the seconds it takes.
   - Every `bin/fx` command other than `check` and `config` takes the stack's lock [DEPLOY `bin/fx` dispatch]. Don't leave a `logs -f` running: it holds the lock and blocks `bin/deploy`. Use `--since`.
4. **Fluxer admin** access with `instance:limit_config:update` for UAT and prod. The pages are `https://uat.tetatet.app.br/admin/limit-config` and `https://chat.tetatet.app.br/admin/limit-config`: the admin service mounts at the public origin plus `FLUXER_ADMIN_BASE_PATH`, which defaults to `/admin` and isn't overridden [DEPLOY `compose/x/docker-compose.yml:53,276`; CODE `fluxer_admin/src/routes/limit_config_actions.rs:73`]. The "Soundboard (Tetatet)" toggle appears once the fork's API runs; the upstream admin renders the keys the API returns (2.4).
5. **UAT network access.** UAT has no Cloudflare Access. A Cloudflare WAF rule blocks every address except the operator's current IPv4 [DEPLOY `decisions.md` D20 "Access", `bin/uat-waf.sh`]. `AGENTS.md` and `cicd.md` still say "Cloudflare Access", which is out of date. Every tester in section 5 needs their address in that rule:
   - From the deploy repo, `bin/uat-waf.sh <ip> <ip> ...` rewrites the rule to exactly those addresses. Include your own. Mobile testers on cellular data change address often; put them on Wi-Fi with a known address.
   - After the session, `bin/uat-waf.sh` with no arguments puts the rule back to your WSL address only.
   - Curl steps need no Access headers. They need only `Authorization: <user token>`, with no `Bearer` prefix [DEPLOY `scripts/uat-lib.sh:45`].
6. **Test accounts on UAT.** Collect these before section 5. One person can hold several roles.
   - Slice 1: A on desktop Chromium, B on web Firefox, a third account for a group DM [S1 5.3].
   - Slice 2: community G that exists before the release, voice channel V, members A, B and C (C on mobile web) [S2 5.3].
   - Slice 3: in a community, O the owner, C with only `CREATE_EXPRESSIONS`, M with only `MANAGE_EXPRESSIONS`, S with only `MANAGE_GUILD`, P a plain member on mobile web who is also in a second community G2 [S3 5.3].
   - Slice 4: S in communities A and B, on the desktop app and on web Firefox at once; L in B only, on mobile web; M with only `MANAGE_EXPRESSIONS` in B; O owning B; D and E, friends of S [S4 5.3].
   - Slice 5: an admin account with access to the admin report pages, a throwaway account you can delete, and N, an account outside community G [S5 5.3].
7. **25-person latency run** (required, section 5.11) [S1 5.3.7.4, T11]:
   - 23 more UAT accounts, all in one group DM with A and B (a group DM holds up to 50).
   - Their 23 user tokens in a file outside the repo, one per line. Never commit or paste it [A rule 7].
   - The harness refuses to start without `SB_ACCESS_CLIENT_ID` and `SB_ACCESS_CLIENT_SECRET` and sends them as `CF-Access-*` headers [CODE `tetatet/scripts/soundboard-latency/harness.mjs:67-92`]. UAT has no Access application (item 5), so set both to a placeholder such as `unused` and run the harness from the machine whose address the WAF rule allows.
   - Node 22 or later on that machine.
8. **Voice in UAT.** UAT has had its own LiveKit since 2026-10-29 (D29), without TURN. The verification that day showed `features.voice_enabled: true` and a successful room join [DEPLOY `log/UAT-voice.md`, `decisions.md` D29]. `cicd.md` still says voice is off in UAT; that line is out of date. Check before section 5: `https://uat.tetatet.app.br/.well-known/fluxer` shows `features.voice_enabled: true`, and two accounts can join a DM call. If not, sections 5.5 to 5.12 can't run. Stop and ask the owner.
9. **Docker Valkey suite.** CI has no Valkey service, so the Lua scripts are tested only against a throwaway local Valkey and on UAT [S1 T2, D 6.5 "Real Lua"]. Recorded runs today: Slice 3 only, 24 tests passing on its branch [FR3 4, "Checks after the fixes"], and #283's body doesn't mention it yet. #272 says the Valkey tests were skipped, and #277, #288 and #293 leave them to CI, which skips them. Before each slice PR merges, the developers run the suite on that branch and add the result to the PR body:
   ```
   docker run -d --rm --name sb-valkey-$$ -p 127.0.0.1:56379:6379 valkey/valkey:8.1 && trap 'docker rm -f sb-valkey-$$' EXIT
   SOUNDBOARD_TEST_VALKEY_URL=redis://127.0.0.1:56379 ~/bin/pnpm -C fluxer_api exec vitest run src/api/tetatet/soundboard/tests/SoundboardKvStoreValkey.test.ts
   ```
   [S1 T2 local checks]. Use `~/bin/pnpm`; `corepack pnpm` crashes on this Node 22 [FR3 "Checks after the fixes"].
10. **Observe before the release reaches UAT.** In community G's role settings on UAT, @everyone shows no "Use soundboard" permission. The label doesn't exist yet [S2 5.3.1]. Write down that you checked. This step can't be done after the deploy.

### 2.2 Owner decisions to get in writing

Get each answer before the step that needs it. Record it in the PR or release notes.

1. **Server images (2.4).** Who runs the build and push; a GHCR token with `write:packages` stored as `~/.config/secrets/ghcr-push.env` (it doesn't exist today); and whether the three new GHCR packages stay private with read access for the VPS pull token (the default here) or become public.
2. **One release or one per slice.** This runbook assumes one release that contains all five slices and #279, deployed to UAT once and checked with every slice's UAT list. Each plan was written as if its slice shipped on its own [S2 6.6, S3 6.5, S4 6.6, S5 6.7]. To ship per slice, merge the release PR after each slice's merge and run sections 4 to 7 for each. The one-off in section 6.5 step 3 applies only to per-slice shipping.
3. **Who gets the soundboard in prod, and when.** The flag is per instance rule, not per account. Rules filter by user traits or guild features [CODE `fluxer_admin/src/templates/pages/limit_config.rs:245-279`]. Turning it on in the default rule gives it to everyone, which has the same effect as T7's default-on change. Slice 2 gates default-on on three things [S2 4 "The T7 gate"]: the 25-person latency targets met or fixed, every screen-share row done or deferred with the owner's approval, and the prod backfill complete. This runbook applies the same gate to a default-rule enable in prod (section 7.4). That reading is mine, not the plan's; the owner confirms or rejects it. To limit the flag to test accounts, the owner also says which user trait to filter on (section 5.4 step 2 shows how to check what exists).
4. **Screen-share deferrals.** Each row of `tetatet/docs/soundboard-screen-share.md` that can't be run needs the owner's approval and a date, or it blocks enabling for everyone [S1 5.3.9]. macOS has no test machine today [CICD "Desktop apps"], so that row probably needs a deferral.
5. **Bot accounts and tokens** for section 5.11: who creates the 23 accounts and holds the token file [S1 5.3.7.4].
6. **NATS `max_payload`.** It must be at least 1 MiB (1,048,576) in UAT and prod, recorded in PR #277 [S2 6.7]. Both stacks generate their NATS config from `http_port` and the JetStream limits only, with no `max_payload` [DEPLOY `compose/x/docker-compose.yml:367-371`, image `nats:2.14-alpine`], so the server default of 1 MiB applies. Check the live value on each stack: `bin/fx exec -T nats wget -qO- http://127.0.0.1:8222/varz | grep max_payload` shows `1048576`. Record both values in #277.
7. **Role-save race.** Accept or reject the residual risk in section 10 item 5 [S2 T3 "Residual, accepted"].
8. **Slice 5 one-off scripts.** Section 6.5 and section 9.4 need one-off scripts against Postgres KV that don't exist yet [S5 6.6, 6.8]. Decide who writes them if they are needed.

### 2.3 The pipeline ships only the web app

`release.yaml` builds one image, `ghcr.io/dagdelo/tetatet-app-proxy`, from `fluxer_app_proxy/Dockerfile`. That image holds the web app bundle and the Rust app proxy, nothing else [CODE `.github/workflows/release.yaml:52-107`, `fluxer_app_proxy/Dockerfile`]. `bin/deploy` applies it with `fx app-image`, which replaces only the `app-proxy` service [DEPLOY `bin/deploy`, `bin/fx` `app_image`]. Every other service runs an upstream image pinned in `images.lock`: `api` and `worker` on `ghcr.io/fluxerapp/fluxer-api`, `gateway`, `media-proxy` and `admin` on their `ghcr.io/fluxerapp/*` images [DEPLOY `uat/images.lock`].

The soundboard is mostly server code: API routes and worker jobs (`fluxer_api`), the Erlang voice and permission changes (`fluxer_gateway`), the signed fetch route (`fluxer_media_proxy`), and the limit key and its metadata (`packages/limits`, `packages/constants`, compiled into the API). None of it reaches UAT or prod through the current pipeline. After a release, UAT would serve the new web app against the old API: the button stays hidden because no server sends the flag, `GET /tetatet/soundboard/@me` returns a plain 404 for an unknown route rather than `SOUNDBOARD_DISABLED`, and the backfill never runs.

What this means for the operator:
- A web-app-only release is not invisible. The soundboard button stays hidden while no server sends the flag, but the role and channel permission editors list "Use soundboard" unconditionally [CODE `fluxer_app/src/features/permissions/utils/PermissionUtils.ts:319-333,378-392`], and the upstream server's permission constants have no bit 42 [CODE `tet-a-tet/main:packages/constants/src/ChannelConstants.ts:180-210`]. What an upstream server does with a role save that carries bit 42 is unconfirmed. So web app and server must reach each stack together.
- Merging a release PR deploys the web app to UAT on its own: `release.yaml` calls `deploy.yaml` [CODE `.github/workflows/release.yaml:183-193`], and with `DEPLOY_AGENT=on` the VPS applies it unattended [CICD "Environments and the deploy agent"].
- `bin/deploy` marks the GitHub deployment successful right after it switches `app-proxy` [DEPLOY `bin/deploy:155-163`], and `changelog.yaml` publishes the public changelog on that status [CODE `.github/workflows/changelog.yaml:15-45`].
- `fx check` compares the rendered compose config with `images.lock` and doesn't look at running containers [DEPLOY `bin/fx:52-69`], so it can't prove a switch happened.

The lasting fix is issue #&lt;server-images issue&gt;, "ci(release): build and publish the fork's server images". Until it ships, section 2.4 is the procedure, and it is part of this runbook: sections 4 and 7.2 call it.

### 2.4 Interim procedure: the fork's server images

**What gets rebuilt.** Three images, from the same release tag as the web app:

| Service in `images.lock` | Dockerfile | Fork image |
|---|---|---|
| `api` and `worker` (same image) | `fluxer_api/Dockerfile` | `ghcr.io/dagdelo/tetatet-api` |
| `gateway` | `fluxer_gateway/Dockerfile` | `ghcr.io/dagdelo/tetatet-gateway` |
| `media-proxy` | `fluxer_media_proxy/Dockerfile` | `ghcr.io/dagdelo/tetatet-media-proxy` |

`admin` stays upstream. `fluxer_admin` has no fork change [`git diff --stat 7e30e95 <tag> -- fluxer_admin` is empty], and its limit page lists whatever keys and metadata the API returns [CODE `fluxer_admin/src/templates/pages/limit_config.rs:281-292`], so the fork API's `feature_tetatet_soundboard` metadata [CODE `packages/constants/src/LimitConfigMetadata.ts`] shows up in the upstream admin. Section 5.4 step 1 checks that the toggle is there.

**Version alignment** (was unconfirmed). Every upstream image the stacks pin was built from upstream commit `7e30e95` [DEPLOY `release/fluxer-release-2026.1027.212650.json`, `source_sha` of every component], and `tetatet/UPSTREAM` says `main` is synced to `fluxer-release@2026.1027.212650 7e30e95` [CODE]. Between `7e30e95` and both `main` and the CI preview branch, `fluxer_messages`, `fluxer_users`, `fluxer_push`, `fluxer_snowflakes`, `fluxer_gifs`, `fluxer_unfurl`, `fluxer_static`, `fluxer_common`, `fluxer_svc` and `fluxer_admin` have no changes, and `main` has none in `fluxer_api`, `fluxer_gateway`, `fluxer_media_proxy` or `packages` either. So the three rebuilt images differ from upstream only by the soundboard. Check it again for each release, against the tag, not your checkout:
```
cd ~/Projects/tetatet && git fetch tet-a-tet --tags
git show vX.Y.Z:tetatet/UPSTREAM
jq -r '.release_tag, ([.components[].source_sha] | unique[])' ~/Projects/tetatet-deploy/release/fluxer-release-<RELEASE>.json
git diff --stat <that source_sha> vX.Y.Z -- fluxer_messages fluxer_users fluxer_push fluxer_snowflakes fluxer_gifs fluxer_unfurl fluxer_static fluxer_common fluxer_svc fluxer_admin
```
`<RELEASE>` is the stack's `RELEASE` (today `2026.1027.212650`). The tag's `UPSTREAM` must name the same release tag and the single `source_sha` the manifest lists, and the diff must be empty. If not, stop: those services need fork images too, or the stacks need the matching upstream release first.

**Order.** The web app and the server images reach a stack in one window, server first:
1. Before merging the release PR, turn `DEPLOY_AGENT` off for `uat` (environment variable, or the repo variable if the environment has none) [DEPLOY `bin/deploy` "DEPLOY_AGENT"]. `deploy.yaml` then leaves the UAT deployment queued for a manual `bin/deploy` instead of letting the VPS apply it.
2. Merge the release PR. `release.yaml` builds and tags `vX.Y.Z` and queues the UAT deployment. Nothing changes on UAT yet.
3. Wait for `release.yaml`'s `source` job, then publish the source archive: `bin/publish-desktop --source vX.Y.Z` in the deploy repo. It copies `tetatet-source-vX.Y.Z.tar.gz` to `https://pkgs.tetatet.app.br/source/vX.Y.Z/` and adds it to `source/index.json` [CICD "Source archive"]. Check that https://tetatet.app.br/about#codigo-fonte lists `vX.Y.Z`. Friends can't read this private repo, so this public copy is how users get the Corresponding Source of the server images too.
4. Build and push the server images from tag `vX.Y.Z` (below).
5. Apply them to UAT (below).
6. Apply the web app with `bin/deploy uat <id>`. It succeeds only while that deployment is still queued and the newest, so don't let another release in between.
7. Prod: queue the prod deployment first (7.2 step 0), then the quiesced snapshot, the server images and `bin/deploy prod` (7.2).

**Build and push** (WSL). Push needs a GHCR token with `write:packages`, which the operator keeps as `~/.config/secrets/ghcr-push.env` (`GHCR_USERNAME`, `GHCR_TOKEN`), separate from the VPS's read-only `ghcr-pull`. It doesn't exist yet: the owner creates it (2.2 item 1). Docker Desktop's WSL integration socket is missing on this machine, so the script calls Desktop's `docker.exe` with a throwaway config folder that the `EXIT` trap logs out of and deletes. Save it outside the repo (for example `~/.cache/tetatet-224/push-server-images.sh`) and run it as `bash push-server-images.sh vX.Y.Z '<Fluxer build version from the GitHub Release vX.Y.Z>'`:
```
#!/usr/bin/env bash
set -Eeuo pipefail
TAG=$1 BV=$2
[[ $TAG =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "bad tag" >&2; exit 1; }
[[ $BV =~ ^[0-9]{4}\.[0-9]{3,4}\.[0-9]+$ ]] || { echo "bad build version" >&2; exit 1; }
DK="/mnt/c/Program Files/Docker/Docker/resources/bin/docker.exe"
cd ~/Projects/tetatet && git fetch -q tet-a-tet --tags
SHA=$(git rev-parse "$TAG^{commit}")
DATE=$(TZ=UTC git log -1 --no-show-signature --pretty=%cd --date=format-local:%Y-%m-%dT%H:%M:%SZ "$TAG")
CFG=$(mktemp -d ~/.cache/tetatet-224/dockercfg.XXXXXX); WCFG=$(wslpath -w "$CFG")
trap '"$DK" --config "$WCFG" logout ghcr.io >/dev/null 2>&1 || true; rm -rf "$CFG"' EXIT
with-secret ghcr-push --map GHCR_USERNAME=U --map GHCR_TOKEN=T -- \
  sh -c 'printf %s "$T" | "$0" --config "$1" login ghcr.io -u "$U" --password-stdin >/dev/null' "$DK" "$WCFG"
for svc in api gateway media_proxy; do
  name=tetatet-${svc//_/-}
  git archive --format=tar "$TAG" | "$DK" --config "$WCFG" buildx build --platform linux/amd64 --provenance=mode=min --push \
    -f fluxer_$svc/Dockerfile \
    --build-arg BUILD_VERSION="$BV" --build-arg SOURCE_SHA="$SHA" --build-arg SOURCE_DATE="$DATE" \
    --label org.opencontainers.image.source=https://github.com/Dagdelo/tet-a-tet \
    --label org.opencontainers.image.revision="$SHA" --label org.opencontainers.image.version="$TAG" \
    --label org.opencontainers.image.vendor=Tetatet --label org.opencontainers.image.licenses=AGPL-3.0-or-later \
    --label br.app.tetatet.build-version="$BV" \
    -t ghcr.io/dagdelo/$name:$TAG -
  d=$("$DK" --config "$WCFG" buildx imagetools inspect ghcr.io/dagdelo/$name:$TAG --format '{{.Manifest.Digest}}' | tr -d '\r')
  [[ $d =~ ^sha256:[0-9a-f]{64}$ ]] || { echo "no digest for $name" >&2; exit 1; }
  echo "$name ghcr.io/dagdelo/$name@$d"
done
```
- Any failed step stops the script, so a stale image under the same tag can't be mistaken for a fresh one. Check the output has three lines, one per image.
- These are the build args upstream passes (`BUILD_VERSION`, `SOURCE_SHA`, `SOURCE_DATE`, context `.`) [upstream `7e30e95:.github/workflows/_build-image.yaml`], with the labels and `provenance: mode=min` the app image gets [CODE `release.yaml:83-107`]. No Dockerfile needs an env var or secret at build time. amd64 only, as the VPS is.
- `git archive` streams the tagged tree into each build, so nothing large lands in `/tmp` and the build sees exactly the committed files.
- The media proxy build downloads FFmpeg and libheif source from ffmpeg.org and GitHub. A `curl: (7)` there is the network; run the script again (A.4).
- The token reaches `docker login` on stdin through `with-secret`, never the command line, the environment of your shell or the default Docker config.
- Write the three refs into a new deploy repo log file `log/224-server-images-vX.Y.Z.md` with the tag, `$SHA` and `$BV`. Don't edit the published release to add them [A rule 2].
- **AGPL source.** The release's `tetatet-source-vX.Y.Z.tar.gz` is a `git archive` of the same tag [CICD "Source archive"], so it is the Corresponding Source of these images too, and the `revision` label points at that commit. Order step 3 publishes it before any server image runs.
- **Pull access.** New GHCR packages under `dagdelo` start private. Check the VPS pull credentials can read them before step 4: `bin/deploy` pulls with `~/.config/secrets/ghcr-pull.env`, and the pull below fails fast if they can't. If it fails, grant that token read access to the three packages; don't make them public without the owner's OK.

**Apply to a stack** (`<env>` is `uat` or `prod`; `<dir>` is the stack folder from 2.1 item 3).
1. **The overlay**, in the deploy repo: add `image:` under `api`, `worker`, `gateway` and `media-proxy` in the stack's overlay (`uat/overlay/tetatet.compose.yml` for UAT, `overlay/tetatet.compose.yml` for prod), with `ghcr.io/dagdelo/tetatet-api@sha256:...` for both `api` and `worker`, `...tetatet-gateway@sha256:...` and `...tetatet-media-proxy@sha256:...`. The overlay, not `overlay/fork.compose.yml`: `fx app-image` rewrites that file with `app-proxy` only and would drop them [DEPLOY `bin/fx:220-223`]. Commit it.
2. **The lock.** UAT's lock is tracked as `uat/images.lock`: change the same four lines there and commit it. Prod's effective lock exists only on the VPS as `<dir>/images.lock`; the tracked `release/2026.1027.212650/images.lock` is the verified upstream set [DEPLOY `release/2026.1027.212650/verified.sha256`] and stays untouched. For prod, edit the VPS copy in step 4 and record the four new lines in the step 1 log file.
3. On the VPS, keep the current files: `cd <dir> && cp -p images.lock images.lock.pre-224 && cp -p overlay/tetatet.compose.yml overlay/tetatet.compose.yml.pre-224`.
4. Put the edited overlay and lock into `<dir>` (same paths) and run `FX_STACK=<env> bin/fx check`. It must print `ok`: the rendered images match the lock.
5. Pull the three images into the local store with a throwaway Docker config, credentials on stdin, as `fx app-image` does [DEPLOY `bin/fx:202-211`, `bin/deploy:68-70`]:
   ```
   with-secret ghcr-pull --map GHCR_USERNAME=U --map GHCR_TOKEN=T -- sh -c 'printf "%s\n%s\n" "$U" "$T"' \
     | ssh <vps> 'IFS= read -r u; IFS= read -r t; c=$(mktemp -d); trap "rm -rf $c" EXIT;
         printf %s "$t" | docker --config "$c" login ghcr.io -u "$u" --password-stdin >/dev/null || exit 1; t=;
         for r in <api ref> <gateway ref> <media-proxy ref>; do docker --config "$c" pull -q "$r" >/dev/null || exit 1; done;
         docker --config "$c" logout ghcr.io >/dev/null'
   ```
   Each `<... ref>` is the full `image@sha256:...` from step 1.
6. `FX_STACK=<env> bin/fx up --no-deps api worker gateway media-proxy`. `fx up` runs `check`, takes the lock and waits for health [DEPLOY `bin/fx` `up`]. The images are already local, so compose doesn't pull. The gateway restart drops every client connection for a few seconds, and the API restart queues the permission backfill.
7. Check the running containers as in section 4 step 6 for `api`, `gateway` and `media-proxy`.
8. **If step 6 or 7 fails**: `cd <dir> && mv images.lock.pre-224 images.lock && mv overlay/tetatet.compose.yml.pre-224 overlay/tetatet.compose.yml && FX_STACK=<env> bin/fx up --no-deps api worker gateway media-proxy`. The upstream images are still in the local store, so this needs no pull. Then stop.
9. **Invalidate the web app's revert point**: `rm -f <dir>/images.lock.prev <dir>/overlay/fork.compose.yml.prev`. `fx app-image --revert` restores only those two files [DEPLOY `bin/fx:175-178,217-223`], and an `images.lock.prev` from before this change would name the old server images while the overlay names the new ones. Without `.prev`, a later `--revert` refuses ("no images.lock.prev to revert to") instead of leaving the lock and overlay out of step. The next `fx app-image` writes a fresh `.prev` that includes the new server lines. Do the same after any manual server rollback (9.2).
10. Remove the `.pre-224` copies only after the stack's checks pass (5.1 to 5.3 on UAT, 7.3 on prod), and keep them until then.

**Build proof, 2026-11-04.** See appendix A.4 for the local builds of `fluxer_api` and `fluxer_media_proxy` from the CI preview branch.

---

## 3. Merge order and CI

PRs are squash-merged [A rule 3]. CI runs only on PRs whose base is `main` [CODE `.github/workflows/ci.yaml:7-9`]. Every job must pass, and a job skipped by its `if:` counts as passed [A rule 8].

Order: #279, then #272, #277, #283, #288, #293. Once #272 merges, any release PR merged from `main` ships the soundboard web app, so from then on every release follows section 2.4, not only this one.

For each PR `<n>`, in that order:

1. **Base.** `gh pr view <n> --json baseRefName --jq .baseRefName` prints `main`. If it prints a `feat/224-soundboard-s*` branch and the previous PR is merged, run `gh pr edit <n> --base main`.
2. **CI starts.** CI listens for `pull_request` with the default event types [CODE `ci.yaml:7-9`], which don't include a base change, so a retarget alone doesn't start a run. If no checks appear within a few minutes, the developers push the updated branch (step 3), which starts CI. Without a push, `gh pr close <n> && gh pr reopen <n>` starts `ci.yaml` [CICD "Release token", fallback paragraph].
3. **Up to date with main.** After the previous slice's squash, this PR's branch still holds the previous slice's original commits. If GitHub reports a conflict, or the diff shows the previous slice's files, the developers bring the branch up to date: `git rebase --onto main <previous-slice-head> feat/224-soundboard-s<k>` [S2, S3, S4, S5 conventions], or merge `main` into the slice branch [S2 4 "If `main` moves"]. A conflict here goes back to the developers. Don't resolve it yourself.
4. **Green.** `gh pr checks <n> --watch` ends with every check passing. Expected jobs:
   - #279: `pr-title`, `changes`, `lint`, `typecheck`, `test`, `rust`, `tetatet`; `gateway` skipped. Green as of 2026-11-04.
   - #272: `pr-title`, `changes`, `lint`, `typecheck`, `test`, `rust` (media proxy changed), `gateway` (Erlang changed), `tetatet` [S1 5.2]. Green on its stacked run as of 2026-11-04.
   - #277: the same, with `gateway` running (Erlang changed). `rust` is skipped once the branch no longer carries Slice 1's media proxy changes [S2 5.2].
   - #283, #288, #293: `gateway` and `rust` skipped [S3 5.2, S4 5.2, S5 5.2].
   - CI is the first full compile of the Rust proxy module and of the Erlang edits [S1 5.2, S2 5.2]. A failure there is a code bug. Hand it back.
5. **PR body checks.** Before merging:
   - The body records a passing docker Valkey run (2.1 item 9).
   - #277 records the NATS `max_payload` values (2.2 item 6) [S2 6.7].
   - #277 does not contain T7: `packages/limits/src/LimitDefaults.ts` still has `feature_tetatet_soundboard: 0` [FR2 1-2]. Check with `gh pr diff 277 | grep -n "feature_tetatet_soundboard"`. Any added line with `: 1` is a stop.
6. **Merge.** `gh pr merge <n> --squash`. The PR title becomes the commit on `main` [A rule 3].
7. **Next PR.** Go back to step 1 for the next one.

After #293 merges, `release-prepare.yaml` updates the release PR [A "Releases" 1]. Today that PR is #267, `chore(release): v1.3.0`, already a minor bump because of #266. Read the title again after #293 merges; it is the version below, `vX.Y.Z`.

---

## 4. Release and UAT deploy

1. **What the release contains.** In a checkout of `main`, run `python3 tetatet/scripts/release.py plan` [A "Verify"]. The list includes the five soundboard commits and #279, plus anything else merged since the last tag. If something unexpected is in it, ask the owner before you go on.
2. **Release PR CI.** The release PR runs the same checks as any PR. If it shows no checks, use `gh pr close <n> && gh pr reopen <n>` [CICD "Release token"].
3. **Merge the release PR**, with `DEPLOY_AGENT` off for UAT and after the version alignment check in 2.4. `release.yaml` builds `ghcr.io/dagdelo/tetatet-app-proxy:vX.Y.Z`, tags `vX.Y.Z`, publishes the GitHub Release and calls `deploy.yaml` for UAT straight away [A "Releases" 2, CICD "Workflows", CODE `release.yaml:183-193`].
4. **Apply in UAT.** Build, push and apply the server images by section 2.4, so the web app never runs against the old API. Then find the deployment:
   ```
   gh api repos/Dagdelo/tet-a-tet/deployments -X GET -f task=tetatet-vps -f environment=uat --jq '.[0] | {id, ref, created_at, payload}'
   ```
   [`.agents/skills/tetatet-deploy/SKILL.md`, with `id` added to the fields]. From the deploy repo in WSL: `bin/deploy uat <id>` [CICD "Environments and the deploy agent"]. `DEPLOY_AGENT` stays off (step 3); turn it back on, if it was on, only after the next release that needs no server images, or once the follow-up issue ships.
5. **UAT is up.** `https://uat.tetatet.app.br/_health` returns 200. You can sign in, send a message and join voice [skill `tetatet-deploy` "Promote to prod" 1]. The UAT deployment's `ref` or `payload` names `vX.Y.Z`.
6. **Server images running.** Check the containers, not the config: for each of `api`, `gateway`, `media-proxy` and `app-proxy`, `docker inspect -f '{{.Config.Image}}' "$(FX_STACK=uat bin/fx ps -q <service>)"` on the VPS prints the `image@sha256:` ref from `images.lock` (the 2.4 digests, and the release's app-proxy digest), and `admin` still prints its upstream ref, the same check `fx` itself runs for `app-proxy` [DEPLOY `bin/fx` `verify_app`]. `worker` runs no container (2.1 item 3). Any mismatch is a stop.
7. **UAT buckets private.** Before any test audio goes up, check in the Cloudflare R2 dashboard that `tetatet-uat-media` and `tetatet-uat-media-reports` have public development URL access off and no connected custom domain. The deploy repo's UAT setup doesn't check this [DEPLOY `scripts/uat-1-r2.sh`]. A public bucket is a stop.
8. **No new config.** None of the slices adds an env var, secret, bucket or Cloudflare change. All new tables come from `defineTable` on Postgres KV [S2 6.1, S3 6.1, S4 6.1, S5 6.1]. The only infrastructure check is NATS `max_payload` (2.2 item 6).

---

## 5. Enable the flag in UAT and run the UAT checks

Write down the result of each step. Section 7 needs them as evidence.

Curl steps use the UAT API base `https://uat.tetatet.app.br/api/v1` and the header `Authorization: <user token>` [DEPLOY `scripts/uat-lib.sh:45`]. Pass the token through a curl config on stdin or a file outside the repo, never on the command line, as the deploy repo's scripts do. Run curl from an address the UAT WAF rule allows (2.1 item 5). "The API log" and "the worker log" both mean `bin/fx logs ... api` (2.1 item 3).

### 5.1 Backfill ran

The backfill is queued at worker startup whatever the flag says [S2 6.2, CODE `WorkerMain.ts:245`].
1. The UAT `api` log has one `Backfilled the soundboard permission` line with `failed: 0` [S2 5.3.2; CODE `BackfillSoundboardPermission.ts:178`].
2. KV holds the done key: `FX_STACK=uat bin/fx exec -T valkey valkey-cli GET backfill:tetatet_soundboard_perm:done` returns an ISO time [S2 2.9].
3. Restart the worker once: `FX_STACK=uat bin/fx restart api` (2.1 item 3). No second run: the log shows no new backfill summary [S2 5.3.2].
4. If the summary shows `failed > 0`, or `Dropped the soundboard permission backfill job, jobs stream is at its limit` appears [CODE `BackfillSoundboardPermission.ts:38`], follow section 6.2.

### 5.2 Flag off first

1. `GET /tetatet/soundboard/@me` returns 404 with code `SOUNDBOARD_DISABLED` [S1 5.3.1]. A 404 without that code means the fork's API isn't running (2.3). Stop.
2. No soundboard button shows in a DM call [S1 5.3.1].

### 5.3 Permission UI, before enabling

The bit is on @everyone whether the flag is on or not.
1. Role settings for @everyone show "Use soundboard" under "Audio & video", checked, in G and in a community created after the release [S2 5.3.3].
2. V's permission overwrites and a category's overwrites both list it [S2 5.3.3].
3. In pt-BR the label reads "Usar mesa de sons" [S2 5.3.3].
4. Toggle an unrelated @everyone permission and save. "Use soundboard" stays checked [S2 5.3.3].
5. In devtools, the role PATCH carries `X-Fluxer-Features` with `soundboard_permission`. Uncheck "Use soundboard" on @everyone, save and reload: it stays unchecked. Check it again [S2 5.3.3].
6. Send the same role PATCH with curl and the user's token, without that header, with a `permissions` value lacking bit 42: `PATCH /guilds/<guild_id>/roles/<role_id>` [CODE `GuildRoleController.ts:128-129`]. "Use soundboard" stays checked [S2 5.3.3, 2.1].

### 5.4 Turn the flag on

1. Open `https://uat.tetatet.app.br/admin/limit-config` (2.1 item 4). "Soundboard (Tetatet)" is listed in the features category. If it isn't, the upstream admin doesn't render the new key after all (2.4): stop, and the admin needs a fork image too.
2. Pick the rule. For all of UAT, use the default rule. The toggle is "Soundboard (Tetatet)" in the features category [S1 2.10]. Rules filter by user traits, so limiting it to test accounts needs a trait those accounts carry [CODE `limit_config.rs:245-279`]. Check: the rule editor's trait filter lists the traits that exist. Unconfirmed: whether any of them fits the test accounts. If none does, use the default rule on UAT.
3. Set it on and press "Save Changes". No redeploy [S1 5.3.2, 2.10].
4. If a premium rule is listed, set it there too. Premium rules combine with max, so a 0 in the default rule alone doesn't turn it off for premium users [S2 6.4].
5. Check: `GET /tetatet/soundboard/@me` returns 200 for a test account. The client shows the button only after its runtime config loads [S2 T7].
6. Include the 23 bot accounts if section 5.11 runs now: the bots call `@me` for their clock samples [S1 5.3.7.4].

### 5.5 Slice 1: personal sounds in DM calls

1. **Upload.** A (desktop Chromium) in a DM call with B (web Firefox) [S1 5.3.3]:
   1. Open the soundboard with the button and with Ctrl+Shift+B. Both open it.
   2. Click Add sound, pick an MP3 longer than 5.2 s, trim it, set +6 dB, preview, name it and save.
   3. It appears in "Your sounds". The object `soundboard/objects/<hash>.wav` exists in bucket `tetatet-uat-media` [S1 5.3.3, DEPLOY `uat/settings.env` `FLUXER_S3_BUCKET_CDN`].
2. **Play** [S1 5.3.4]:
   1. A clicks the sound and hears it at once.
   2. In B's devtools, the gateway frame `SOUNDBOARD_SOUND_PLAY` arrives carrying `u=<B's id>`.
   3. B's fetch of `/tetatet-soundboard/...` returns 200 with `Cache-Control: private, max-age<=300`. B hears it, and a toast names A.
   4. With B self-deafened, B gets no event and A still hears the sound.
   5. With A deafened, A gets the "turn off deafen" toast.
3. **URL rules** [S1 5.3.5]:
   1. Copy B's URL and change `u` to A's ID: 404.
   2. Wait more than 5 minutes and reload the original: 404. The TTL is 300 s [CODE `packages/schema/src/domains/tetatet/SoundboardConstants.ts:15`].
   3. A plays the sound again so B gets a fresh URL. Copy it. A deletes the sound, and B fetches the fresh URL at once, well inside 5 minutes: 404, and `soundboard/tombstones/<id>` exists in the bucket.
4. **Limits.** Play 11 times within a minute. The 11th shows the rate-limit toast, and the API returns 429 with `retry_after`. This is the first run of the play Lua on real Valkey [S1 5.3.6].
5. **Group DM and logs** [S1 5.3.7.1-7.3]:
   1. In a 3-person group DM, a second device of A that joined earlier shows "Join the call on this device". That is the known DM limit [D 6.2].
   2. The media-proxy log (`bin/fx logs ... media-proxy`) shows `target=tetatet_soundboard` lines with `sound_id`, `user_id` and `status`, and never `hm=` with a value.
   3. The API log shows `soundboard play dispatched` with `accepted_ms`, `dispatch_start_ms`, `settle_ms` and `dispatch_ms`. B's client debug log shows `receive_ms` and `start_ms` for the same `play_id`. Over 20 plays, record p95 of trigger to start (A's click to B's `start_ms`), cached and uncached, and the spread of `start_ms` between A and B. For the uncached run, clear B's Cache Storage `tetatet-soundboard-v1` before each play.
6. **Account switch** [FR4 1]. On B's browser, log out while the picker is loading, then log in as the third account. The picker shows only the third account's sounds, favorites, pins and volume.

### 5.6 Slice 2: community voice channels

A, B and C are in G with voice channel V [S2 5.3]. Run this before section 5.7 changes G's policy: these steps expect the default 3 s cooldown.
1. **Play** [S2 5.3.4]. A, B and C join V. A plays a personal sound. B and C hear it, and the toast shows A's server nickname. B's fetch carries `u=<B>`. The API log line `soundboard play dispatched` shows `guild_id` and `roster_entries`.
2. **Permission denied, still hears** [S2 5.3.5]. Deny "Use soundboard" for B on V. B's button disappears without a reload. A plays and B still hears it. Re-allow it and the button comes back.
3. **Moderation** [S2 5.3.6]:
   - Server-mute A. A's play shows "You can't play sounds while a moderator has muted you." Unmute.
   - Time A out for 1 minute. The play shows the timed-out toast, and A still hears B's sounds. Remove the timeout.
   - Server-deafen B. B gets no events, and a play from B shows the deafen toast.
4. **Two devices** [S2 5.3.7]. A joins V from the desktop, deafened, and from a phone browser, not deafened. A play from the phone works. From the desktop it shows the deafen toast.
5. **Limits** [S2 5.3.8]:
   - Two plays from A within 3 s: the second gets the rate-limit toast, and the response is 429 with `retry_after` of 1 to 3.
   - Plays from A spread over a DM call and V: the 11th within a minute gets 429.
6. **Roster size** [S2 5.3.9]. Record `roster_entries` from step 1 and from the largest call that week. A figure near 2,000, or any `response_too_large` warning in the gateway log, means opening the follow-up issue from S2 2.10.
7. **DM regression** [S2 5.3.10]. Repeat 5.5 steps 2.1 to 2.3 and step 4 in a DM call.

### 5.7 Slice 3: community sounds, defaults, policy, audit

Accounts O, C, M, S and P in community G with voice channel V. P is also in G2 [S3 5.3].
1. **Tab visibility** [S3 5.3.1]. In community settings, O, C, M and S see "Soundboard" under the expressions category. P doesn't.
   - C sees the list and "Upload sound", with no default toggles and no policy form.
   - M sees the list, edit and delete on every sound and the default toggles, with no upload and no policy.
   - S sees the list and the policy form, with no upload and no edits.
   - In pt-BR the tab reads "Mesa de sons".
2. **Upload** [S3 5.3.2]. C uploads a sound through the editor. It appears in the list, and `soundboard/objects/<hash>.wav` exists in `tetatet-uat-media`. C renames it and changes its emoji. O uploads a second sound. M has no "Upload sound" button.
3. **Others' sounds** [S3 5.3.3]. C has no controls on O's sound, and a curl PATCH with C's token returns 403 `SOUNDBOARD_MISSING_PERMISSION` with `permission: 'MANAGE_EXPRESSIONS'`. M renames C's sound.
4. **Defaults** [S3 5.3.4]. M marks two sounds as defaults. P joins V on mobile web, opens the picker and sees "Default sounds" with both, without favoriting. P plays one, and O and C hear it with a toast naming P. M removes one default, and P's picker drops it on the next open.
5. **Picker follows the call** [FR3 1, 3]. P joins a voice channel in G2 straight from V and opens the picker at once. It never shows G's defaults, not even while G2's load is in flight. With the network throttled in devtools so `/@me` is slow, G2's defaults show before P's personal section finishes loading.
6. **Count limit** [S3 5.3.5]. Seed 16 defaults. "Make default" is disabled, and a forced PATCH returns 400 `MAX_SOUNDBOARD_DEFAULTS`.
7. **Policy** [S3 5.3.6]. S sets cooldown 10 and channel limit 2, then saves.
   - P plays twice within 10 s: the second gets the rate-limit toast, with `retry_after` up to 10.
   - Three plays in a minute from two members: the third gets 429.
   - S turns personal sounds off. P's picker shows "This community has turned off personal sounds." and defaults still play.
   - S restores the defaults.
8. **Other communities** [S3 5.3.7]. Make sure P has not favorited the G2 sound, because Slice 4 makes favorites playable elsewhere. A G2 sound ID played in V through curl returns 403 `SOUNDBOARD_SOUND_NOT_PLAYABLE`, and the same in a DM call.
9. **Delete** [S3 5.3.8]. M deletes a default while P has the picker open. P's next play of it shows "The sound could not be played." and the picker refetches. P's old signed URL returns 404, and `soundboard/tombstones/<id>` exists.
10. **Release marker** [FR3 2]. After step 9, `FX_STACK=uat bin/fx exec -T valkey valkey-cli --scan --pattern '{sb:q:*}:r:*'` lists a marker for the deleted sound, and `TTL` on it returns `-1`. It stays until the retention purge 30 days later.
11. **Audit** [S3 5.3.9]. O opens the activity log. It has one entry each for C's upload, rename and emoji change; O's upload; M's rename, default toggles and delete; and S's policy changes. M's delete of C's sound shows an "Uploaded by" row with C's name. The "Filter by action" dropdown has "Sound added" and five more labels. Filtering by "Soundboard settings updated" shows only S's entries. A save with `X-Audit-Log-Reason` shows the reason. In pt-BR the sentences are in Portuguese.
12. **Regression** [S3 5.3.11]. Repeat 5.6 step 1 and 5.6 step 7.
13. **Community deletion** [S3 5.3.12]. O creates a throwaway community G3, uploads one sound, notes its signed URL and deletes G3. Once the deletion job has run, the URL returns 404 and `soundboard/tombstones/<id>` exists.

### 5.8 Slice 4: favorites, blocks, pins, trending, volume

Accounts S, L, M, O, D and E. Community A has sound X uploaded by A's owner. A and B each have a voice channel [S4 5.3].
1. **Favorite** [S4 5.3.1]. S opens the picker in A's channel and adds X to favorites. "Favorites" shows X.
2. **Second device** [S4 5.3.2]. On S's Firefox session, without a reload, X shows as a favorite. Devtools shows one `SOUNDBOARD_USER_UPDATE` frame per write on both sessions.
3. **Reconnect** [S4 5.3.3]. Put Firefox offline for 30 s in devtools, change a favorite in the desktop app, go back online. After the gateway reconnects, Firefox's devtools show `GET /tetatet/soundboard/@me` and its picker shows the change.
4. **Cross-community play** [S4 5.3.4]:
   - DM call S and D: S plays X from "Favorites" in the desktop app. D hears it.
   - Group DM S, D and E: S plays X from Firefox. D and E hear it.
   - S and L in B's channel: S plays X and L hears it. L's fetch carries `u=<L>` and returns 200. Changing `u` to S's ID returns 404.
   - O turns off "Allow sounds from other communities" in B. X leaves S's picker in B, and a curl play returns 403 `SOUNDBOARD_EXTERNAL_DISABLED`. O turns it back on and X plays again.
5. **Block** [S4 5.3.5]. M opens B's soundboard settings. "Recently played from other communities" lists X with S as last player. M blocks X. S's play shows "This sound is blocked in this community." and X leaves S's picker in B. X still plays in A and in the DM call. M unblocks it and it plays in B. The activity log shows the block and unblock with X's name. M blocks one of B's own sounds: it leaves B's defaults and won't play there.
6. **Blocks list ordering** [FR4 2]. With the network throttled, M blocks a sound and at once reloads the blocks list: the block stays in the list. M then switches to another community's soundboard settings while B's list is loading: the other community's list never shows B's entries.
7. **Trending** [S4 5.3.6]. In B, S and L each play one of B's sounds three times and another once. "Trending" lists them in that order. A personal sound and X played in B don't appear in B's trending. In a DM, S's personal sound played twice appears in S's DM trending.
8. **Pins** [S4 5.3.7]. In the desktop app, S pins X, a personal sound, a B default and a trending sound, reorders them with Move left and Move right, and checks that in a DM call only X and the personal sound show under "Pinned". With the picker open on Firefox, each pin, move and unpin shows up there in the same order within a second. An 11th pin shows "All 10 pins are in use."
9. **Pinned default after unflag** [FR4 4]. M unflags the B default that S pinned in step 8. S moves that pin and another one: both saves succeed and the order sticks after a reload. S unpins the unflagged sound and tries to pin it again: 400 `SOUNDBOARD_INVALID_PIN`.
10. **Volume** [S4 5.3.8]. S sets soundboard volume to 50 % in the desktop app. Firefox's slider follows within a second. L plays a sound and S hears it at about half the level of a 100 % play.
11. **Local mute** [S4 5.3.9]. L mutes one of B's sounds from the picker menu. S plays it. L doesn't hear it, others do.
12. **Leaving A** [S4 5.3.10, first half]. S leaves A. X disappears from S's favorites and pins at once, and a curl play in B and in the DM returns 403 `SOUNDBOARD_SOUND_NOT_PLAYABLE`. The next-morning half is in 5.10.
13. **Regression** [S4 5.3.11]. Repeat 5.7 step 4 and 5.7 step 12.

### 5.9 Slice 5: reports and account deletion

Accounts A and B in a DM call; C and D for a group DM with A; community G owned by O with member P; N not in G; an admin account [S5 5.3].
1. **Report what you heard** [S5 5.3.1]. A plays personal sound X in the DM call. B opens the picker, chooses "Report a sound you heard", sees X with "Played by A", chooses "Report sound", walks the flow and submits. The thank-you screen shows. In the admin panel the report is a user report on A, with a note listing X's `sound_id`, name and `evidence_key`.
2. **Evidence** [S5 5.3.2]. The UAT reports bucket `tetatet-uat-media-reports` [DEPLOY `uat/settings.env` `FLUXER_S3_BUCKET_REPORTS`] holds `reports/<report_id>/soundboard/<hash>.wav`, seen in the R2 dashboard. Downloaded, it plays the same clip as X.
3. **Deleted sound** [S5 5.3.3]. In the group DM with C and D, A plays X while C listens, and X shows in C's "Sounds you heard". The receipt is what makes a deleted sound reportable [CODE `SoundboardReportService.ts:58-86`]. Then A deletes X, and C reports it from "Sounds you heard". It succeeds, its note says `sound_state_at_report: deleted`, and the evidence object exists.
4. **Community sound** [S5 5.3.4]. P opens the picker in G's voice channel and reports one of O's sounds that P never heard. The admin report shows G as the guild. A curl `POST /tetatet/soundboard/sounds/<id>/report` as N returns 403 `SOUNDBOARD_REPORT_NOT_ALLOWED`, with or without a `channel_id` of G's voice channel.
5. **Repeat** [S5 5.3.5]. B reports another of A's sounds. The modal shows upstream's "already reported" message.
6. **Report deletion** [S5 5.3.7, first half]. The admin deletes the report from step 1. The evidence object leaves the reports bucket at once.
7. **Regression** [S5 5.3.8]. Repeat 5.8 step 4 and 5.8 step 12, and one upstream in-app user report from a profile, which must still post to `/reports/flows/user/submissions`.
8. **Account deletion** [S5 5.3.9, first half]. A throwaway account with two personal sounds, one of them reported by B with the clip copied, is deleted. A self-service deletion waits out the 336-hour grace period [CODE `ConfigLoader.ts:278`, `UserAccountLifecycleService.ts:45-66`], so use the admin user deletion with "immediate", which queues `userProcessPendingDeletion` at once on a self-hosted instance [CODE `AdminUserDeletionService.ts:187-194,263-268`, `UserAdminController.ts:1112`]. If the admin refuses "immediate", the instance isn't in self-hosted mode: schedule the throwaway's deletion 14 days before the UAT session instead. The `api` log has `Soundboard account data deleted` with `soundsDeleted: 2` [CODE `SoundboardAccountDeletion.ts:89`]. Both `soundboard/tombstones/<id>` objects exist. A URL minted before the deletion now returns 404 from the proxy. The report's clip is still in the reports bucket. If instead the log shows `Soundboard account deletion left unfinished sounds`, the user row is still there and the deletion job retries; record the sound IDs and wait for the retry before you judge the step.

### 5.10 Next morning in UAT

The crons run at 04:25 (`tetatetSweepSoundboardObjects`), 04:40 (`tetatetPruneSoundboardReferences`) and 04:55 (`tetatetReconcileSoundboardQuotas`) [CODE `WorkerMain.ts:115-121`]. The scheduler matches `getHours()` and `getMinutes()` of the process clock [CODE `CronScheduler.ts:85-86`], and neither stack sets `TZ` for `api` [DEPLOY `compose/x/docker-compose.yml`, overlays], so the times are UTC: 01:25, 01:40 and 01:55 in Brasília. Check once: `FX_STACK=uat bin/fx exec -T api date` prints UTC.
1. The `api` log shows the sweep (`Soundboard object sweep completed`) and the reconcile (`Soundboard quota reconciliation completed`) with no error lines [S1 5.3.8; CODE `SweepSoundboardObjects.ts:157`, `ReconcileSoundboardQuotas.ts:26`].
2. The reconcile line shows `errors: 0` and `unknown: 0`. It logs only totals, not scope names [CODE `ReconcileSoundboardQuotas.ts:8-26`]. To see that `guild:` and `def:` scopes are covered, run `FX_STACK=uat bin/fx exec -T valkey valkey-cli SMEMBERS sb:q:scopes` before 04:55 UTC and check that it lists `guild:` and `def:` members [S3 5.3.10, S4 5.3.10].
3. `Pruned soundboard references` appears with `favoritesRemoved >= 1` (from 5.8 step 12) and `errors: 0` [S4 5.3.10, S4 6.7, CODE `PruneSoundboardReferences.ts:29-45`].
4. The same line has the eight report counts, with `reportRowErrors: 0` [S5 5.3.6]. A non-zero value with an evidence-delete error means the row is kept and retried the next night [FR5 1]; record it and check that the next night's value drops.
5. One `Postgres KV full table scan` warn each for `tetatet_sound_favorite`, `tetatet_soundboard_user`, `tetatet_sound_block` and `tetatet_sound_report` around 04:40 UTC. That is the prune's own scan, not a fault [S4 6.7, S5 5.3.6].
6. The night after 5.9 step 6, the prune shows `reportRowsRemoved >= 1` [S5 5.3.7].
7. On the first sweep at least an hour after 5.9 step 8, the sweep summary shows `accountsSettled >= 1` and `accountSettleErrors: 0` [S5 5.3.9].

### 5.11 The 25-person latency measurement (required)

Targets: cached clients start within 250 ms of each other at p95. Trigger to sound is under 150 ms p95 cached and under 600 ms p95 uncached, with 25 people [I "Done when", S1 5.3.7.4].

1. Set these in your shell only, never in a file in the repo: `SB_API_BASE=https://uat.tetatet.app.br/api/v1`, `SB_GATEWAY_URL=wss://uat.tetatet.app.br/gateway` [DEPLOY `log/UAT.md:51`], `SB_CHANNEL_ID` (the group DM), `SB_BOT_TOKENS` (path to the token file), and `SB_ACCESS_CLIENT_ID` and `SB_ACCESS_CLIENT_SECRET` set to a placeholder (2.1 item 7) [S1 T11, harness README].
2. A starts the DM call on desktop Chromium and B joins on web Firefox. Then start the harness. It joins the 23 bots, samples clocks over at least 60 s and waits 60 s more. When it prompts, play one sound from A. Pass: all 23 bots receive it, and the API's `soundboard play dispatched` line for that `play_id` shows `recipients: 25` [S1 5.3.7.4.1, harness README]. If a bot misses it, the harness prints which and exits non-zero. Stop.
3. **Uncached run.** Upload the sounds beforehand: the upload limit is 10 per 10 minutes. Run `node tetatet/scripts/soundboard-latency/harness.mjs --no-cache`. Before each play, B clears Cache Storage `tetatet-soundboard-v1` and reloads. A plays 20 times, at most 10 a minute [S1 5.3.7.4.2].
4. **Cached run.** Run `node tetatet/scripts/soundboard-latency/harness.mjs`. Play one warm-up when prompted, then the same sound 20 times [S1 5.3.7.4.2, harness README].
5. Save the harness output outside the repo. Join rows by `play_id`: A's `trigger_ms` (debug line `Soundboard play triggered`), the API line, A's and B's `receive_ms` and `start_ms`, and the bots' `receive_ms` and `ready_ms` [S1 5.3.7.4.3].
6. Report per run: trigger-to-start p95 for A and B (these decide pass or fail), trigger-to-ready p95 over the bots, and start skew p95 over A's and B's `start_ms` and every bot's `ready_ms`. Say that the skew is a lower bound and give B's `start_ms - receive_ms` next to it, because bots don't decode or play audio [S1 5.3.7.4.4].
7. A failed target becomes a fix issue. It blocks enabling for everyone (section 7.4). Post the numbers on PR #272 or the release notes [S1 5.3.7.4.5].

### 5.12 Screen-share matrix

Fill in every row of `tetatet/docs/soundboard-screen-share.md` (on `main` once #272 merges), using its "How to run a row" steps: Windows, macOS and Linux desktop, and the Chromium and Firefox tab, window and screen pickers. Run each row with "Hide tetatet from screen capture" off and note that in the row (section 1.2). Each row ends `done`, or `deferred` with the owner's approval and date. A "hears twice" result needs a fix issue or a documented limit [S1 5.3.9]. The doc itself changes through a PR, since it lives on `main` [A rule 1].

### 5.13 Flag off again, then back on

1. Turn the flag off in the rule from 5.4. A play now returns 404 and B receives nothing [S1 5.3.10].
2. Turn it back on. The UAT rule can stay [S2 6.3].

### 5.14 UAT exit

Prod waits until every step of 5.1 to 5.10 passed [S2 6.6, S3 6.5, S4 6.6, S5 6.7]. Sections 5.11 and 5.12 gate enabling for everyone in prod, not the prod deploy itself [S1 5.3.7.4.5, 5.3.9; S2 4]. Restore the UAT WAF rule to your own address (2.1 item 5).

### 5.15 Slice 6

Run all 15 manual checks in section 5.3 of `plan-slice6.md` before the prod deploy. Include the next-morning prune and account deletion checks.

### 5.16 Slice 7

Run all 14 manual checks in section 5.3 of `plan-slice7.md` before the prod deploy. Record the picker build time for 100 community sounds, and include the next-morning and account deletion checks.

---

## 6. Backfills, jobs and config per slice

### 6.1 Slice 1

- **Flag.** `feature_tetatet_soundboard`, user-scoped toggle, 0 in `DEFAULT_RESTRICTED_LIMITS` and so in stock limits too [S1 2.10, CODE `LimitDefaults.ts:56`]. Every soundboard route answers 404 `SOUNDBOARD_DISABLED` while it's off [S1 2.3].
- **Crons**, in the `batch` lane, `{ledger: false}` [S1 T5, CODE `WorkerMain.ts:115-121`], times in UTC (5.10):
  - `tetatetSweepSoundboardObjects`, `0 25 4 * * *`. It finishes deletions stuck in `deleting` for over 10 minutes, purges sounds past their 30-day retention from a day marker `sb:retention:done` (and, from Slice 3, clears their quota release markers), and deletes orphan objects older than 24 h.
  - `tetatetReconcileSoundboardQuotas`, `0 55 4 * * *`. It resets quota counters from the database, walking the set `sb:q:scopes`.
- **Run once.** Nothing. Don't create quota counter keys by hand: a counter seeded at 0 under-counts [D 6.3 "KV in tests"].

### 6.2 Slice 2

- **Backfill** `tetatetBackfillSoundboardPermission`, queued once at worker startup by `queueSoundboardPermissionBackfill`, no cron [S2 T3, CODE `WorkerMain.ts:245`]. It ORs bit 42 into @everyone of every guild, confirms it in gateway state, rechecks after a 10 s settle window and writes one `tetatet_backfill` marker row per guild. Keys: claim `backfill:tetatet_soundboard_perm:queued` (6 h TTL) and done `backfill:tetatet_soundboard_perm:done` (no TTL) [S2 2.9, CODE `BackfillSoundboardPermission.ts:20-21`].
- **Check after each deploy** (UAT and prod): one `Backfilled the soundboard permission` line with `failed: 0`, and the done key set [S2 6.2, 5.3.2].
- **If `failed > 0`.** Nothing is marked done. The failed guilds may lack the bit, or have it saved without the gateway knowing. The task throws when `failed > 0` [CODE `BackfillSoundboardPermission.ts:182-185`], and the `batch` lane redelivers it up to 25 times [CODE `WorkerLaneConfig.ts:117-127`], each run resuming from the marker rows. So first do nothing and watch: each redelivery logs a new summary, and a run with `failed: 0` sets the done key. Find the failed guild IDs in `Failed to backfill the soundboard permission` lines [CODE `BackfillSoundboardPermission.ts:74`] and hand them to the developers if they repeat.
- **Only if the job is gone** (deliveries exhausted or the job dead-lettered, and no summary for an hour): `bin/fx exec -T valkey valkey-cli DEL backfill:tetatet_soundboard_perm:queued`, then `bin/fx restart api` (with `FX_STACK=uat` on UAT) queues a fresh run [S2 6.2]. Never do this while the original job may still be redelivered: two runs would back-fill concurrently. In prod the restart is a short API outage; pick a quiet moment.
- **Never** delete the done key or the `tetatet_backfill` rows. That repeats every guild's role read and dispatch [S2 6.2].
- **If the job was dropped.** `Dropped the soundboard permission backfill job, jobs stream is at its limit` means it never queued. The queue function deletes the claim key itself before it logs that line [CODE `BackfillSoundboardPermission.ts:33-38`], so restart `api` once the jobs stream has room. No KV step is needed.
- **NATS.** `max_payload` at least 1 MiB, recorded in #277 (2.2 item 6) [S2 6.7].
- **No new config** otherwise [S2 6.1].

### 6.3 Slice 3

- **No config, no flag change, no backfill.** `guild:` and `def:` quota counters seed on first use [S3 6.1-6.3].
- **New KV keys** (amendment accepted, 1.1): `{sb:q:<scope>}:r:<sound_id>` (no TTL, cleared by the retention purge), `sb:guild:lock:<guild_id>` (10 s) and `sb:guild:purging:<guild_id>` (7 days) [FR3 4].
- **Community deletion** now also deletes the community's sounds. A soundboard failure fails `guildProcessDeletion`, which is queued with `jobKey` `guild-deletion-<guild_id>` [CODE `GuildOperationsService.ts:824-828`]. If a job ends in the dead-letter state, find the failing sound IDs in its `Soundboard guild purge failed` lines and in the thrown `SoundboardGuildPurgeError` [CODE `SoundboardGuildSoundService.ts:221-226`] and have the cause fixed (usually KV or object storage). The admin panel lists dead-lettered jobs at `<admin>/jobs` with the "Dead-letter" filter [CODE `fluxer_admin/src/templates/pages/jobs_list.rs:30`]. The admin API offers list, get and cancel for jobs, and no requeue [CODE `JobsAdminController.ts:42-102`]. Unconfirmed: how to enqueue the job again with the same payload and `jobKey`. Operator check: hand the job ID and payload to the developers; the guild stays pending deletion until they re-enqueue it [S3 6.6].

### 6.4 Slice 4

- **No config, no flag change, no backfill.** `fav:` counters seed on first use, and trending starts empty [S4 6.1-6.3].
- **Jobs** in the `batch` lane [S4 2.8, T5]:
  - `tetatetPublishSoundboardUserState`, a one-shot retry with no cron. It redelivers favorite, pin and volume state when the first publish failed.
  - `tetatetPruneSoundboardReferences`, `0 40 4 * * *` UTC. It deletes stale favorites, pins and blocks.
- **Account deletion** also deletes the user's favorites and settings row [S4 2.14 item 10]. Slice 5 replaces that call (6.5).
- **First prune in prod.** The morning after, one `Pruned soundboard references` line with `errors: 0` and `reportRowErrors: 0`. The `Postgres KV full table scan` warns at 04:40 UTC are expected. Repeated errors for one user or community go in a fix issue with the logged ID [S4 6.7].

### 6.5 Slice 5

- **No config, no flag change, no backfill.** Receipts have existed since Slice 1 with a 30-day TTL [S5 6.1-6.3].
- **Prune** gains a report-evidence step. A failed evidence delete keeps the row and retries the next night [FR5 1]. **Sweep** gains an account settle pass that runs first and logs `accountsSettled`, `accountsPending` and `accountSettleErrors` [S5 2.9, 2.13]. No new cron.
- **Account deletion** writes the settle row before any cleanup, so a crash midway leaves a marker the sweep finishes. A failed sound blocks the user's anonymization and the deletion job retries (1.1).
- **Run once:**
  1. **Moderator note.** Tell moderators that a report whose first note starts with `Soundboard sound report (Tetatet #224)` is about that sound, and that the clip sits at the note's `evidence_key` in the reports bucket (`tetatet-media-reports` in prod). The admin panel has no player. You download the clip from the R2 dashboard when asked [S5 6.4].
  2. **Watch** for `Soundboard account settle failed` lines and a non-zero `accountSettleErrors`. A user whose `attempts` keeps growing goes in a fix issue [S5 6.8].
  3. **Accounts deleted before T8.** Only for per-slice shipping, where Slice 1 reached an environment before Slice 5. Any account deleted there in between kept its personal sounds. List the `user` owners in `tetatet_sound_by_owner` whose user row is anonymized and insert a settle row for each with `upsertAccountSettle`, `closed_at` and `settle_after` both now. The next 04:25 UTC sweep cleans them [S5 6.8]. The script doesn't exist yet (2.2 item 8). With one release for all five slices, no environment ever ran Slice 1 without T8, so skip this.

### 6.6 Slice 6

- Rebuild the API image, which also runs the worker, and the web app from the release tag. Deploy the API before the app in each environment. Gateway and media proxy have no Slice 6 changes.
- No config, flag change or backfill is needed. Postgres KV creates the new table and columns; `sug:` and `sugm:` counters seed on first use. Don't create counters by hand.
- The release is a feature release. Members can suggest community sounds when allowed, and members with create-expression permission can approve them.
- After a rollback to v1.4.0, pending suggestions remain unplayable and old community deletion can't finish them correctly. Use a one-off script to list pending owner rows and move them through `markDeleting` and `finishDelete`, or redeploy Slice 6 and let members withdraw them. Approved sounds need no cleanup. Old reconciliation reports the remaining `sug:` and `sugm:` scopes as unknown; remove them from `sb:q:scopes` if the rollback is permanent.
- Deploy to prod only after all Slice 6 UAT checks in 5.15 pass.

### 6.7 Slice 7

- The release is v1.4.3, a patch release. Rebuild the API image, including the worker, and the web app from the tag. Deploy the API first in the same window. Gateway and media proxy have no Slice 7 changes.
- No config, flag change or manual backfill is needed. Postgres KV creates the scope pins table and migration columns on first write. Pins migrate per user on first use, and nightly reconciliation drops `def:` counters.
- Rollback to v1.4.2 reads the unchanged legacy pins and stored default flags. Pin changes made after the update are lost during rollback. On redeploy, an unchanged legacy list restores the scope pins; a changed legacy list rebuilds them. Scope rows and migration markers remain, and recent-play keys expire after 30 days. Old reconciliation reseeds default counters on the next default change. The old picker filters newer trending buckets to playable sounds.
- Changelog: the soundboard lists every community sound, with search, Recent and Trending sorting, and pins per community; default sounds are gone.
- Deploy to prod only after all Slice 7 UAT checks in 5.16 pass.

---

## 7. Prod deploy and enabling

### 7.1 Go/no-go

All of these, written down:
1. Sections 5.1 to 5.10 passed in UAT [S2 6.6, S3 6.5, S4 6.6, S5 6.7].
2. The server images that passed UAT are the ones you will pin in prod, by digest, as recorded in the deploy repo log (2.4).
3. NATS `max_payload` in prod at least 1 MiB (2.2 item 6) [S2 6.7].
4. **R2 re-check.** The prod buckets were confirmed private on 2026-11-04: `r2.dev` off and no custom domain [D 6.1 item 3]. Re-check right before the deploy, in the Cloudflare R2 dashboard, for `tetatet-media` (clips under `soundboard/`) and `tetatet-media-reports` (evidence under `reports/<id>/soundboard/`) [DEPLOY `bin/settings.env`]. Both show public development URL access off and no connected custom domain. A public bucket is a stop.
5. **Rollback points known.** The version prod runs now: `gh api repos/Dagdelo/tet-a-tet/deployments -X GET -f task=tetatet-vps -f environment=prod --jq '.[0] | {ref, created_at, payload}'` or `curl -s https://chat.tetatet.app.br/version.json` [skill `tetatet-deploy`]. And the server image digests prod runs now: copy prod's `images.lock` lines for `api`, `worker`, `gateway`, `media-proxy` and `admin` into your notes.
6. The Slice 5 rollback scripts (9.4 steps 2 and 4) exist and were tried on UAT, or the owner accepts in writing that a rollback past Slice 5 leaves report pins and evidence behind (9.2 step 3).
7. A quiet window for the quiesced snapshot in 7.2 step 1.
8. The operator names `vX.Y.Z` for prod. Agents never start a prod deploy on their own [A rule 6].

### 7.2 Deploy

0. **Queue the prod deployment first.** Check that `DEPLOY_AGENT` is off for `prod`, then `gh workflow run deploy.yaml -f environment=prod -f version=vX.Y.Z` [A "Releases" 3]. The job ends "waiting for manual apply"; find the deployment `id` with the prod query from 7.1 step 5 (add `id` to the fields) and check that it is the newest prod deployment and still queued. If the workflow fails here, nothing on prod has changed yet: stop.
1. **Snapshot, quiesced.** On the VPS, `<prod dir>/bin/fx snapshot --quiesce <backup dir>/pre-224-$(date -u +%Y%m%dT%H%M%SZ)`, with the backup folder `bin/deploy` uses [DEPLOY `bin/fx` `snapshot`]. It stops the writers and NATS while it dumps, so prod is down for that time; pick a quiet window. Check that the folder has `nats.tar` and `SHA256SUMS`. This is the rollback point for 9.2 step 4, taken before any image changes (`bin/deploy prod` takes its own snapshot in step 3, but that one isn't quiesced and comes after the server change), because the new worker queues the permission backfill as soon as it starts [CODE `WorkerMain.ts:245`].
2. Apply the server images to prod by section 2.4 "Apply to a stack", with the digests that passed UAT (prod's lock is `<dir>/images.lock`, overlay `overlay/tetatet.compose.yml`), and check the running containers as in 4 step 6. This comes before the web app: its deploy marks the GitHub deployment successful and triggers the public changelog (2.3). If it fails, 2.4 step 8 puts the old server images back and prod is as before.
3. Right away, `bin/deploy prod <id>` from the deploy repo with the `id` from step 0 [skill `tetatet-deploy`, CICD]. Between steps 2 and 3 prod runs the new server with the old web app; keep that gap short. The flag is off, so no soundboard surface shows.
4. If `bin/deploy` fails, it restores the previous app-proxy by itself [DEPLOY `bin/deploy` `apply`]. Then either retry it once, or roll the server back as in 9.2 step 2 so web and server match again. `bin/deploy prod` takes its own `fx snapshot` before it switches [DEPLOY `bin/deploy:66`]. That one is not quiesced and comes after the server images changed, so it is not the rollback point; step 1's is.
5. `https://chat.tetatet.app.br/_health` returns 200 and `version.json` shows `vX.Y.Z`.
6. `changelog.yaml` publishes the notes to https://tetatet.app.br/changelog [A "Releases" 4].

### 7.3 Right after the deploy, flag still off

1. Backfill in prod: one `Backfilled the soundboard permission` line with `failed: 0`, and `backfill:tetatet_soundboard_perm:done` set. Save the line and the key's value: they are the gate evidence [S2 6.2, 4 "The T7 gate" 3]. Retry as in 6.2 if needed.
2. `GET /tetatet/soundboard/@me` on prod returns 404 `SOUNDBOARD_DISABLED`, and no button shows [S1 5.3.1].
3. In an existing community, @everyone shows "Use soundboard" checked [S2 5.3.3].

### 7.4 Enable

Don't enable for everyone before 7.3 step 1 is clean. With the bit missing, existing communities would be denied [S2 4].

1. **Test accounts first, if the owner wants that.** Only possible through a rule whose user-trait filter matches them (5.4 step 2, 2.2 item 3).
2. **Everyone.** Only with the owner's go and all three gate items on record [S2 4, 6.5]: the 5.11 latency results (or merged fixes), the 5.12 matrix with every row `done` or `deferred` with approval and date, and the 7.3 step 1 evidence. Then, in `https://chat.tetatet.app.br/admin/limit-config`, set "Soundboard (Tetatet)" on in the default rule and in any premium rule, and save [S2 6.4]. No redeploy.
3. **Smoke test in prod**, with two consenting accounts: `GET @me` returns 200, a DM play is heard by the other side, and a community play in an existing community is heard [S1 5.3.4, S2 5.3.4]. Prod has voice [DEPLOY `log/Q12-Q13.md`].
4. **Next morning in prod.** Repeat 5.10 steps 1 to 3 and 5. Expect the full-table-scan warns around 04:40 UTC [S4 6.7].

### 7.5 Later, not part of this run

The T7 PR (`feat(soundboard): turn the soundboard on by default (#224)`, branch `feat/224-s2-flag-default`) changes the code default. It ships in a release after this one, from `main`, with the same three gate items in its body [S2 4, 6.5]. After it ships, check that a fresh account with no rule gets 200 on `@me`. If it gets 404, the stored limit config pins the old default: set the flag to 1 in the default rule (and any premium rule) and check again [S2 6.4]. Removing the flag is a later follow-up [D 2.15].

---

## 8. Monitoring

The plans define log lines and the counts inside them. They define no metrics, dashboards or alerts. Nothing reads these lines today: the deploy repo's `bin/health.sh` checks container state and probes, not log content [DEPLOY `bin/health.sh`]. Every line below is in the `api` service's log, except 8.3, because the worker runs inside `api` (2.1 item 3).

### 8.1 API

| Message | Level | When | Fields |
|---|---|---|---|
| `soundboard play dispatched` | info | every accepted play | `play_id`, `channel_id`, `recipients`, `settled`, `pending`, `accepted_ms`, `dispatch_start_ms`, `settle_ms` per user, `dispatch_ms` [S1 T4 step 14]; `guild_id`, `roster_entries` [S2 2.7]; `trending_scope` [S4 2.10] [CODE `SoundboardPlayService.ts:240`] |
| `soundboard recipient settled` | info | each recipient's dispatch settles | `recipient_id`, `settle_ms` [CODE `SoundboardFanout.ts:26`] |
| `soundboard dispatch failed` | warn | a recipient's dispatch failed; delivery is best effort | `recipient_id`, `settle_ms` [CODE `SoundboardFanout.ts:21`] |
| `Soundboard eviction failed` | warn | proxy evict call failed; the tombstone still blocks the fetch | [CODE `SoundboardEvictClient.ts:19`] |
| `Soundboard upload cleanup failed after insert` | error | upload stored but a cleanup failed; the sweep repairs it | `soundId` [CODE `SoundboardSoundService.ts:168`, FR1 2] |
| `Soundboard quota commit failed` | error | quota commit failed after an upload | [CODE `SoundboardSoundService.ts:173`, `SoundboardGuildSoundService.ts:154`] |
| `soundboard user state not delivered` | error | a favorite, pin or volume publish failed and its retry job couldn't be queued | [CODE `SoundboardUserStateService.ts:140`] |
| `Soundboard guild purge failed` | error | a community deletion couldn't delete one sound; afterwards the job throws `SoundboardGuildPurgeError` and fails, which shows as a failed or dead-lettered `guildProcessDeletion` | `guildId`, `soundId` [CODE `SoundboardGuildSoundService.ts:221-226`] |
| `Soundboard account sound deletion failed`, `Soundboard account deletion left unfinished sounds` | error | account deletion couldn't delete a sound; the deletion job fails and retries | `userId`, `soundId` or `soundIds` [CODE `SoundboardAccountDeletion.ts:71,86`] |
| `Soundboard late account cleanup failed` | error | a write raced an account closure and its cleanup failed; the settle pass retries | `userId` [CODE `SoundboardAccountDeletion.ts:99`] |

Watch for: `soundboard dispatch failed` in bursts, 503 `SOUNDBOARD_UNAVAILABLE` responses (KV, gateway RPC or probe failures, all fail closed [S1 2.4, S2 2.4]), and `pending > 0` in the dispatch line, which means recipients took longer than 250 ms [S1 T4].

### 8.2 Worker (inside `api`)

| Message | When (UTC) | What to check |
|---|---|---|
| `Soundboard object sweep completed` | 04:25 daily | counts; from Slice 5 also `accountsSettled`, `accountsPending`, `accountSettleErrors` [CODE `SweepSoundboardObjects.ts:157`, S5 2.13] |
| `Soundboard stuck deletion failed`, `Soundboard retention purge failed`, `Soundboard retention listing failed`, `Soundboard orphan sweep failed` | during the sweep | each names a sound, day or hash; it retries the next night [CODE `SweepSoundboardObjects.ts:97,127,133,154`, S1 T5] |
| `Soundboard account settle failed`, `Soundboard account settle pass failed` | during the sweep | `userId`, `attempts`; retried every night [CODE `SoundboardAccountDeletion.ts:124`, `SweepSoundboardObjects.ts:79`] |
| `Pruned soundboard references` | 04:40 daily | `users`, `favoritesRemoved`, `pinsCleared`, `guilds`, `blocksRemoved`, `skipped`, `errors` [S4 T5, CODE `PruneSoundboardReferences.ts:29-45`]. `errors` and `reportRowErrors` must be 0. From Slice 5 also `reportRowsLinked`, `reportRowsRemoved`, `notesWritten`, `evidenceCopied`, `evidencePending`, `evidenceLost`, `evidenceCleared`, `reportRowErrors` [S5 2.9, CODE `PruneSoundboardReferences.ts:221`] |
| `Soundboard user reference prune failed`, `Soundboard block prune failed`, `Sound report scan failed`, and report row errors with `reason: 'unlinked'`, `'ambiguous'` or `'pin_expired'` | 04:40 | `ambiguous` lists candidate report IDs to match by hand [S5 2.9, CODE `PruneSoundboardReferences.ts:55,81,190`] |
| `Postgres KV full table scan` | warn, 04:40 | expected, one per scanned soundboard table [S4 6.7, S5 5.3.6] |
| `Soundboard quota reconciliation completed` | 04:55 daily | `set`, `busy`, `changed`, `errors`, `unknown`. `errors` and `unknown` must be 0 [CODE `ReconcileSoundboardQuotas.ts:10,26`, S3 5.3.10] |
| `Soundboard quota reconciliation failed` | 04:55 | names the scope [CODE `ReconcileSoundboardQuotas.ts:23`] |
| `Backfilled the soundboard permission` | worker startup, once | `guilds`, `updated`, `alreadySet`, `noEveryone`, `skipped`, `failed`, `reapplied`. `failed` must be 0 [S2 T3] |
| `Failed to backfill the soundboard permission`, `Reapplying the soundboard permission` | during the backfill | `guildId` [CODE `BackfillSoundboardPermission.ts:74,165`] |
| `Dropped the soundboard permission backfill job, jobs stream is at its limit` | worker startup | the backfill didn't queue (6.2) [CODE `BackfillSoundboardPermission.ts:38`] |
| `Soundboard account data deleted` | account deletion | `soundsDeleted`, `alreadyDeleted` [CODE `SoundboardAccountDeletion.ts:89`] |

### 8.3 Gateway and media proxy

- **Gateway.** A warning with `method` and `bytes` when a `voice.get_voice_states_for_channel` reply exceeds 1 MiB and is replaced by `response_too_large` [S2 2.10]. Any occurrence opens the follow-up issue from S2 2.10.
- **Media proxy.** One `tracing` info line per soundboard fetch, `target: "tetatet_soundboard"`, message `soundboard fetch`, fields `sound_id`, `user_id`, `status`, `cache` (`hit`, `miss` or `none`) and `reason` (`ok`, `malformed`, `forged`, `expired`, `tombstoned`, `missing`, `storage_error`, `hash_mismatch`) [S1 T6 step 8, CODE `fluxer_media_proxy/src/server/routes/tetatet/soundboard/mod.rs:266`]. The line never holds `hm=` with a value. Seeing one is a bug to report [S1 5.3.7.2]. A run of `storage_error` means the tombstone HEAD to R2 is failing, so every fetch is refused [S1 T6 step 5a].

### 8.4 Client (debug level, devtools)

`Soundboard play triggered` with `play_id` and `trigger_ms` on the sender, and a playback line with `receive_ms` and `start_ms` on listeners [S1 T8 "Timing", T10; CODE `SoundboardPlayFlow.ts:55`, `SoundboardPlaybackEngine.ts:235-236`]. Client logs never carry the signed URL [S1 T8 "Errors"].

---

## 9. Rollback

### 9.1 Turn the flag off first

In the Limit Config page of the affected environment, set "Soundboard (Tetatet)" off in the default rule and in every premium rule, and save. Premium rules combine with max, so the default rule alone isn't enough [S2 6.4]. Check: `GET /tetatet/soundboard/@me` returns 404 `SOUNDBOARD_DISABLED`, and the button is gone [S1 5.3.10]. This needs no redeploy and keeps all data. For most problems this is the whole rollback.

Worker jobs keep running with the flag off: the backfill, the three daily crons and the account-deletion step don't check it [S2 6.2, S5 2.13 "The account path skips the flag"].

### 9.2 Version rollback

Only if the flag being off isn't enough, for example if the release breaks something outside the soundboard.
Turn the flag off first (9.1), so no soundboard surface shows while web and server differ. Then web app first, server right after: the old web app against the new server shows nothing new, while the reverse shows the "Use soundboard" permission (2.3).
1. Web app: `gh workflow run deploy.yaml -f environment=prod -f version=<previous vX.Y.Z>`, then `bin/deploy prod <id>` [A "Releases" 3, skill `tetatet-deploy`]. Same for UAT with `environment=uat`. `bin/deploy` marks that deployment successful as soon as the web app switches, before step 2; write in the deploy repo log that the server rollback follows.
2. Server images, at once: put back the `images.lock` and overlay lines recorded in 7.1 step 5 (the upstream refs), then `bin/fx up --no-deps api worker gateway media-proxy`, as in 2.4 "Apply to a stack" step 8, check the running containers (4 step 6), and remove `images.lock.prev` and `overlay/fork.compose.yml.prev` as in 2.4 step 9. Undoing this rollback later means a full redeploy through 2.4, not `fx app-image --revert`.
3. Rolling back past Slice 5 leaves report pins and evidence that need the one-off scripts in 9.4, which don't exist yet (2.2 item 8). Until they do, such a rollback leaves storage behind that nothing cleans; the owner accepts that in 7.1 or has the scripts written first.
4. If the release damaged data, restore the quiesced snapshot from 7.2 step 1 with `<prod dir>/bin/fx rollback <dir>`. Owner's call only. It stops the stack and restores Postgres, Valkey and JetStream to the moment before any image changed [DEPLOY `bin/fx` `rollback`]. Every write since then is lost, soundboard or not, and so is every job queued since then. Meilisearch is always emptied [DEPLOY `bin/fx:141-150`]. Don't use the non-quiesced snapshot `bin/deploy` took: it has no `nats.tar`, so a rollback to it empties JetStream as well.
   - Before the rollback, save outside the VPS what can't be rebuilt afterwards: the admin jobs list (`<admin>/jobs`, queued and running) and the accounts and communities that were scheduled for deletion since the snapshot. `tetatetPublishSoundboardUserState` jobs have no ledger entry [CODE `SoundboardUserStateService.ts:134-138`]; they are lost, and clients refetch their state on the next gateway reconnect [S4 5.3.3].
   - After it, rebuild search with `scripts/e4-search-rebuild.sh` from WSL and check every job completes [DEPLOY `runbook-v2.md:1120-1128`], then have the developers re-trigger the saved deletions.
5. Don't rebuild an old tag, and don't move or delete a `v*` tag [A rule 2, skill `tetatet-deploy`].
6. A bad release is fixed by the next release [A rule 2].

### 9.3 What stays after a version rollback

Nothing is deleted by a rollback of images. The older code doesn't read any of this:
- Rows in Postgres KV (`fluxer_kv`) for the `tetatet_*` tables: sounds, owner index, object refs, retention, policy, backfill markers, favorites, user settings, blocks, report side rows and account settle rows [S1 2.7, S2 2.9, S4 2.5, S5 2.5, 2.13].
- Objects in the cdn bucket under `soundboard/objects/` and `soundboard/tombstones/`, and evidence under `reports/<id>/soundboard/` in the reports bucket [S1 2.7, S5 2.5].
- KV keys under `sb:` and the two `backfill:tetatet_soundboard_perm:*` keys. Play windows, trending and external-play keys expire on their own within 60 s to 8 days, and `sb:guild:purging:*` after 7 days. Quota keys, `sb:q:scopes`, the release markers `{sb:q:*}:r:*`, `sb:deleting`, `sb:retention:done`, `sb:urev:*` and the backfill done key have no TTL [S1 2.8, S4 2.6, S4 6.4, FR3 4]. Older code never reads the release markers or the guild keys; they can stay or be deleted by pattern [FR3 4].
- Bit 42 on stored @everyone roles. Unconfirmed: how the older code treats a stored bit it doesn't know, for example whether a role save strips it. Operator check after a rollback: in a community, open @everyone, save an unrelated change, and read the role back with `GET /guilds/<guild_id>/roles`; note whether the `permissions` value still has bit 42.
- Audit log entries with action types 230 to 235 [CODE `packages/constants/src/AuditLogActionType.ts:42`]. Older app builds show them as "made a change that this version of the app cannot show" [S3 2.1]. Unconfirmed: older API code rejects those values in its action-type schema [S3 2.1 "Why both"], so audit log reads may fail if response validation is on. Operator check after a rollback: open the activity log of a community with soundboard entries; if it fails to load, that's this.
- Queued `tetatetPublishSoundboardUserState` jobs are dropped by older workers as an unknown task type [S4 6.4]. The three crons are registered in memory at worker start from the running code [CODE `CronScheduler.ts`, `WorkerMain.ts:115-121`], so an older worker doesn't schedule them at all.

Re-deploying the soundboard release later picks all of it up again. Favorites, pins and blocks come back [S4 6.4].

### 9.4 Cleanup the plans call for

Only if the soundboard stays rolled back and won't be redeployed soon:
1. **Slice 3, rollback to a version with Slice 1-2 code only.** Before anything else, remove every `guild:*` and `def:*` member from `sb:q:scopes`. The older reconcile job doesn't know those prefixes [S3 6.4]. With `bin/fx exec -T valkey valkey-cli`: `SMEMBERS sb:q:scopes`, then `SREM sb:q:scopes <member>` for each `guild:` and `def:` member. Not needed when rolling back past Slice 1, because no reconcile job runs then.
2. **Slice 5, report pins.** A pin row in `tetatet_sound_object_ref` keeps its object from the orphan sweep for as long as the row exists, and older code never deletes pins. Delete the ref row `(hash, pin_id)` of every `tetatet_sound_report` row with a one-off script against Postgres KV, then drop the side rows. Redeploying Slice 5 lets the prune do it instead [S5 6.6].
3. **Slice 5, evidence.** Without the `ReportDeletion.ts` edit, deleting a report no longer deletes `reports/<id>/soundboard/`. List that prefix in the reports bucket and delete objects whose report no longer exists (the admin report page returns 404). Redeploying fixes this going forward but doesn't clean up what was missed [S5 6.6].
4. **Slice 5, account deletion.** Older code never reads the settle rows. An account deleted while the older code runs keeps its personal sounds. After a redeploy, run the 6.5 step 3 script for that window.
5. **Slice 4.** No cleanup [S4 6.4].
6. **Full removal of soundboard data** (rows, objects, keys, bit 42). The plans give no procedure for this. Unconfirmed. Don't attempt it without one.

---

## 10. Known limits and residual risks

1. **Lua untested in CI.** CI has no Valkey, so the dedupe, quota, window, trending, revision and release-marker scripts run for real only in local docker and in UAT [S1 T2, D 6.5, FR3 4]. Sections 5.5 step 4, 5.6 step 5, 5.7 steps 7 and 10 are their first real test.
2. **Erlang and Rust compile only in CI.** WSL can't build the media proxy or run the full gateway checks [D 5, S1 5.2, FR2 "Checks"].
3. **Latency is measured with bots.** Bots don't decode or play, so the skew figure is a lower bound [S1 T11].
4. **Screen share** may let a viewer hear a sound twice through captured system audio. The event guarantee doesn't cover it, and #266 doesn't change it [D 4, S1 5.3.9, section 1.2].
5. **Role-save race, accepted in Slice 2.** A role write whose read and write sit more than 10 s apart and straddle the backfill's write can still drop bit 42. A removal inside the settle window is re-applied once, even if a moderator meant it. Both show in the role editor and can be fixed by hand [S2 T3 "Residual, accepted"].
6. **Bots and scripts** that create a role with explicit permissions, without the `soundboard_permission` client feature, never get bit 42 on that role [S2 2.1].
7. **Guild with no @everyone role.** The client may show the button and the server answers 403 [D 6.2, S2 2.1].
8. **DM second device.** In a DM call only the latest device to join counts as in the call. An earlier device gets `SOUNDBOARD_NOT_IN_CALL` [D 6.2].
9. **Replay.** Any holder can replay a signed URL until it expires, within 5 minutes [I "Delivery"].
10. **Best-effort delivery.** At most once per listener. Events missed across a re-identify are gone, and events older than 2 s are dropped [I "Playback", D 4].
11. **Roster size.** Roster replies over 1 MiB (about 4,000 connections in one channel) fail closed with 503 [S2 2.10].
12. **Audit entries** are best effort, as upstream's emoji and sticker writers are. A crash between the change and the record loses that entry [S3 2.8, FR4 3].
13. **Trending** misses a play if the process crashes between acceptance and the stats write [S4 2.10].
14. **Report evidence.** A copy that keeps failing ends `lost` once its pin expires. A failed delete is retried every night until it succeeds [FR5 1]. A report whose profile snapshot was null keeps its clip until the report is deleted. Context expiry deletes the clip and marks the row `cleared` [S5 2.8, 2.9]. The admin panel has no player [S5 7].
15. **KV loss.** Receipts live only in KV. After a flush, listeners can report only sounds they can play in their current call until they hear one again. Trending and the recently-played list restart empty [S5 6.5, S4 6.5]. A flush also drops the release markers, so a deletion replayed after a flush could release a quota twice; the 04:55 reconcile corrects the counter from the database [S1 T5].
16. **Self-hosted Cassandra** is not supported for the soundboard tables [D 6.2 fact 11].
17. **OpenAPI files** (`openapi.json`, `openapi-admin.json`) lack the new permission bit and routes until a later regeneration [S2 7].
18. **UAT LiveKit has no TURN** [DEPLOY `log/UAT-voice.md`]. A client behind a strict network may fail to join a UAT call. That is a UAT setup limit, not a soundboard bug.
19. **Flag default off in code.** Every new environment or reset limit config starts with the soundboard off until T7 ships or a rule turns it on [FR2 1-2, S2 6.4].
20. **Release markers grow** by one key per deleted sound scope until the 30-day retention purge clears them [FR3 2].
21. **Server images** are built and applied by hand until the follow-up issue ships (2.4). A hand step can be skipped; 4 step 6 is the check that catches it.

---

## 11. Local environment notes

Not needed for the deploy. For whoever picks up the code.

- **WSL apt is broken.** `libcurl4-openssl-dev` (amd64) conflicts with the installed i386 copy over `/usr/bin/curl-config`, so apt reports unmet dependencies. Don't run apt installs as part of this deploy.
- **Media proxy doesn't build locally.** `cargo check -p fluxer-media-proxy` panics in `build.rs:108` because pkg-config finds no `vips`, and `libavformat`, `libyuv` and hdf5 are missing too [D 6.1 item 4, FR2 "Checks"]. Don't install system packages without the owner's OK [S1 T6]. The signature code is tested in a scratch crate [S1 T6].
- **Rust 1.98.1** is installed now [S2 conventions]. Older notes that say 1.93.1 [D 5] are out of date. Full `pnpm -C fluxer_app typecheck` may still fail in wasm codegen. The fallback is the baseline gate script at `$HOME/.cache/tetatet-224/tc-gate.sh` [S2 conventions].
- **pnpm** is `~/bin/pnpm` 11.27.0. `corepack pnpm` crashes on this Node 22 with `ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING` [FR3 "Checks after the fixes"].
- **Erlang** runs through docker `erlang:28` [S2 conventions].
- **Valkey** for the Lua contract suite runs through docker `valkey/valkey:8.1` on `127.0.0.1:56379` (2.1 item 9).
- **Node 22** locally. Twelve upstream tests in `HarvestUserData.test.ts` and `ThreadMaintenanceSweeps.test.ts` fail with `fs.promises.mkdtempDisposable is not a function`, which needs a newer Node. Unrelated to the soundboard [FR2 "Checks", FR5 "Checks"].
- **Git from Windows.** Run git inside WSL (`wsl.exe -d Ubuntu-26.04 -- bash -l <script>`), not against the `\\wsl.localhost` path.

---

## Appendix: unconfirmed items

### A.1 The first draft's 21 items

| # | Item | Status | Where it is now |
|---|---|---|---|
| 1 | `bin/fx` invocation for logs and `valkey-cli`, Valkey password | Resolved. Forms from the deploy repo's scripts; no Valkey password; the worker runs inside `api` [DEPLOY `scripts/uat-voice.sh`, `compose/x/docker-compose.yml:61,351`, `bin/settings.env`] | 2.1 item 3 |
| 2 | Admin base URL for UAT and prod | Resolved. `https://uat.tetatet.app.br/admin`, `https://chat.tetatet.app.br/admin` [DEPLOY `compose/x/docker-compose.yml:53,276`] | 2.1 item 4 |
| 3 | Whether UAT voice is on | Resolved. On since D29, 2026-10-29 [DEPLOY `log/UAT-voice.md`]. A pre-flight check remains | 2.1 item 8 |
| 4 | Recorded docker Valkey runs | Resolved. Slice 3 only [FR3]. The others need a run before merge | 2.1 item 9, 3 step 5 |
| 5 | One release or one per slice | Open. Owner decision | 2.2 item 2 |
| 6 | T7 gate for a default-rule enable | Open. Owner decision | 2.2 item 3, 7.4 |
| 7 | A user trait to limit the flag to test accounts | Open. Check the rule editor's trait list | 5.4 step 2 |
| 8 | Live NATS `max_payload` | Resolved from config: no override, so the 1 MiB default [DEPLOY `compose/x/docker-compose.yml:367-371`]. Verify live with `varz` | 2.2 item 6 |
| 9 | Release version | Open until #293 merges. #267 reads `v1.3.0` today | 3, last paragraph |
| 10 | UAT API base and token header | Resolved. `https://uat.tetatet.app.br/api/v1`, `Authorization: <token>`, no Access headers [DEPLOY `scripts/uat-lib.sh:45`, `decisions.md` D20] | 5 intro |
| 11 | Role PATCH URL | Resolved. `PATCH /guilds/<guild_id>/roles/<role_id>` [CODE `GuildRoleController.ts:128-129`] | 5.3 step 6 |
| 12 | Worker restart command | Resolved. `bin/fx restart api` [DEPLOY `log/E4.md:138`] | 2.1 item 3, 5.1, 6.2 |
| 13 | UAT reports bucket | Resolved. `tetatet-uat-media-reports`; prod `tetatet-media-reports` [DEPLOY `uat/settings.env`, `bin/settings.env`] | 5.9 step 2, 7.1 |
| 14 | Cron timezone | Resolved. Process local time [CODE `CronScheduler.ts:85-86`], no `TZ` set, so UTC. Verify once with `date` | 5.10 |
| 15 | Claim key after a dropped job | Resolved. The queue function deletes it [CODE `BackfillSoundboardPermission.ts:33-38`] | 6.2 |
| 16 | Re-enqueue a dead-lettered community deletion | Open. No requeue route in the admin API [CODE `JobsAdminController.ts`]. Hand the job to the developers | 6.3 |
| 17 | Whether anything scrapes the log lines | Resolved. Nothing does; `bin/health.sh` checks containers only [DEPLOY] | 8 |
| 18 | Older code and stored bit 42 | Open. Operator check after a rollback | 9.3 |
| 19 | Older API and audit actions 230 to 235 | Open. Operator check after a rollback | 9.3 |
| 20 | Crons under an older worker | Resolved. Registered in memory from the running code, so an older worker doesn't schedule them [CODE `CronScheduler.ts`, `WorkerMain.ts`] | 9.3 |
| 21 | Full removal of soundboard data | Open. No procedure exists | 9.4 step 6 |

### A.2 New items found while resolving the above

| # | Item | Status | Where |
|---|---|---|---|
| 22 | The pipeline builds only the web app; the API, gateway and media proxy run upstream images | Resolved for now by the manual procedure in 2.4; the pipeline change is the follow-up issue | 2.4 |
| 23 | Whether the fork's server code runs next to the upstream `messages`, `users` and other pinned services | Resolved. All pinned upstream images come from `7e30e95`, the commit `tetatet/UPSTREAM` names, and the fork changed none of those services. Re-checked each release | 2.4 "Version alignment" |
| 24 | UAT access is a WAF IP allowlist, not Cloudflare Access; `AGENTS.md` and `cicd.md` say otherwise | Resolved for this runbook [DEPLOY `decisions.md` D20]. The two docs need a fix in their own PR | 2.1 item 5 |
| 25 | The latency harness requires Access variables UAT doesn't use | Resolved with placeholders. The harness and its README should drop the requirement in a later PR | 2.1 item 7 |
| 26 | `cicd.md` says voice is off in UAT | Out of date since D29. Fix in its own PR | 2.1 item 8 |
| 27 | What an upstream server does with a role save carrying bit 42, sent by the new web app | Open. Avoided by applying server images before the web app on each stack | 2.4 "Order" |
| 28 | Whether UAT and prod run the API in self-hosted mode, which "immediate" admin deletion needs | Open. The admin panel answers it in 5.9 step 8 | 5.9 step 8 |

### A.3 Adversarial review dispositions

Review by OpenAI `gpt-5.6-sol` (reasoning high, read-only), prompted to check the runbook against both repos. Each finding was checked against the code before it was applied.

| # | Severity | Finding | Disposition |
|---|---|---|---|
| 1 | blocker | 2.3 admits there is no server-image procedure, yet the runbook still merges and releases first; the new web app also shows "Use soundboard" in permission editors against an old server | Accepted. Verified `PermissionUtils.ts:319-392` and the upstream constants. Only #279 merges before 2.3 is solved; server images become a precondition for merging the slices (intro, 2.3, 3, 4) |
| 2 | blocker | In prod, `bin/deploy` marks success and the changelog publishes before server images are applied | Accepted. Verified `bin/deploy:155-163` and `changelog.yaml`. Server images now go first in 4 and 7.2, and 2.3 requires the procedure to verify digests before success is marked |
| 3 | blocker | `fx rollback` from the deploy's snapshot empties JetStream and Meilisearch, which 9.2 didn't say | Accepted. Verified `bin/fx` and `bin/deploy:65-66`. 9.2 step 3 now states the losses, the search rebuild and the lost-job follow-up |
| 4 | major | Deleting the claim key and restarting while the failed backfill job is still being redelivered starts a second concurrent run | Accepted. Verified the throw and `maxDeliver: 25`. 6.2 now waits for redeliveries and allows the manual retry only once the job is gone |
| 5 | major | 5.5 step 3 tested deletion with an already expired URL | Accepted. Step 3.3 now uses a fresh URL |
| 6 | major | 5.9 step 3 never gave C a receipt for X before the deletion | Accepted. Verified `SoundboardReportService.ts:58-86`. C now hears X in the group DM first |
| 7 | major | 5.9 step 8 had no way to run the deletion inside the 336 h grace period | Accepted. Uses admin "immediate" deletion, with the 14-day fallback; self-hosted mode added as item 28 |
| 8 | major | The reconcile line has no scope names and has an `errors` counter the runbook ignored | Accepted. 5.10 step 2 and 8.2 now require `errors: 0` and check `sb:q:scopes` directly |
| 9 | minor | `SoundboardGuildPurgeError` is an exception, not the log message | Accepted. 8.1 and 6.3 now name `Soundboard guild purge failed` |
| 10 | minor | `$PNPM` was never set in the Valkey command | Accepted. Uses `~/bin/pnpm` |

Second pass on the revision (same model and settings), because the first raised blockers:

| # | Severity | Finding | Disposition |
|---|---|---|---|
| 1 | blocker | The revision still allowed a written waiver to ship the web app against the old server, and section 1 still said users see nothing | Accepted. Waiver removed from the intro, 2.3 and 3; section 1 now names the visible permission |
| 2 | blocker | Merging the release PR deploys the web app to UAT at once, so "server images first" can't be enforced, least of all with `DEPLOY_AGENT=on` | Accepted. Verified `release.yaml:183-193`. 2.3 and 4 step 3 now require either one deployment carrying every digest or server images on UAT before the merge with `DEPLOY_AGENT` off |
| 3 | blocker | `fx check` reads the compose config, not running containers | Accepted. Verified `bin/fx:52-69`. 2.3 corrected; 4 step 6 inspects each running container's image |
| 4 | blocker | The prod snapshot came after the server images changed and wasn't quiesced | Accepted. 7.2 step 1 takes `fx snapshot --quiesce` before any image changes and checks for `nats.tar`; 9.2 step 4 restores that one |
| 5 | major | Lost one-off jobs can't be listed after the restore, user-state publishes have no ledger, and evidence copies aren't queued jobs | Accepted. 9.2 step 4 saves the jobs list and pending deletions before the rollback and drops evidence copies from the list. Verified `SoundboardUserStateService.ts:134-138` |
| 6 | major | The Slice 5 rollback scripts don't exist, yet prod could go ahead | Partly accepted. 7.1 step 6 requires the scripts or the owner's written acceptance. Not made an absolute block: the leftovers are stored objects and rows, not exposure, and the flag rollback in 9.1 doesn't need them |
| 7 | major | UAT bucket privacy wasn't checked before test audio goes up | Accepted. 4 step 7 |
| 8 | minor | Prune summary has `guilds`, `blocksRemoved` and `errors`, which the runbook ignored | Accepted. Verified `PruneSoundboardReferences.ts:29-45`. 5.10 step 3, 6.4 and 8.2 updated |

The second pass ended with every finding applied or answered above.

Third pass, on the new section 2.4 and the steps that call it (same model and settings):

| # | Severity | Finding | Disposition |
|---|---|---|---|
| 1 | blocker | Prod has no tracked effective `images.lock`; the tracked release lock is verified upstream metadata | Accepted. Verified with `git ls-files` and `verified.sha256`. 2.4 step 2 edits prod's lock on the VPS only, records it in the log, and leaves the release lock alone |
| 2 | blocker | The source archive on a private GitHub Release doesn't reach users; `bin/publish-desktop --source` does | Accepted. Verified in `cicd.md` "Source archive". 2.4 "Order" step 3 publishes it before any server image runs |
| 3 | major | The build block had no strict mode, so a failed build could fall through to an old digest; the digest came out JSON-quoted | Accepted. Now a script with `set -Eeuo pipefail`, input checks and a digest format check |
| 4 | major | It widened the `gh` token with `write:packages` and logged into the default Docker config | Accepted. Uses a separate `ghcr-push` secret through `with-secret` and a throwaway Docker config with an `EXIT` trap. The secret is a new owner item (2.2 item 1) |
| 5 | major | Prod server images changed before the deployment was queued; rollback order was unclear | Accepted. 7.2 step 0 queues the prod deployment first, step 3 follows step 2 at once, step 4 covers a `bin/deploy` failure. 9.2 turns the flag off, rolls the web app back first, then the server |
| 6 | major | A manual server change leaves `images.lock.prev` stale for `fx app-image --revert` | Accepted. Verified `bin/fx:175-178,217-223`. 2.4 step 9 and 9.2 step 2 remove the `.prev` pair, so a stale revert refuses instead of half-applying |
| 7 | minor | The alignment check read `UPSTREAM` from the checkout, not the tag | Accepted. Uses `git show vX.Y.Z:tetatet/UPSTREAM` and the manifest's `source_sha` |
| 8 | minor | A 336 MB archive went to `/tmp`, which is RAM-backed here | Accepted. `git archive` now streams into each build. The local proof builds in A.4 had used `/tmp` before moving to `~/.cache/tetatet-224` |
| 9 | minor | Said it matched the app image's provenance mode but used `mode=max` | Accepted. Now `mode=min`, as `release.yaml` |

### A.4 Local build proof for 2.4

Built on 2026-11-04 in WSL through Docker Desktop's `docker.exe`, from `tet-a-tet/ci/224-soundboard-preview` at `d1a547cb5` (the whole stack plus #279), context fed with `git archive` on stdin, build args `BUILD_VERSION=2026.1104.0`, `SOURCE_SHA` and `SOURCE_DATE` as in 2.4. Not pushed.

| Image | Result | Time | Size | Smoke check |
|---|---|---|---|---|
| `fluxer_api/Dockerfile` | built | 199 s | 689 MB | `node` finds `dist/AppEntrypoint.js` in the image |
| `fluxer_media_proxy/Dockerfile` | built on the third attempt | 110 s for the last attempt, reusing layers | 354 MB | `fluxer-media-proxy --help` runs |
| `fluxer_gateway/Dockerfile` | not built locally | | | CI's `gateway` job compiles it on every PR |

Media proxy attempts: the first failed in `install-native-deps.sh` with `curl: (7) Failed to connect to ffmpeg.org port 443 after 21252 ms`, while ffmpeg.org answered from WSL and Windows a minute later. The second was killed when WSL restarted. The third finished. So a transient ffmpeg.org outage stops this build, and the operator should retry it rather than treat it as a code failure. The build downloads FFmpeg and libheif source at build time [CODE `fluxer_media_proxy/tools/install-native-deps.sh:9-13`].

Command used, per service: `git archive --format=tar <ref> > ctx.tar`, then `docker.exe build --progress=plain -f fluxer_<svc>/Dockerfile --build-arg BUILD_VERSION=... --build-arg SOURCE_SHA=... --build-arg SOURCE_DATE=... -t tetatet-<svc>:preview-local - < ctx.tar`.
