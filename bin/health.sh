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
cv=$(docker exec coolify-db psql -U coolify -d coolify -Atc "select bool_or(delete_unused_volumes) from server_settings" 2>/dev/null)
[ "$cv" != t ] || fail+=("coolify deletes unused volumes (E0.4)"); [ -n "$cv" ] || warn+=("coolify server_settings unreadable (E0.4)")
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
if [ ${#fail[@]} -eq 0 ]; then
  [ ${#warn[@]} -eq 0 ] || logger -t tetatet-health "warn: ${warn[*]}"
  [ ! -f /etc/tetatet/hc-health.curl ] || curl -fsS -m 10 -o /dev/null -K /etc/tetatet/hc-health.curl 2>/dev/null
  exit 0
fi
logger -t tetatet-health "FAIL: ${fail[*]}"
[ ! -f /etc/tetatet/hc-health-fail.curl ] || curl -fsS -m 10 -o /dev/null -K /etc/tetatet/hc-health-fail.curl 2>/dev/null
exit 1
