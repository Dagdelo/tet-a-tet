#!/usr/bin/env bash
# uat-traefik-selftest.sh FILE...: load the given dynamic files together in traefik:v3.6 (the coolify-proxy version), offline.
# Passes when no error line shows up and every tetatet router is enabled. One bad file in the dynamic folder would stop
# coolify-proxy's whole file provider, prod's route included, so this runs before tetatet-uat.yaml goes to the VPS.
set -Eeuo pipefail
T=$(mktemp -d); trap 'docker rm -f tt-traefik-uat-test >/dev/null 2>&1 || true; rm -rf "$T"' EXIT
mkdir "$T/dyn"; for f in "$@"; do cp "$f" "$T/dyn/"; done
docker run -d --name tt-traefik-uat-test -v "$T/dyn:/dyn:ro" traefik:v3.6 \
  --providers.file.directory=/dyn --entrypoints.http.address=:80 --entrypoints.https.address=:443 \
  --certificatesresolvers.letsencrypt.acme.httpchallenge=true \
  --certificatesresolvers.letsencrypt.acme.httpchallenge.entrypoint=http \
  --certificatesresolvers.letsencrypt.acme.storage=/tmp/a.json --api.insecure=true --log.level=DEBUG >/dev/null
sleep 6
err=$(docker logs tt-traefik-uat-test 2>&1 | grep -iE 'level=error|ERR' | grep -viE 'acme|certificate|unable to obtain|letsencrypt' || true)
[ -z "$err" ] && echo "no error lines" || { echo "$err"; exit 1; }
r=$(docker exec tt-traefik-uat-test wget -qO- http://127.0.0.1:8080/api/http/routers)
jq -c '[.[]|select(.name|startswith("tetatet"))|{name,status,middlewares}]' <<<"$r"
jq -e '[.[]|select(.name|startswith("tetatet"))|.status=="enabled"]|all and length>0' <<<"$r" >/dev/null && echo "routers enabled"
jq -c '[.[]|{name,status}]' <<<"$(docker exec tt-traefik-uat-test wget -qO- http://127.0.0.1:8080/api/http/middlewares)"
