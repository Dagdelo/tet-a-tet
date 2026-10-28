#!/usr/bin/env bash
# Offline load test of the tetatet Traefik dynamic file (HTTP route + TURN TLS passthrough) on traefik:v3.6.
set -Eeuo pipefail
T=$(mktemp -d); trap 'docker rm -f tt-traefik-test >/dev/null 2>&1 || true; rm -rf "$T"' EXIT
F=${1:-}
if [ -z "$F" ]; then
  F="$T/tetatet.yaml"
  cat > "$F" <<'YAML'
http:
  routers:
    tetatet-http:
      rule: Host(`chat.tetatet.example`)
      entryPoints: [http]
      middlewares: [tetatet-to-https]
      service: tetatet-edge
    tetatet:
      rule: Host(`chat.tetatet.example`)
      entryPoints: [https]
      middlewares: [tetatet-cf-only]
      service: tetatet-edge
      tls:
        certResolver: letsencrypt
  middlewares:
    tetatet-to-https:
      redirectScheme: { scheme: https, permanent: true }
    tetatet-cf-only:
      ipAllowList:
        sourceRange:
          - "173.245.48.0/20"
          - "2400:cb00::/32"
  services:
    tetatet-edge:
      loadBalancer:
        servers:
          - url: http://tetatet-edge:8080
tcp:
  routers:
    tetatet-turn:
      rule: HostSNI(`turn.tetatet.example`)
      entryPoints: [https]
      service: tetatet-turn
      tls:
        passthrough: true
  services:
    tetatet-turn:
      loadBalancer:
        servers:
          - address: host.docker.internal:5349
YAML
fi
mkdir -p "$T/dyn"; cp "$F" "$T/dyn/tetatet.yaml"
docker run -d --name tt-traefik-test --add-host host.docker.internal:host-gateway -v "$T/dyn:/dyn:ro" traefik:v3.6 \
  --providers.file.directory=/dyn --entrypoints.http.address=:80 --entrypoints.https.address=:443 \
  --entrypoints.https.http3 \
  --certificatesresolvers.letsencrypt.acme.httpchallenge=true \
  --certificatesresolvers.letsencrypt.acme.httpchallenge.entrypoint=http \
  --certificatesresolvers.letsencrypt.acme.storage=/tmp/a.json --api.insecure=true --log.level=DEBUG >/dev/null
sleep 6
docker logs tt-traefik-test 2>&1 | grep -iE 'level=(error|warn)|ERR|WRN' | grep -viE 'acme|certificate|unable to obtain|letsencrypt' || echo "no error lines"
docker exec tt-traefik-test wget -qO- http://127.0.0.1:8080/api/http/routers 2>/dev/null | grep -o '"name":"tetatet[^"]*"' || true
docker exec tt-traefik-test wget -qO- http://127.0.0.1:8080/api/tcp/routers 2>/dev/null | jq -c '.[]|{name,status,rule,tls}' || true
