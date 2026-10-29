#!/usr/bin/env bash
# stats.sh: weekly snapshot of tetatet.slice and per-container memory and CPU, to the journal (tetatet-stats.timer).
set -uo pipefail
systemctl show tetatet.slice -p MemoryCurrent -p MemoryPeak -p MemoryMax -p CPUUsageNSec | tr '\n' ' '; echo
ids=$(docker ps -q --filter label=com.docker.compose.project=fluxer)
[ -z "$ids" ] || docker stats --no-stream --format '{{.Name}} mem={{.MemUsage}} memperc={{.MemPerc}} cpu={{.CPUPerc}}' $ids
