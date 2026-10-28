#!/usr/bin/env bash
# Offline test of edge.d/10-tetatet-origin.caddy with the bundle Caddyfile and the bundle's caddy tag.
set -Eeuo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
T=$(mktemp -d); trap 'docker rm -f tt-caddy-test >/dev/null 2>&1 || true; rm -rf "$T"' EXIT
mkdir -p "$T/conf.d"
cp "$ROOT/compose/x"/Caddyfile "$T/Caddyfile"
cat > "$T/conf.d/10-tetatet-origin.caddy" <<'CADDY'
@tetatet_no_origin not header X-Tetatet-Origin {$TETATET_ORIGIN_SECRET}
rewrite @tetatet_no_origin /_tetatet_forbidden
request_header -X-Tetatet-Origin
handle /_tetatet_forbidden {
	respond "forbidden" 403
}
CADDY
IMG=${CADDY_IMG:-caddy:2.11-alpine}
docker run --rm -v "$T:/etc/caddy:ro" -e FLUXER_EDGE_SITE_ADDRESS=:8080 -e FLUXER_EDGE_TLS_DIRECTIVE= \
  -e TETATET_ORIGIN_SECRET=s3cr3t -e FLUXER_EDGE_TRUSTED_PROXIES=10.0.1.2/32 "$IMG" \
  caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile 2>&1 | tail -1
docker run -d --name tt-caddy-test -p 127.0.0.1:18089:8080 -v "$T:/etc/caddy:ro" -e FLUXER_EDGE_SITE_ADDRESS=:8080 \
  -e FLUXER_EDGE_TLS_DIRECTIVE= -e TETATET_ORIGIN_SECRET=s3cr3t -e FLUXER_EDGE_TRUSTED_PROXIES=10.0.1.2/32 "$IMG" >/dev/null
sleep 2
for p in / /api/v1/x /gateway /_health /livekit/rtc /media/x /admin; do
  a=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:18089$p")
  b=$(curl -s -o /dev/null -w '%{http_code}' -H 'X-Tetatet-Origin: s3cr3t' "http://127.0.0.1:18089$p")
  c=$(curl -s -o /dev/null -w '%{http_code}' -H 'X-Tetatet-Origin: wrong' "http://127.0.0.1:18089$p")
  echo "$p without=$a with=$b wrong=$c"
done
