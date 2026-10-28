#!/usr/bin/env bash
# Offline self-test of the compose overlay against the bundle copy in compose/x.
# Uses dummy values only. Nothing is started.
set -Eeuo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
cp -r "$ROOT/compose/x" "$T/current"
mkdir -p "$T/overlay"
cp "$ROOT/overlay/tetatet.compose.yml" "$T/overlay/tetatet.compose.yml"
head -1 "$T/overlay/tetatet.compose.yml" | grep -qx 'services:' || { echo 'overlay block not found' >&2; exit 1; }
cat > "$T/.env" <<'ENV'
FLUXER_DOMAIN=chat.tetatet.example
TETATET_ORIGIN_SECRET=dummy
FLUXER_LIVEKIT_NODE_IP=192.0.2.10
LIVEKIT_API_KEY=fluxer
FLUXER_WORKER_REPLICAS=0
FLUXER_POSTGRES_URL=postgres://u:p@h/db?sslmode=require
ENV
cd "$T"
dc() { FLUXER_SETTINGS_LOADED=true docker compose --project-directory current --env-file .env \
  -f current/docker-compose.yml -f current/docker-compose.proxy.yml -f current/external-object-store.compose.yml \
  -f overlay/tetatet.compose.yml "$@"; }
J=$(dc config --format json)
echo "services: $(jq -r '.services|keys|join(" ")' <<<"$J")"
echo "count: $(jq '.services|length' <<<"$J")"
echo "outside slice: $(jq -r '[.services|to_entries[]|select(.value.cgroup_parent!="tetatet.slice")|.key]|join(" ")' <<<"$J")"
echo "depends on postgres/seaweedfs: $(jq -r '[.services|to_entries[]|select((.value.depends_on//{})|has("postgres") or has("seaweedfs-init"))|.key]|join(" ")' <<<"$J")"
echo "livekit: $(jq -c '.services.livekit|{network_mode,networks,ports,volumes:[.volumes[]?|.target]}' <<<"$J")"
echo "edge: $(jq -c '.services.edge|{ports,networks:(.networks|keys),extra_hosts,vol:[.volumes[]|.target]}' <<<"$J")"
echo "api net: $(jq -c '.services.api.networks' <<<"$J")"
echo "network: $(jq -c '.networks.fluxer' <<<"$J")"
jq -r '.services.livekit.environment.LIVEKIT_CONFIG' <<<"$J" | python3 -c 'import sys,yaml; c=yaml.safe_load(sys.stdin); print("livekit cfg keys:", sorted(c), "turn:", sorted(c["turn"]))'
jq -r '.services.livekit.environment.LIVEKIT_CONFIG' <<<"$J" | python3 -c '
import sys, yaml, ipaddress
c = yaml.safe_load(sys.stdin); d = c["turn"].get("deny_peer_cidrs", [])
v4 = [ipaddress.ip_network(x) for x in d if ":" not in x]
sfu = ipaddress.ip_address("192.0.2.10")
print("deny_peer_cidrs:", len(d), "entries; v4 covers all but one address:", sum(n.num_addresses for n in v4) == 2**32 - 1,
      "; SFU allowed:", not any(sfu in n for n in v4), "; ::/0 denied:", "::/0" in d)'
