#!/usr/bin/env bash
# backup.sh [daily|pre-upgrade]: Neon pg_dump, Valkey RDB, config and a Meilisearch dump to r2c:<kind>/<ts>/. No downtime for daily.
set -Eeuo pipefail; umask 077
KIND=${1:-daily}; case $KIND in daily|pre-upgrade) ;; *) echo "usage: backup.sh [daily|pre-upgrade]" >&2; exit 2;; esac
DIR=/opt/fluxer-tetatet; FX=$DIR/bin/fx; ROOT=/var/backups/tetatet; S=/var/lib/tetatet
exec 8>/run/tetatet-backup.lock; flock -n 8 || { echo "backup already running" >&2; exit 1; }
find "$ROOT" -maxdepth 1 -name '*.partial' -exec rm -rf {} +                 # leftovers of an interrupted run
# Disk budget, in bytes (df -B1G rounds up): the 8 GiB reserve stays free after this run. A run needs about 3x the last
# good backup (the local copy, Meilisearch's dump inside its volume, slack), at least 1 GiB.
last=$(cat "$S/last-backup-bytes" 2>/dev/null || echo 0); need=$(( last * 3 )); [ $need -ge 1073741824 ] || need=1073741824
avail=$(df --output=avail -B1 / | tail -1)
[ "$avail" -ge $(( 8589934592 + need )) ] || { echo "free $avail B < 8 GiB reserve + $need B for this run" >&2; exit 1; }
TS=$(date -u +%Y%m%dT%H%M%SZ); OUT=$ROOT/$KIND-$TS; WORK=$OUT.partial
# rclone from the pinned image: the host's 1.60.1-DEV gets 501 from R2 after every PUT (E5.2). Config is tetatet's own file.
RCI=$(awk -F'\t' '$1=="aux:rclone"{print $2}' $DIR/images.lock); [ -n "$RCI" ]
rclone() { docker run --rm --cgroup-parent tetatet.slice --user 0:0 -v /etc/tetatet/rclone.conf:/config/rclone/rclone.conf:ro \
  -v "$ROOT:$ROOT:ro" "$RCI" "$@"; }
HDR=$(mktemp /run/tetatet-meili.XXXXXX); uid=
cleanup() { local rc=$?; rm -f "$HDR"
  [ -z "$uid" ] || $FX exec -T meilisearch rm -f "/meili_data/dumps/$uid.dump" >/dev/null 2>&1 || true
  [ $rc = 0 ] || rm -rf "$WORK"; exit $rc; }
trap cleanup EXIT
q=(); [ "$KIND" = pre-upgrade ] && q=(--quiesce)
$FX snapshot "${q[@]}" "$WORK"
# Meilisearch dump through its API. The key goes into a root-only header file via a builtin, never into argv;
# the curl image runs as uid 100, so the helper runs as root to read it.
printf 'Authorization: Bearer %s\n' "$(sed -n 's/^MEILI_MASTER_KEY=//p' $DIR/.env)" > "$HDR"
CURL=$(awk -F'\t' '$1=="aux:curl"{print $2}' $DIR/images.lock); [ -n "$CURL" ]
mc() { docker run --rm --user 0:0 --cgroup-parent tetatet.slice --network fluxer_fluxer -v "$HDR:/h:ro" "$CURL" -fsS -H @/h "$@"; }
task=$(mc -X POST http://meilisearch:7700/dumps | jq -er .taskUid)
st=; for _ in $(seq 1 120); do st=$(mc "http://meilisearch:7700/tasks/$task"); case $(jq -r .status <<<"$st") in succeeded) break;; failed|canceled) echo "meili dump failed" >&2; exit 1;; esac; sleep 5; done
uid=$(jq -r '.details.dumpUid // empty' <<<"$st"); [ -n "$uid" ] || { echo "meili dump did not finish" >&2; exit 1; }
$FX exec -T meilisearch cat "/meili_data/dumps/$uid.dump" > "$WORK/meili.dump"; [ -s "$WORK/meili.dump" ]
$FX exec -T meilisearch rm -f "/meili_data/dumps/$uid.dump"; uid=
(cd "$WORK" && find . -maxdepth 1 -type f ! -name 'SHA256SUMS*' -printf '%P\n' | sort | xargs sha256sum > SHA256SUMS.new && mv SHA256SUMS.new SHA256SUMS)
mv "$WORK" "$OUT"
rclone copy "$OUT" "r2c:$KIND/$TS"
rclone cryptcheck "$OUT" "r2c:$KIND/$TS"
du -sb "$OUT" | cut -f1 > "$S/last-backup-bytes"
date -u +%s > "$S/last-backup-$KIND"
ls -1d "$ROOT"/daily-* 2>/dev/null | head -n -1 | xargs -r rm -rf          # keep the newest daily locally
find "$ROOT" -maxdepth 1 -name 'pre-upgrade-*' -mtime +30 -exec rm -rf {} +
# heartbeat: the URL is a secret, so it sits in a root-only curl config (url = "..."), never in argv
[ ! -f /etc/tetatet/hc-backup.curl ] || curl -fsS -m 10 -o /dev/null -K /etc/tetatet/hc-backup.curl || true
echo "backup ok: $KIND/$TS"
