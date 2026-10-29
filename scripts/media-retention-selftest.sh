#!/usr/bin/env bash
# Offline test of bin/media-retention.sh (D22): the mass-removal guard, the quarantine and its 30-day expiry.
# Throwaway directories only. Prints one line per case; .github/workflows/selftests.yaml diffs them.
set -Eeuo pipefail; export LC_ALL=C
R=$(cd "$(dirname "$0")/.." && pwd)/bin/media-retention.sh
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
L=$T/media/b Q=$T/quarantine/b
cnt() { if [ -d "$1" ]; then find "$1" -type f | wc -l; else echo 0; fi; }
run() {  # NAME [ENV=VALUE...] -- ARGS: run the script, print its exit code and the file counts
  local name=$1; shift; local env=(); while [ "$1" != -- ]; do env+=("$1"); shift; done; shift
  local rc=0; env "${env[@]}" bash "$R" "$@" > "$T/out" 2>&1 || rc=$?
  echo "$name: rc=$rc local=$(cnt "$L") quarantine=$(cnt "$Q")"
}
mkdir -p "$L/attachments"
for i in $(seq -w 1 100); do echo "$i" > "$L/attachments/$i.png"; done
(cd "$L" && find . -type f -printf '%P\n') > "$T/all"
run "all keys listed" RETAIN_TODAY=2026-10-01 -- "$L" "$T/all" "$Q"
grep -v -e '^attachments/00[1-3]\.png$' "$T/all" > "$T/lst" || true
run "3 keys gone" RETAIN_TODAY=2026-10-01 -- "$L" "$T/lst" "$Q"
echo "moved file in dated dir: $(cat "$Q/2026-10-01/attachments/001.png")"
: > "$T/empty"
run "empty listing" RETAIN_TODAY=2026-10-02 -- "$L" "$T/empty" "$Q"
head -n 48 "$T/lst" > "$T/half"
run "truncated listing" RETAIN_TODAY=2026-10-02 -- "$L" "$T/half" "$Q"
tail -n +26 "$T/lst" > "$T/lst25"
run "25 keys gone (over 20 and 5%)" RETAIN_TODAY=2026-10-02 -- "$L" "$T/lst25" "$Q"
run "same with RETAIN_FORCE=1" RETAIN_TODAY=2026-10-02 RETAIN_FORCE=1 -- "$L" "$T/lst25" "$Q"
tail -n +3 "$T/lst25" > "$T/lst2"
run "dry run, 2 keys gone" RETAIN_TODAY=2026-10-03 -- "$L" "$T/lst2" "$Q" --dry-run
echo "dry run lines: $(grep -c '^would move: ' "$T/out")"
mkdir -p "$Q/notes"; echo x > "$Q/notes/keep.txt"
run "day 30 after the first move" RETAIN_TODAY=2026-10-31 -- "$L" "$T/lst25" "$Q"
run "day 31, dry run" RETAIN_TODAY=2026-11-01 -- "$L" "$T/lst25" "$Q" --dry-run
grep '^would delete: ' "$T/out"
run "day 31" RETAIN_TODAY=2026-11-01 -- "$L" "$T/lst25" "$Q"
echo "dirs left: $(cd "$Q" && ls | paste -sd ' ' -)"
rm -rf "$L" "$Q"; mkdir -p "$L"; for i in 1 2 3; do echo "$i" > "$L/h$i.zip"; done
run "small bucket, all 3 gone" RETAIN_TODAY=2026-10-01 -- "$L" "$T/empty" "$Q"
run "bad flag" -- "$L" "$T/empty" "$Q" --force
