# Soundboard UAT latency measurement

Run this on a machine with Node 22 or later. The built-in WebSocket must send custom upgrade headers. The harness tests this with dummy headers on a local loopback server and stops if the runtime drops them or the probe cannot run. It uses no packages.

Create 23 UAT user accounts, add them and real clients A and B to a group DM, and enable the soundboard flag for all 25. Put the 23 distinct user tokens in a file outside the repository, one per line. Keep that file private. A starts the call and B joins before the harness starts. The bots use gateway voice state only; they do not connect to LiveKit.

Set these variables in the operator's shell, without saving them in the repository:

- `SB_API_BASE`: UAT API base URL, including its API prefix.
- `SB_GATEWAY_URL`: UAT gateway WebSocket URL.
- `SB_CHANNEL_ID`: group DM channel ID.
- `SB_BOT_TOKENS`: path to the token file.
- `SB_ACCESS_CLIENT_ID` and `SB_ACCESS_CLIENT_SECRET`: Cloudflare Access service token for UAT.

Run `node tetatet/scripts/soundboard-latency/harness.mjs --no-cache` for the uncached run. Omit `--no-cache` for the cached run. The harness connects the bots, samples each clock three times over at least 60 seconds, then waits another 60 seconds. When prompted, play a roster-check sound from A. All bots must receive the same play. Find that play ID in the API `soundboard play dispatched` log and confirm `recipients: 25` at the prompt. The harness cannot verify the API log itself.

For the cached run, play the chosen sound once when prompted to warm all 23 bot caches. Then play 20 sounds from A when prompted, at most 10 per minute. For the uncached run, clear B's Cache Storage `tetatet-soundboard-v1` and reload B before each play. For the cached run, use the same sound for all 20 plays. The bots fetch it during the warm-up and reuse its bytes for the measured plays.

Standard output contains one JSON line per bot and play, followed by a summary. Save it outside the repository. A row's `fetch_status` is an HTTP status, `cached`, or `error`; a failed fetch has `ready_ms: null` and makes the run fail. Times use the bot's lowest-RTT server clock sample. The summary reports bot receive and ready latency relative to `issued_at`, and bot-only ready-time spread. These are diagnostic numbers, not the requested trigger-to-start or full call skew.

Join rows by `play_id` with A's `trigger_ms`, the API dispatch log, and A's and B's `receive_ms` and `start_ms`. Compute trigger-to-start p95 for A and B, trigger-to-ready p95 across the bots, and p95 of each play's spread across A's and B's start times and all bot ready times. Bots do not decode or play audio, so their ready time precedes a real start time. State that the skew is a lower bound and report B's `start_ms - receive_ms` alongside it.
