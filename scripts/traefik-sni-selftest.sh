#!/usr/bin/env bash
# traefik-sni-selftest.sh FILE: on traefik:v3.6 with Coolify's entrypoints, load FILE plus a neighbour HTTP router on
# https, and check that (1) a neighbour SNI still reaches its HTTP service, (2) SNI turn.tetatet.example is passed
# through untouched to a TLS listener on the host gateway, (3) chat answers 403 from a non-Cloudflare source.
set -Eeuo pipefail
F=$1; T=$(mktemp -d); N=tt-sni
trap 'docker rm -f $N-traefik $N-whoami $N-tls >/dev/null 2>&1 || true; docker network rm $N >/dev/null 2>&1 || true; rm -rf "$T"' EXIT
docker network create $N >/dev/null
mkdir -p "$T/dyn" "$T/tls"; cp "$F" "$T/dyn/tetatet.yaml"
sed 's/host.docker.internal:5349/tt-sni-tls:5349/' -i "$T/dyn/tetatet.yaml"   # stand-in for livekit's 5349
cat > "$T/dyn/neighbour.yaml" <<'YAML'
http:
  routers:
    neighbour:
      rule: Host(`neighbour.example`)
      entryPoints: [https]
      service: neighbour
      tls: {}
  services:
    neighbour:
      loadBalancer:
        servers:
          - url: http://tt-sni-whoami:80
YAML
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 1 -subj /CN=turn.tetatet.example \
  -keyout "$T/tls/k.pem" -out "$T/tls/c.pem" 2>/dev/null
chmod 644 "$T/tls/k.pem"
docker run -d --name $N-whoami --network $N traefik/whoami:v1.10 >/dev/null
docker run -d --name $N-tls --network $N -v "$T/tls:/tls:ro" alpine/socat:latest \
  OPENSSL-LISTEN:5349,reuseaddr,fork,cert=/tls/c.pem,key=/tls/k.pem,verify=0 SYSTEM:'echo turn-backend' >/dev/null
docker run -d --name $N-traefik --network $N -v "$T/dyn:/dyn:ro" traefik:v3.6 \
  --providers.file.directory=/dyn --entrypoints.http.address=:80 --entrypoints.https.address=:443 --entrypoints.https.http3 \
  --certificatesresolvers.letsencrypt.acme.httpchallenge=true --certificatesresolvers.letsencrypt.acme.httpchallenge.entrypoint=http \
  --certificatesresolvers.letsencrypt.acme.storage=/tmp/a.json --log.level=INFO >/dev/null
sleep 6
run() { docker run --rm --network $N curlimages/curl:8.17.0 "$@"; }
echo "neighbour via https: $(run -sk -o /dev/null -w '%{http_code}' --resolve neighbour.example:443:$(docker inspect -f '{{(index .NetworkSettings.Networks "'$N'").IPAddress}}' $N-traefik) https://neighbour.example/)"
TIP=$(docker inspect -f '{{(index .NetworkSettings.Networks "'$N'").IPAddress}}' $N-traefik)
echo "turn SNI passthrough reply (expect turn-backend): $(echo | docker run --rm -i --network $N alpine/socat:latest - OPENSSL:$TIP:443,verify=0,snihost=turn.tetatet.example 2>&1 | head -1)"
echo "chat from non-CF source: $(run -sk -o /dev/null -w '%{http_code}' --resolve chat.tetatet.example:443:$TIP https://chat.tetatet.example/)"
echo "unknown SNI (default cert): $(run -sk -o /dev/null -w '%{http_code}' --resolve other.example:443:$TIP https://other.example/)"
