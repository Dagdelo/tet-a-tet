#!/usr/bin/env bash
# health.sh: one pass of the tetatet checks. Writes /var/lib/tetatet/health.json, logs to the journal, exits 1 on failure.
set -uo pipefail
DIR=/opt/fluxer-tetatet; FX=$DIR/bin/fx; HOST=chat.tetatet.example; S=/var/lib/tetatet
fail=(); warn=()
c=$(curl -s -o /dev/null -m 10 -w '%{http_code}' https://$HOST/_health); [ "$c" = 200 ] || fail+=("edge health $c")
curl -fsS -m 10 https://$HOST/.well-known/fluxer | jq -e 'type=="object"' >/dev/null 2>&1 || fail+=("well-known")
# fx ps takes fx's lock, so it waits while a backup snapshot (about 30 s) or a rollback holds it
ps=$($FX ps --format json 2>/dev/null) || fail+=("fx ps")
bad=$(jq -rs 'map(select(.Service!="worker" and (.State!="running" or ((.Health//"")!="" and .Health!="healthy"))))|map(.Service)|join(" ")' <<<"$ps")
[ -z "$bad" ] || fail+=("unhealthy: $bad")
missing=$(comm -23 <(grep -v '^aux:' $DIR/images.lock | cut -f1 | grep -vx worker | sort) <(jq -rs '.[].Service' <<<"$ps" | sort -u) | tr '\n' ' ')
[ -z "${missing// }" ] || fail+=("missing: $missing")
free=$(( $(df --output=avail -B1 / | tail -1) / 1073741824 )); [ "$free" -ge 8 ] || fail+=("disk free ${free}G"); [ "$free" -ge 10 ] || warn+=("disk free ${free}G")
mem=$(awk '/MemAvailable/{print int($2/1024)}' /proc/meminfo); [ "$mem" -ge 500 ] || fail+=("MemAvailable ${mem}M")
oom=$(awk '/^oom_kill /{print $2}' /sys/fs/cgroup/tetatet.slice/memory.events 2>/dev/null || echo 0)
[ "$oom" -le "$(cat $S/oom 2>/dev/null || echo 0)" ] || fail+=("oom kill in tetatet.slice"); echo "$oom" > $S/oom
days() { local d; d=$(echo | timeout 10 openssl s_client -connect "$1" -servername "$2" 2>/dev/null | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)
  [ -n "$d" ] && echo $(( ($(date -d "$d" +%s) - $(date +%s)) / 86400 )) || echo -1; }
d=$(days 127.0.0.1:443 $HOST); [ "$d" -ge 21 ] || fail+=("origin cert ${d}d")
d=$(days 127.0.0.1:5349 turn.tetatet.example); [ "$d" -ge 21 ] || fail+=("turn cert ${d}d")
last=$(cat $S/last-backup-daily 2>/dev/null || echo 0); [ $(( $(date +%s) - last )) -lt 93600 ] || fail+=("last daily backup older than 26h")
# Coolify owns coolify-proxy's config and can regenerate it: D15 (no 8080) and D9 (readTimeout=600s) would then be undone
docker port coolify-proxy 8080 >/dev/null 2>&1 && warn+=("traefik publishes 8080 again (D15)")
docker inspect coolify-proxy -f '{{json .Config.Cmd}}' 2>/dev/null | grep -q 'respondingTimeouts.readTimeout=600s' \
  || warn+=("coolify-proxy lost --entrypoints.https.transport.respondingTimeouts.readTimeout=600s (D9): slow uploads get cut at 60 s")
cv=$(timeout 10 docker exec coolify-db psql -U coolify -d coolify -Atc "select bool_or(delete_unused_volumes) from server_settings" 2>/dev/null)
[ "$cv" != t ] || fail+=("coolify deletes unused volumes (E0.4)"); [ -n "$cv" ] || warn+=("coolify server_settings unreadable (E0.4)")
# Neon (D16): no probe and no container healthcheck reads Postgres, so one query per run, with fx snapshot's client and
# pg.env. The compute has not suspended since go-live (Fluxer keeps it busy), so this adds no Neon compute time.
pgi=$(awk -F'\t' '$1=="aux:pgdump"{print $2}' $DIR/images.lock)
db=$(timeout 15 docker run --rm --pull never --cgroup-parent tetatet.slice --env-file /etc/tetatet/pg.env -e PGCONNECT_TIMEOUT=10 \
  "$pgi" psql -X -At -c 'select 1' 2>/dev/null)
[ "$db" = 1 ] || fail+=("database query failed")
# R2 budget (D18), hourly: only the tetatet buckets count; the rest of the account is not tetatet's and stays out of r2.json.
# Storage analytics through an Account Analytics Read token (IP-locked to the VPS): it can't read or change objects.
if [ -z "$(find $S/r2.json -mmin -60 2>/dev/null)" ]; then
  q='query($a:String!,$d:Date!){viewer{accounts(filter:{accountTag:$a}){r2StorageAdaptiveGroups(limit:1000,filter:{date_geq:$d}){max{payloadSize metadataSize uploadCount}dimensions{bucketName}}}}}'
  jq -n --arg q "$q" --arg a "$(sed -n 's/^# account=//p' /etc/tetatet/cf-analytics.curl)" --arg d "$(date -u -d yesterday +%F)" '{query:$q,variables:{a:$a,d:$d}}' \
    | curl -fsS -m 20 -K /etc/tetatet/cf-analytics.curl -H 'Content-Type: application/json' --data-binary @- https://api.cloudflare.com/client/v4/graphql \
    | jq -e '[.data.viewer.accounts[0].r2StorageAdaptiveGroups[]|{b:.dimensions.bucketName,s:(.max.payloadSize+.max.metadataSize)}
             | select(.b|test("^tetatet-(media|backups)"))] | group_by(.b) | map({key:.[0].b,value:(map(.s)|max)}) | from_entries' > $S/r2.json.new \
    && mv $S/r2.json.new $S/r2.json || { rm -f $S/r2.json.new; warn+=("r2 usage query failed"); }
fi
total=$(jq '[.[]]|add // 0' $S/r2.json 2>/dev/null || echo 0); media=$(jq '[to_entries[]|select(.key|startswith("tetatet-media"))|.value]|add // 0' $S/r2.json 2>/dev/null || echo 0)
# pause at 6.5 GB for all tetatet buckets or 6 GB of media (GOAL stops at about 7 GB); resume below 6 GB and 5.5 GB
P=$DIR/edge.d/uploads-paused
if [ "$total" -ge 6500000000 ] || [ "$media" -ge 6000000000 ]; then touch $P
elif [ "$total" -lt 6000000000 ] && [ "$media" -lt 5500000000 ]; then rm -f $P; fi
[ ! -e $P ] || fail+=("uploads paused: R2 tetatet $((total/1000000)) MB, media $((media/1000000)) MB")
[ "$total" -lt 5000000000 ] || warn+=("R2 tetatet $((total/1000000)) MB (pause at 6500)")
[ -z "$(find $S/r2.json -mmin -360 2>/dev/null)" ] && fail+=("R2 usage unknown for 6 h")
jq -n --arg t "$(date -Is)" --argjson f "$(printf '%s\n' "${fail[@]}" | jq -R . | jq -s 'map(select(length>0))')" \
  --argjson w "$(printf '%s\n' "${warn[@]}" | jq -R . | jq -s 'map(select(length>0))')" \
  --argjson r "$(jq -c . $S/r2.json 2>/dev/null || echo null)" '{t:$t,fail:$f,warn:$w,r2:$r}' > $S/health.json
# Off-host reporting (D21). Both targets hold secrets (the Worker's bearer token, the check's UUID), so they reach curl
# through root-only config files or a pipe, never argv. Neither can change this script's result.
# 1. Heartbeat to the status Worker: per-component ok/fail only, never the fail strings (status-push.curl: url + headers).
comp() { printf '%s\n' "${fail[@]}" | grep -qE "$1" && echo fail || echo ok; }
if [ -f /etc/tetatet/status-push.curl ]; then
  jq -n --argjson t "$(date +%s)" --argjson ok "$([ ${#fail[@]} -eq 0 ] && echo true || echo false)" --arg rel "$(cat $DIR/RELEASE 2>/dev/null)" \
    --arg edge "$(comp '^(edge health|well-known)')" --arg ct "$(comp '^(fx ps|unhealthy|missing|oom kill)')" --arg disk "$(comp '^disk free')" \
    --arg mem "$(comp '^MemAvailable')" --arg certs "$(comp '^(origin|turn) cert')" --arg bk "$(comp '^last daily backup')" \
    --arg r2 "$(comp '^(uploads paused|R2 usage)')" --arg db "$(comp '^database')" \
    '{t:$t,ok:$ok,release:$rel,components:{edge:$edge,containers:$ct,disk:$disk,memory:$mem,certs:$certs,backup:$bk,r2:$r2,database:$db}}' \
    | curl -fsS -m 5 -o /dev/null -K /etc/tetatet/status-push.curl --data-binary @- 2>/dev/null || logger -t tetatet-health "status heartbeat push failed"
fi
# 2. Healthchecks.io check tetatet-vps-health: success, or /fail with the failed checks as the body (they show in the alert).
HC=$(sed -n 's/^HC_HEALTH_URL=//p' /etc/tetatet/healthchecks.env 2>/dev/null)
hc() { [ -n "$HC" ] || return 0; printf '%s\n' "$2" | curl -fsS -m 5 --retry 1 --retry-max-time 12 -o /dev/null --config <(printf 'url = "%s%s"\n' "$HC" "$1") \
  --data-binary @- 2>/dev/null || logger -t tetatet-health "healthchecks ping failed"; }
if [ ${#fail[@]} -eq 0 ]; then
  [ ${#warn[@]} -eq 0 ] || logger -t tetatet-health "warn: ${warn[*]}"
  hc "" "ok${warn[*]:+; warn: ${warn[*]}}"
  exit 0
fi
logger -t tetatet-health "FAIL: ${fail[*]}"
hc /fail "FAIL: ${fail[*]}${warn[*]:+; warn: ${warn[*]}}"
exit 1
