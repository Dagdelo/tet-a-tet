#!/usr/bin/env bash
# Offline test of gen-env.py and settings.env, with dummy secrets and a scratch HOME.
set -Eeuo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
mkdir -p "$T/bin" "$T/home/.config/secrets"; chmod 700 "$T/home/.config/secrets"
cp "$ROOT/bin/gen-env.py" "$T/bin/gen-env.py"
cp "$ROOT/bin/settings.env" "$T/bin/settings.env"
[ -s "$T/bin/gen-env.py" ] && [ -s "$T/bin/settings.env" ] || { echo "files not found" >&2; exit 1; }
printf 'FLUXER_POSTGRES_URL=postgresql://u:p@ep-x.sa-east-1.aws.neon.tech/fluxer?sslmode=require\n' > "$T/home/.config/secrets/neon-tetatet.env"
printf 'AWS_ACCESS_KEY_ID=a\nAWS_SECRET_ACCESS_KEY=b\nR2_ENDPOINT=https://x.r2.cloudflarestorage.com\n' > "$T/home/.config/secrets/cf-tetatet-r2-media.env"
printf 'FLUXER_CADDY_IMAGE=caddy:2.11-alpine@sha256:%064d\n' 0 > "$T/images.env"
HOME=$T/home python3 -I "$T/bin/gen-env.py" "$ROOT/compose/x" "$T/images.env" | sed 's/keys: .*/keys: (listed)/'
out=$T/home/.config/secrets/tetatet-fluxer.env
echo "mode $(stat -c %a "$out"), $(grep -c '=' "$out") assignments, FLUXER_SETTINGS_LOADED active: $(grep -c '^FLUXER_SETTINGS_LOADED=' "$out" || true)"
echo "-- a settings file that sets FLUXER_SETTINGS_LOADED must be refused"
echo 'FLUXER_SETTINGS_LOADED=true' >> "$T/bin/settings.env"; rm -f "$out"
HOME=$T/home python3 -I "$T/bin/gen-env.py" "$ROOT/compose/x" "$T/images.env" >/dev/null 2>&1 && echo "FAIL: accepted" || echo "refused"
