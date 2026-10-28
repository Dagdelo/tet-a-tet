#!/usr/bin/env python3
# gen-pg-env.py: ~/.config/secrets/neon-tetatet.env -> ~/.config/secrets/tetatet-pg.env (600). Prints nothing secret.
import os, sys
from urllib.parse import urlsplit, unquote, parse_qs
src = os.path.expanduser('~/.config/secrets/neon-tetatet.env'); dst = os.path.expanduser('~/.config/secrets/tetatet-pg.env')
url = next(l.split('=', 1)[1].strip().strip('"\'') for l in open(src) if l.startswith('FLUXER_POSTGRES_URL='))
u = urlsplit(url); q = parse_qs(u.query)
assert u.scheme in ('postgres', 'postgresql') and u.hostname and u.username and u.password
assert q.get('sslmode', [''])[0] == 'require', 'sslmode=require expected'
assert '-pooler' not in u.hostname, 'direct endpoint expected'
lines = [f'PGHOST={u.hostname}', f'PGPORT={u.port or 5432}', f'PGUSER={unquote(u.username)}',
         f'PGPASSWORD={unquote(u.password)}', f'PGDATABASE={u.path.lstrip("/")}',
         'PGSSLMODE=verify-full', 'PGSSLROOTCERT=system', 'PGAPPNAME=tetatet-ops']   # require alone does not check the certificate
fd = os.open(dst, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
with os.fdopen(fd, 'w') as f: f.write('\n'.join(lines) + '\n')
print('wrote', dst, 'keys:', ' '.join(l.split('=')[0] for l in lines))
