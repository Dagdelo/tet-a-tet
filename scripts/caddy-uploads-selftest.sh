#!/usr/bin/env bash
# Offline test of the edge.d/20-tetatet-uploads.caddy text in the deployment next to the origin snippet: attachment upload plans get 507 while
# conf.d/uploads-paused exists, everything else is unchanged, and the flag is read per request (no reload).
set -Eeuo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
T=$(mktemp -d); trap 'docker rm -f tt-caddy-up >/dev/null 2>&1 || true; rm -rf "$T"' EXIT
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
cat > "$T/conf.d/20-tetatet-uploads.caddy" <<'CADDY'
@tetatet_uploads_paused {
	method POST
	path /api/v1/channels/*/attachments
	file {
		root /etc/caddy/conf.d
		try_files /uploads-paused
	}
}
rewrite @tetatet_uploads_paused /_tetatet_uploads_paused
handle /_tetatet_uploads_paused {
	respond "uploads paused: storage budget reached" 507
}
CADDY
IMG=${CADDY_IMG:-caddy:2.11-alpine}
envs=(-e FLUXER_EDGE_SITE_ADDRESS=:8080 -e FLUXER_EDGE_TLS_DIRECTIVE= -e TETATET_ORIGIN_SECRET=s3cr3t -e FLUXER_EDGE_TRUSTED_PROXIES=10.0.1.2/32)
docker run --rm -v "$T:/etc/caddy:ro" "${envs[@]}" "$IMG" caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile 2>&1 | tail -1
docker run -d --name tt-caddy-up -p 127.0.0.1:18090:8080 -v "$T:/etc/caddy:ro" "${envs[@]}" "$IMG" >/dev/null
sleep 2
probe() { for spec in "POST /api/v1/channels/123/attachments" "POST /api/v1/channels/123/messages" "GET /api/v1/channels/123/attachments" "GET /_health"; do
  m=${spec%% *} p=${spec#* }
  a=$(curl -s -o /dev/null -w '%{http_code}' -X "$m" -H 'X-Tetatet-Origin: s3cr3t' "http://127.0.0.1:18090$p")
  b=$(curl -s -o /dev/null -w '%{http_code}' -X "$m" "http://127.0.0.1:18090$p")
  echo "  $m $p origin=$a no-origin=$b"
done; }
echo "flag absent:"; probe
touch "$T/conf.d/uploads-paused"; echo "flag present:"; probe
rm -f "$T/conf.d/uploads-paused"; echo "flag removed:"; probe
