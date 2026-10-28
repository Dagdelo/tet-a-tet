#!/usr/bin/env bash
# gen-lock.sh REL: pin every image the rendered stack uses, plus the aux images, by digest.
set -Eeuo pipefail
REL=$1; D=$(cd "$(dirname "$0")/.." && pwd); R=$D/release/$REL; B=$R/bundle; M=$R/fluxer-release-$REL.json
dig() { docker buildx imagetools inspect "$1" --format '{{json .Manifest.Digest}}' | tr -d '"'; }
: > "$R/images.env"
for kv in CADDY=caddy:2.11-alpine VALKEY=valkey/valkey:9.1-alpine NATS=nats:2.14-alpine \
          MEILISEARCH=getmeili/meilisearch:v1.53 LIVEKIT=livekit/livekit-server:v1.12.0 POSTGRES=postgres:16-alpine; do
  k=${kv%%=*} t=${kv#*=}
  grep -qF "FLUXER_${k}_IMAGE:-$t}" "$B/docker-compose.yml" || { echo "bundle default for $k is not $t" >&2; exit 1; }
  echo "FLUXER_${k}_IMAGE=$t@$(dig "$t")" >> "$R/images.env"
done
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
cp -r "$B" "$T/current"; mkdir "$T/overlay"; cp "$D/overlay/tetatet.compose.yml" "$T/overlay/"
{ cat "$R/images.env"; printf 'FLUXER_DOMAIN=%s\nTETATET_ORIGIN_SECRET=x\nFLUXER_LIVEKIT_NODE_IP=192.0.2.10\nFLUXER_WORKER_REPLICAS=0\n' chat.tetatet.example; } > "$T/.env"
J=$(cd "$T" && FLUXER_SETTINGS_LOADED=true docker compose --project-directory current --env-file .env \
     -f current/docker-compose.yml -f current/docker-compose.proxy.yml -f current/external-object-store.compose.yml \
     -f overlay/tetatet.compose.yml config --format json)
jq -r '.services|to_entries[]|"\(.key)\t\(.value.image)"' <<<"$J" | sort > "$R/images.lock"
# every Fluxer image must be exactly a manifest component
grep -F ghcr.io/fluxerapp/ "$R/images.lock" | cut -f2 | while read -r img; do
  jq -e --arg i "$img" '[.components[]|.image+"@"+.digest]|index($i)!=null' "$M" >/dev/null || { echo "not in manifest: $img" >&2; exit 1; }
done
for kv in pgdump=postgres:16-alpine lego=goacme/lego:v4.28.1 curl=curlimages/curl:8.17.0 \
          rclone=rclone/rclone:1.71.2 lkcli=livekit/livekit-cli:v2.13.0 netprobe=alpine:3.22; do
  printf 'aux:%s\t%s@%s\n' "${kv%%=*}" "${kv#*=}" "$(dig "${kv#*=}")" >> "$R/images.lock"
done
[ -n "${COSIGN_PINNED:-}" ] && printf 'aux:cosign\t%s\n' "$COSIGN_PINNED" >> "$R/images.lock"   # from E1.1
cat "$R/images.lock"
