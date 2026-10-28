#!/usr/bin/env bash
# Offline self-test of the compose overlay against the bundle copy in compose/x.
# Uses dummy values only. Nothing is started.
set -Eeuo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
cp -r "$ROOT/compose/x" "$T/current"
mkdir -p "$T/overlay"
cat > "$T/overlay/tetatet.compose.yml" <<'YAML'
services:
  edge:
    ports: !reset []
    networks: !override
      fluxer: {}
      coolify:
        aliases: [tetatet-edge]
    extra_hosts: ["livekit:host-gateway"]
    environment:
      TETATET_ORIGIN_SECRET: ${TETATET_ORIGIN_SECRET:?}
    volumes:
      - /opt/fluxer-tetatet/edge.d:/etc/caddy/conf.d:ro
    cgroup_parent: tetatet.slice
  postgres:
    profiles: [bundled-postgres]
  api:
    networks: !override
      fluxer:
        ipv4_address: 10.0.42.10
    extra_hosts: ["livekit:host-gateway"]
    depends_on:
      postgres: !reset null
    cgroup_parent: tetatet.slice
  worker:
    extra_hosts: ["livekit:host-gateway"]
    depends_on:
      postgres: !reset null
    cgroup_parent: tetatet.slice
  users:
    depends_on:
      postgres: !reset null
    cgroup_parent: tetatet.slice
  messages:
    depends_on:
      postgres: !reset null
    cgroup_parent: tetatet.slice
  livekit:
    network_mode: host
    networks: !reset null
    ports: !reset []
    volumes:
      - /opt/fluxer-tetatet/acme/certificates:/etc/livekit/turn:ro
    environment:
      LIVEKIT_CONFIG: |
        port: 7880
        bind_addresses: ["127.0.0.1", "10.0.0.1"]
        log_level: ${FLUXER_LIVEKIT_LOG_LEVEL:-info}
        rtc:
          tcp_port: 7881
          udp_port: 7882
          use_external_ip: false
          node_ip: "${FLUXER_LIVEKIT_NODE_IP:?}"
          stun_servers:
            - stun.l.google.com:19302
            - stun1.l.google.com:19302
        turn:
          enabled: true
          domain: turn.tetatet.example
          udp_port: 3478
          tls_port: 5349
          cert_file: /etc/livekit/turn/turn.tetatet.example.crt
          key_file: /etc/livekit/turn/turn.tetatet.example.key
          relay_range_start: 30000
          relay_range_end: 30999
        webhook:
          api_key: ${LIVEKIT_API_KEY:-}
          urls:
            - http://10.0.42.10:8080/webhooks/livekit
    cgroup_parent: tetatet.slice
  valkey:       { cgroup_parent: tetatet.slice }
  nats:         { cgroup_parent: tetatet.slice }
  meilisearch:  { cgroup_parent: tetatet.slice }
  gateway:
    extra_hosts: ["livekit:host-gateway"]
    cgroup_parent: tetatet.slice
  media-proxy:  { cgroup_parent: tetatet.slice }
  push:         { cgroup_parent: tetatet.slice }
  static-proxy: { cgroup_parent: tetatet.slice }
  app-proxy:    { cgroup_parent: tetatet.slice }
  snowflakes:   { cgroup_parent: tetatet.slice }
  gifs:         { cgroup_parent: tetatet.slice }
  unfurl:       { cgroup_parent: tetatet.slice }
  admin:        { cgroup_parent: tetatet.slice }
networks:
  fluxer:
    driver_opts:
      com.docker.network.bridge.name: br-tetatet
    ipam:
      config:
        - subnet: 10.0.42.0/24
  coolify:
    external: true
YAML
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
