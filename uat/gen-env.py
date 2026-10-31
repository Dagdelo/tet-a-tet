#!/usr/bin/env python3
# uat/gen-env.py BUNDLE_DIR IMAGES_ENV: write ~/.config/secrets/tetatet-uat-fluxer.env (600) for the UAT stack (D20).
# Fresh secrets, nothing shared with prod. The bundled Postgres instead of Neon, R2 keys from cf-tetatet-uat-r2-media.env.
# Prints key names only.
import base64, os, re, secrets, subprocess, sys
bundle, images_env = sys.argv[1], sys.argv[2]
here = os.path.dirname(os.path.abspath(sys.argv[0]))
out = os.path.expanduser('~/.config/secrets/tetatet-uat-fluxer.env')
def envfile(p):
    d = {}
    for line in open(os.path.expanduser(p)):
        line = line.strip()
        if line and not line.startswith('#') and '=' in line:
            k, v = line.split('=', 1); d[k.removeprefix('export ').strip()] = v.strip().strip('"\'')
    return d
def run(args, data=None):
    return subprocess.run(args, input=data, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, check=True).stdout
hexkey = lambda: secrets.token_hex(32)
b64u = lambda b: base64.urlsafe_b64encode(b).rstrip(b'=').decode()
r2 = envfile('~/.config/secrets/cf-tetatet-uat-r2-media.env')
assert r2['R2_ENDPOINT'].startswith('https://') and r2['R2_ENDPOINT'].rstrip('/').endswith('.r2.cloudflarestorage.com')
pem = run(['openssl', 'ecparam', '-name', 'prime256v1', '-genkey', '-noout'])
v = {
    'FLUXER_DOMAIN': 'uat.tetatet.example',
    'FLUXER_SETUP_TOKEN': hexkey(),
    'FLUXER_S3_ACCESS_KEY': r2['AWS_ACCESS_KEY_ID'],
    'FLUXER_S3_SECRET_KEY': r2['AWS_SECRET_ACCESS_KEY'],
    'FLUXER_S3_ENDPOINT': r2['R2_ENDPOINT'].rstrip('/'),
    'POSTGRES_PASSWORD': hexkey(),
    'LIVEKIT_API_KEY': 'tetatet-uat',
    'MEILI_MASTER_KEY': hexkey(), 'LIVEKIT_API_SECRET': hexkey(),
    'FLUXER_MEDIA_PROXY_UPLOAD_RELAY_SECRET_BASE64': base64.b64encode(secrets.token_bytes(32)).decode(),
    'FLUXER_ACTIVITYPUB_SIGNING_KEY_BASE64': base64.b64encode(run(['openssl', 'genpkey', '-algorithm', 'RSA', '-pkeyopt', 'rsa_keygen_bits:2048', '-outform', 'DER'])).decode(),
    'FLUXER_VAPID_PUBLIC_KEY': b64u(run(['openssl', 'ec', '-pubout', '-outform', 'DER'], pem)[-65:]),
    'FLUXER_VAPID_PRIVATE_KEY': b64u(run(['openssl', 'ec', '-outform', 'DER'], pem)[7:39]),
    'TETATET_ORIGIN_SECRET': hexkey(),
}
for k in ['FLUXER_SUDO_MODE_SECRET', 'FLUXER_CONNECTION_INITIATION_SECRET', 'FLUXER_PROFILE_PSEUDONYM_SECRET',
          'FLUXER_GATEWAY_RPC_AUTH_TOKEN', 'FLUXER_ERLANG_COOKIE', 'FLUXER_MEDIA_PROXY_SECRET_KEY',
          'FLUXER_ADMIN_SECRET_KEY_BASE', 'FLUXER_ADMIN_OAUTH_CLIENT_SECRET']:
    v[k] = hexkey()
example = open(os.path.join(bundle, '.env.example')).read()
required = set(re.findall(r'^([A-Z0-9_]+)=', example, re.M)) - {'FLUXER_SETTINGS_LOADED'}
missing = sorted(required - v.keys()); assert not missing, f'missing: {missing}'
settings = open(os.path.join(here, 'settings.env')).read()
images = open(images_env).read()
body = ''.join(f'{k}={x}\n' for k, x in v.items()) + settings + images
active = [l.split('=', 1)[0].removeprefix('export ').strip() for l in body.splitlines() if '=' in l and not l.lstrip().startswith('#')]
assert 'FLUXER_SETTINGS_LOADED' not in active, 'FLUXER_SETTINGS_LOADED is set by bin/fx only'
assert 'FLUXER_POSTGRES_URL' not in active, 'UAT uses the bundled postgres, never Neon'
dup = sorted({k for k in active if active.count(k) > 1}); assert not dup, f'duplicate keys: {dup}'
assert '$' not in body, 'a value contains $, which compose would interpolate'
fd = os.open(out, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
with os.fdopen(fd, 'w') as f: f.write(body)
print('wrote', out, 'keys:', ' '.join(l.split('=')[0] for l in body.splitlines() if '=' in l and not l.startswith('#')))
