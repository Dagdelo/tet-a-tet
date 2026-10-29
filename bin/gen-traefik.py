#!/usr/bin/env python3
# gen-traefik.py OUT: tetatet Traefik dynamic file with the live Cloudflare ranges.
# An optional second argument names another template (UAT: uat/traefik/tetatet-uat.yaml.tpl, D20).
import ipaddress, subprocess, sys
def fetch(u): return subprocess.run(['curl', '-fsS', '-m', '20', u], stdout=subprocess.PIPE, check=True).stdout.decode().split()
v4 = [str(ipaddress.ip_network(x, strict=True)) for x in fetch('https://www.cloudflare.com/ips-v4')]
v6 = [str(ipaddress.ip_network(x, strict=True)) for x in fetch('https://www.cloudflare.com/ips-v6')]
assert len(v4) >= 10 and len(v6) >= 5, (len(v4), len(v6))
tpl = open(sys.argv[2] if len(sys.argv) > 2 else sys.argv[0].replace('gen-traefik.py', '../traefik/tetatet.yaml.tpl')).read()
open(sys.argv[1], 'w').write(tpl.replace('@@RANGES@@', '\n'.join(f'          - "{r}"' for r in v4 + v6)))
