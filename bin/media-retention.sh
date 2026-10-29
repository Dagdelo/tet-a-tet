#!/usr/bin/env bash
# media-retention.sh LOCAL LISTING QUAR [--dry-run] (D22): local retention for the WSL copy of one media bucket.
# LOCAL is the copy, LISTING a file with every key R2 holds for the bucket (rclone lsf -R --files-only), QUAR the
# bucket's quarantine. A file in LOCAL whose key is not in LISTING moves to QUAR/<UTC date>/<key>. A QUAR/<date>
# directory more than RETAIN_DAYS (30) days old is deleted, so a file removed from R2 stays here 30 days.
# Guard: if more than MAX_MOVE (20) files and more than MAX_PCT (5) percent of LOCAL would move in one run, nothing
# moves and it exits 3, so an empty or truncated listing can't empty the copy. RETAIN_FORCE=1 accepts one such run.
# RETAIN_TODAY=YYYY-MM-DD stands in for today's UTC date (selftest).
set -Eeuo pipefail; umask 077; export LC_ALL=C
[ $# -ge 3 ] && [ $# -le 4 ] || { echo "usage: media-retention.sh LOCAL LISTING QUAR [--dry-run]" >&2; exit 2; }
L=$1 LST=$2 Q=$3 dry=${4:-}
[ -z "$dry" ] || [ "$dry" = --dry-run ] || { echo "unknown flag $dry" >&2; exit 2; }
[ -f "$LST" ] || { echo "no listing $LST" >&2; exit 2; }
days=${RETAIN_DAYS:-30} max=${MAX_MOVE:-20} pct=${MAX_PCT:-5}
today=${RETAIN_TODAY:-$(date -u +%F)}; now=$(date -u -d "$today" +%s)
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
say() { echo "retention $(basename "$L"): $*"; }
mkdir -p "$L"
find "$L" -type f ! -name '*.partial' -printf '%P\n' | sort -u > "$T/local"   # rclone renames .partial files when done
sort -u "$LST" > "$T/r2"
comm -23 "$T/local" "$T/r2" > "$T/gone"
nl=$(wc -l < "$T/local") nr=$(wc -l < "$T/r2") ng=$(wc -l < "$T/gone")
if [ "$ng" -gt "$max" ] && [ $((ng * 100)) -gt $((pct * nl)) ] && [ "${RETAIN_FORCE:-}" != 1 ]; then
  say "refused: $ng of $nl local files are missing from the R2 listing ($nr keys), more than $max files and $pct%." \
      "Nothing moved. Check the listing, then rerun with RETAIN_FORCE=1." >&2
  exit 3
fi
while IFS= read -r k; do
  if [ -n "$dry" ]; then echo "would move: $k"; continue; fi
  mkdir -p "$Q/$today/$(dirname "$k")"; mv -f -- "$L/$k" "$Q/$today/$k"
done < "$T/gone"
[ -n "$dry" ] || find "$L" -mindepth 1 -type d -empty -delete
exp=0
for p in "$Q"/*/; do
  [ -d "$p" ] || continue
  n=$(basename "$p")
  t=; [[ $n =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] && t=$(date -u -d "$n" +%s 2>/dev/null) || true
  [ -n "$t" ] || { say "left $n in the quarantine: not a date" >&2; continue; }
  age=$(( (now - t) / 86400 ))
  [ "$age" -gt "$days" ] || continue
  exp=$((exp + 1))
  if [ -n "$dry" ]; then echo "would delete: $n ($age days)"; else rm -rf -- "$p"; fi
done
if [ -n "$dry" ]; then say "dry run: local $nl, r2 $nr, would move $ng, would delete $exp quarantine days"
else say "local $nl, r2 $nr, moved $ng, deleted $exp quarantine days"; fi
