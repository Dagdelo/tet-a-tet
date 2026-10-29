#!/usr/bin/env bash
# uat-waf.sh [IP|CIDR...]: the Cloudflare WAF custom rule that keeps uat.tetatet.example to the operator (D20).
# Without arguments it allows WSL's current public IPv4, plus the /64 of its IPv6 if WSL has one. It creates the rule
# when it is missing and rewrites its expression otherwise. Run it again whenever the operator's address changes.
# Let's Encrypt's HTTP-01 path stays open on plain HTTP only, so Traefik can renew the UAT certificate. On port 80
# Traefik answers that path itself and redirects everything else. Over HTTPS the path reaches the UAT stack, and
# `/.well-known/acme-challenge/..%2f..%2fapi/...` got through to the backends while HTTPS was exempt too, so HTTPS is
# blocked on every path. Prints no address.
set -Eeuo pipefail
D=$(cd "$(dirname "$0")/.." && pwd); DESC="tetatet uat operator allowlist"
CF() { with-secret cf-tetatet-zone --map CLOUDFLARE_API_TOKEN=CF_TOKEN -- "$D/bin/cf" "$@"; }
ips=("$@")
if [ ${#ips[@]} = 0 ]; then
  ips=("$(curl -4 -fsS -m 10 https://api.ipify.org)")
  v6=$(curl -6 -fsS -m 5 https://api64.ipify.org 2>/dev/null || true)
  [ -z "$v6" ] || ips+=("$(python3 -I -c 'import ipaddress,sys;print(ipaddress.ip_network(sys.argv[1]+"/64",strict=False))' "$v6")")
fi
for ip in "${ips[@]}"; do python3 -I -c 'import ipaddress,sys;ipaddress.ip_network(sys.argv[1],strict=False)' "$ip" 2>/dev/null \
  || { echo "uat-waf: not an address: argument ${ip:0:3}..." >&2; exit 1; }; done
expr="(http.host eq \"uat.tetatet.example\" and not ip.src in {${ips[*]}} and (ssl or not starts_with(http.request.uri.path, \"/.well-known/acme-challenge/\")))"
ZID=$(CF GET "/zones?name=tetatet.example" '.result[0].id' | tr -d '"'); [ -n "$ZID" ]
RS=$(CF GET "/zones/$ZID/rulesets/phases/http_request_firewall_custom/entrypoint" '.result.id' | tr -d '"'); [ -n "$RS" ]
RID=$(CF GET "/zones/$ZID/rulesets/$RS" "[.result.rules[]?|select(.description==\"$DESC\")|.id][0] // \"\"" | tr -d '"')
body=$(jq -n --arg e "$expr" --arg d "$DESC" '{description:$d,expression:$e,action:"block",enabled:true}')
if [ -z "$RID" ]; then
  CF POST "/zones/$ZID/rulesets/$RS/rules" "[.result.rules[]|select(.description==\"$DESC\")|{id,enabled,action}]" <<<"$body"
else
  CF PATCH "/zones/$ZID/rulesets/$RS/rules/$RID" "[.result.rules[]|select(.description==\"$DESC\")|{id,enabled,action}]" <<<"$body"
fi
echo "uat-waf: rule '$DESC' allows ${#ips[@]} address range(s)"
