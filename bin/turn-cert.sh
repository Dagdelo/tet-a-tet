#!/usr/bin/env bash
# turn-cert.sh [run|renew]: Let's Encrypt cert for turn.tetatet.example via DNS-01. Restarts livekit whenever the
# certificate it serves (on 5349 and through Traefik on 443) differs from the file, so a failed restart is retried next run.
set -Eeuo pipefail
DIR=/opt/fluxer-tetatet; C=$DIR/acme/certificates/turn.tetatet.example.crt; N=turn.tetatet.example
LEGO=$(awk -F'\t' '$1=="aux:lego"{print $2}' $DIR/images.lock); [ -n "$LEGO" ]
mode=${1:-renew}; extra=(); [ "$mode" = renew ] && extra=(--days 30)
docker run --rm --cgroup-parent tetatet.slice --env-file /etc/tetatet/acme.env -v $DIR/acme:/data "$LEGO" \
  --path /data --accept-tos --email acme@tetatet.example --dns cloudflare --dns.resolvers 1.1.1.1:53 --domains $N "$mode" "${extra[@]}"
chmod 600 $DIR/acme/certificates/*.key
fp() { echo | timeout 10 openssl s_client -connect "$1" -servername $N 2>/dev/null | openssl x509 -noout -fingerprint -sha256 2>/dev/null || true; }
want=$(openssl x509 -in "$C" -noout -fingerprint -sha256)
if docker ps --format '{{.Names}}' | grep -qx fluxer-livekit-1; then
  if [ "$(fp 127.0.0.1:5349)" != "$want" ]; then $DIR/bin/fx restart livekit; sleep 10; fi
  for ep in 127.0.0.1:5349 127.0.0.1:443; do
    [ "$(fp $ep)" = "$want" ] || { echo "turn-cert: $ep still serves another certificate" >&2; exit 1; }
  done
fi
openssl x509 -in "$C" -noout -subject -issuer -enddate
