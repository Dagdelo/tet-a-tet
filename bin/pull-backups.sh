#!/usr/bin/env bash
# ~/Projects/tetatet-deploy/bin/pull-backups.sh [--media] [--dry-run], run by ~/.config/systemd/user/tetatet-pull.{service,timer}
# (daily 12:00, Persistent=true) and tetatet-pull-media.timer (daily 12:30, Persistent=true). --dry-run goes with
# --media: no copy, and the retention step only reports what it would move or delete (D22).
set -Eeuo pipefail; umask 077
B=$HOME/backups/tetatet; D=$HOME/Projects/tetatet-deploy
install -d -m 700 "$B" "$B/daily" "$B/pre-upgrade" "$B/media" "$B/media-quarantine"
[ "$(stat -c %a "$B")" = 700 ] && [ "$(stat -c %u "$B")" = "$(id -u)" ] || { echo "$B must be 700 and ours" >&2; exit 1; }
RC=$(ls -1 "$D"/release/*/images.lock | tail -1 | xargs awk -F'\t' '$1=="aux:rclone"{print $2}'); [ -n "$RC" ]
rc() { with-secret tetatet-backup-reader --map R2_KEY=RCLONE_CONFIG_R2_ACCESS_KEY_ID --map R2_SECRET=RCLONE_CONFIG_R2_SECRET_ACCESS_KEY \
  --map R2_ENDPOINT=RCLONE_CONFIG_R2_ENDPOINT --map CRYPT_PW=RCLONE_CONFIG_R2C_PASSWORD --map CRYPT_PW2=RCLONE_CONFIG_R2C_PASSWORD2 -- \
  docker run --rm --user "$(id -u):$(id -g)" -v "$B:/b" -e RCLONE_CONFIG_R2_TYPE=s3 -e RCLONE_CONFIG_R2_PROVIDER=Cloudflare \
  -e RCLONE_CONFIG_R2_NO_CHECK_BUCKET=true -e RCLONE_CONFIG_R2_ACCESS_KEY_ID -e RCLONE_CONFIG_R2_SECRET_ACCESS_KEY -e RCLONE_CONFIG_R2_ENDPOINT \
  -e RCLONE_CONFIG_R2C_TYPE=crypt -e RCLONE_CONFIG_R2C_REMOTE=r2:tetatet-backups -e RCLONE_CONFIG_R2C_FILENAME_ENCRYPTION=off \
  -e RCLONE_CONFIG_R2C_DIRECTORY_NAME_ENCRYPTION=false -e RCLONE_CONFIG_R2C_PASSWORD -e RCLONE_CONFIG_R2C_PASSWORD2 "$RC" "$@"; }
if [ "${1:-}" = --media ]; then
  # copy never deletes locally; media-retention.sh then moves what R2 no longer holds to media-quarantine/ for 30 days
  dry=${2:-}; [ -z "$dry" ] || [ "$dry" = --dry-run ] || { echo "unknown flag $dry" >&2; exit 2; }
  st=0
  for b in tetatet-media tetatet-media-reports tetatet-media-harvests; do
    [ -n "$dry" ] || rc copy "r2:$b" "/b/media/$b"
    rc lsf -R --files-only "r2:$b" > "$B/media-quarantine/$b.lst"   # listed after the copy, so every copied key is in it
    "$D/bin/media-retention.sh" "$B/media/$b" "$B/media-quarantine/$b.lst" "$B/media-quarantine/$b" $dry || st=$?
  done
  exit $st
fi
top=$(rc lsf --dirs-only r2c:)                  # copy fails on a prefix that doesn't exist yet (pre-upgrade/ before the first upgrade)
for k in daily pre-upgrade; do
  grep -qx "$k/" <<<"$top" && rc copy "r2c:$k" "/b/$k"   # everything R2 still holds (14/30 days), so a long WSL outage leaves no gap
done
find "$B/daily" -mindepth 1 -maxdepth 1 -type d -mtime +14 -exec rm -rf {} +
echo "pull ok: $(ls -1 "$B/daily" | wc -l) daily, $(ls -1 "$B/pre-upgrade" | wc -l) pre-upgrade, newest $(ls -1 "$B/daily" | tail -1)"
