#!/usr/bin/env python3
"""Publish the desktop apps of a tet-a-tet GitHub Release to pkgs.tetatet.app.br (R2 bucket tetatet-releases).

Run through bin/publish-desktop, which loads the bucket-scoped R2 keys and the feed signing key with with-secret.
Usage (every command takes --channel stable|test, default stable; the channel is the prefix desktop/<ch>/):
  publish-desktop --source vX.Y.Z      copy the release's source archive (tetatet-source-vX.Y.Z.tar.gz and .sha256)
                                       to source/vX.Y.Z/ and add it to source/latest, the list /about reads (D19).
                                       Stable only
  publish-desktop [--force] vX.Y.Z     download, verify, upload immutable objects, then sign and move the feeds.
                                       Refused when the bucket would pass 4 GB, when no source offer is set (D19),
                                       when vX.Y.Z's source archive is not served yet (stable only),
                                       and, without --force, when latest already names a newer build
  publish-desktop --withdraw vX.Y.Z    point every selector that names vX.Y.Z at the newest earlier release whose
                                       files are still served (or delete it when there is none), then read back
  publish-desktop --remove vX.Y.Z      delete vX.Y.Z's objects; refused while a selector still names it
  publish-desktop --prune [--apply]    list (or, with --apply, delete) what the retention rules drop (updater.md 4.7)
  publish-desktop --wipe-test [--apply]  list (or, with --apply, delete) everything under desktop/test/
  publish-desktop --status             selectors and their signatures, bucket size and inventory
  publish-desktop --check-key          check the signing key against the baked public key; touches nothing

Layout (tet-a-tet tetatet/docs/updater.md 4.1). <platform> is Node's process.platform (linux, win32):
  desktop/<ch>/<platform>/x64/latest, latest.sig          JSON, no-store
  desktop/<ch>/win32/x64/releases.win.json, .sig          Velopack feed, written from the inventory, no-store
  desktop/<ch>/win32/x64/<stub>                           the channel's stub (tetatet-setup.exe, test:
                                                          tetatet-test-setup.exe), max-age=300
  desktop/<ch>/win32/x64/tetatet_desktop-<build>-full.nupkg and -delta.nupkg   immutable, flat
  desktop/<ch>/<platform>/x64/<vX.Y.Z>/<file>             Setup.exe, the stub copy, AppImage, deb (stable only),
                                                          immutable, cached a year
  desktop/stable/win32/x64/<vX.Y.Z>/<portable zip>        the current release only; --prune removes older ones
The test channel publishes no portable zip. latest carries version (the app's CalVer
build version, which the app compares), release, pub_date, files.<format>.{url,sha256,size,name} and
source.{url,sha,archive}.
Every feed file F gets F.sig: {"v":1,"key_id","payload","sig"}, an Ed25519 signature over the payload
"tetatet-feed v1\\nch=..\\ntarget=..\\nname=..\\nbuild=..\\nts=..\\nsha256=<hex of F>" (updater.md 4.2). Uploads go
immutable files first, then the .sig, then the feed file; each feed is read back and verified with the baked key.
Source archives: source/<vX.Y.Z>/tetatet-source-<vX.Y.Z>.tar.gz and .sha256 (immutable, cached a year) and
source/latest (JSON list of every archive, newest first, no-store). --withdraw, --remove and --prune leave the source
archives alone: the server runs the same releases, so their source stays offered after the desktop files go.
Every step is safe to rerun: objects that exist with the same sha256 are skipped, a different one stops.
release/desktop-inventory.json records what was published and withdrawn. publish saves it only after every selector
is written and read back; if it stops halfway, rerun it.
releases.win.json lists only nupkgs the inventory recorded at publish time (name, size, sha256, sha1, and for a delta
its base build: the Full the live feed named, which is what desktop.yaml built the delta against). It holds the
target build's full nupkg and the deltas along that build's lineage, stopping at a withdrawn or unknown base. Every
listed object must be in the bucket with the recorded size and hashes; --withdraw also fetches and hashes them.
releases.win.json also carries "TetatetContentSha256": {<full nupkg FileName>: <hex>} for its Full asset (D31). The
app rebuilds the full nupkg from deltas, and Velopack's rebuild has the same entries and contents in a different zip
container, so the app checks this digest instead of SHA256. The digest is the sha256 of the lines
"<entry name>\\t<sha256 of the entry's uncompressed bytes>\\n" for every file entry, sorted by the UTF-8 bytes of the
name; tests/nupkg-content-digest-vector.json is the shared test vector. publish computes it from the verified download
and records it as content_sha256 in the inventory. A record from before D31 gets it on the next feed write, from
the cached download or the bucket, hashed against the recorded sha256 first. When neither can be read, the feed
leaves that file out of the map and a warning says so; the app then installs the full nupkg instead of the deltas.
"""
import base64
import datetime as dt
import hashlib
import http.client
import io
import json
import os
import pathlib
import re
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
import zlib

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey

REPO = "Dagdelo/tet-a-tet"
BUCKET = "tetatet-releases"
HOST = "pkgs.tetatet.app.br"
BASE = f"https://{HOST}"
CHANNELS = ("stable", "test")
CHANNEL = "stable"
PREFIX = "desktop/stable"
IMMUTABLE = "public, max-age=31536000, immutable"
NO_STORE = "no-store"
STUB_CACHE = "public, max-age=300"
JSON_TYPE = "application/json"
TYPES = {".AppImage": "application/octet-stream", ".deb": "application/vnd.debian.binary-package",
         ".exe": "application/vnd.microsoft.portable-executable", ".nupkg": "application/octet-stream", ".zip": "application/zip"}
VERSION_RE = re.compile(r"^v\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$")
# The tetatet buckets share R2's 10 GB of free storage; a release is about 1.3 GB. The owner raised this from
# 4 GB on 2026-10-31 to publish the W4 test builds next to v1.0.0 and v1.1.0.
BUCKET_LIMIT = 6_000_000_000
# updater.md 4.7: releases under v<X.Y.Z>/ kept (current and previous), delta nupkgs kept. One full nupkg: current.
RETENTION = {"stable": {"releases": 2, "deltas": 10}, "test": {"releases": 2, "deltas": 2}}
WIN = "win32/x64"
RELEASES_WIN = "releases.win.json"
PACK_ID = "tetatet_desktop"
NUPKG_RE = re.compile(r"^tetatet_desktop-(\d+(?:\.\d+)*)-(full|delta)\.nupkg$")
STUB_NAMES = {"stable": "tetatet-setup.exe", "test": "tetatet-test-setup.exe"}
RELEASE_FILES = {
    "-win-x64-setup.exe": ("win32", "x64", "setup"),
    "-linux-x64.AppImage": ("linux", "x64", "appimage"),
    "-linux-x64.deb": ("linux", "x64", "deb"),
    "-win-x64-portable.zip": ("win32", "x64", "zip"),
}
# Ed25519 public keys baked into the app (FeedKeys.ts) and the stub. tk1 signs; tk2 is the next key.
PUBLIC_KEYS = {"tk1": "+MqyKHCEk3uNDY9N91mrLPMwl0kKFPS7mdbg2cI8Pjc=", "tk2": "hCIpfAXk/EKI0VKDr7tufzKbDhSI8DqKKEUZjtQNm7E="}
FEED_MAGIC = "tetatet-feed v1"
PAYLOAD_FIELDS = ("ch", "target", "name", "build", "ts", "sha256")
# Where friends get the Corresponding Source of these AGPL binaries (D19 option A: a source archive per release on
# pkgs, listed on this page). publish refuses while this is None.
SOURCE_OFFER: str | None = "https://tetatet.app.br/about#codigo-fonte"
SOURCE_PREFIX = "source"
SOURCE_INDEX = f"{SOURCE_PREFIX}/latest"
DEPLOY = pathlib.Path(sys.argv[1])
INVENTORY = DEPLOY / "release" / "desktop-inventory.json"
CACHE = pathlib.Path.home() / ".cache" / "tetatet-desktop"
SIGNING_KEY = ("", "")


def take_signing_key() -> None:
    """Move the signing key out of the environment, so docker, gh and rclone never inherit it."""
    global SIGNING_KEY
    SIGNING_KEY = (os.environ.pop("FEED_SIGNING_KEY_ID", ""), os.environ.pop("FEED_SIGNING_KEY", ""))


take_signing_key()


def die(msg: str) -> None:
    print(f"publish-desktop: {msg}", file=sys.stderr)
    sys.exit(1)


class FeedError(Exception):
    """A feed file or its .sig fails one of the checks in updater.md 4.2. code names the check."""

    def __init__(self, code: str, msg: str):
        super().__init__(msg)
        self.code = code


def set_channel(ch: str) -> None:
    global CHANNEL, PREFIX
    if ch not in CHANNELS:
        die(f"--channel must be one of {', '.join(CHANNELS)}, not {ch!r}")
    CHANNEL, PREFIX = ch, f"desktop/{ch}"


def rclone_image() -> str:
    refs = set()
    for lock in sorted((DEPLOY / "release").glob("*/images.lock")):
        for line in lock.read_text().splitlines():
            parts = line.split("\t")
            if len(parts) == 2 and parts[0] == "aux:rclone":
                refs.add(parts[1])
    if len(refs) != 1:
        die(f"expected one pinned aux:rclone image in release/*/images.lock, found {sorted(refs)}")
    return refs.pop()


def rclone(*args: str, mount: pathlib.Path | None = None, capture: bool = True, ok: tuple = (0,)) -> str:
    for name in ("RCLONE_CONFIG_R2_ACCESS_KEY_ID", "RCLONE_CONFIG_R2_SECRET_ACCESS_KEY", "RCLONE_CONFIG_R2_ENDPOINT"):
        if not os.environ.get(name):
            die(f"{name} is not set; run through bin/publish-desktop")
    cmd = ["docker", "run", "--rm", "-e", "RCLONE_CONFIG_R2_TYPE=s3", "-e", "RCLONE_CONFIG_R2_PROVIDER=Cloudflare",
           "-e", "RCLONE_CONFIG_R2_NO_CHECK_BUCKET=true", "-e", "RCLONE_CONFIG_R2_ACCESS_KEY_ID",
           "-e", "RCLONE_CONFIG_R2_SECRET_ACCESS_KEY", "-e", "RCLONE_CONFIG_R2_ENDPOINT"]
    if mount is not None:
        cmd += ["-v", f"{mount}:/data:ro"]
    cmd += [IMAGE, *args]
    r = subprocess.run(cmd, capture_output=capture, text=True)
    if r.returncode not in ok:
        die(f"rclone {args[0]} failed ({r.returncode}): {(r.stderr or '').strip()[-800:]}")
    return r.stdout if capture else ""


def remote_dir(path: str) -> list[dict]:
    # exit 3: directory not found, which for a bucket prefix just means nothing is there yet
    out = rclone("lsjson", "--metadata", "--files-only", f"r2:{BUCKET}/{path}", ok=(0, 3))
    return json.loads(out or "[]")


def exists(key: str) -> bool:
    folder, name = key.rsplit("/", 1)
    return any(o["Name"] == name for o in remote_dir(folder))


def sha256_file(path: pathlib.Path) -> str:
    return file_digest(path, "sha256")


def file_digest(path: pathlib.Path, algo: str) -> str:
    h = hashlib.new(algo)
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def content_digest(source) -> str:
    """The content digest of a nupkg (a path or a binary file object), as the app computes it (D31): sha256 over
    "<name>\\t<sha256 of the uncompressed entry>\\n" for every file entry, sorted by the UTF-8 bytes of the name.
    Names are the raw bytes of the zip, read as UTF-8, and the refusals are the app's (NupkgDigest.ts)."""
    lines, seen = {}, set()
    try:
        with zipfile.ZipFile(source) as z:
            for info in z.infolist():
                # orig_filename is the name before zipfile cuts it at a NUL or rewrites os.sep
                name = info.orig_filename
                if not info.flag_bits & 0x800:
                    # zipfile read the bytes as cp437; a name with a byte >= 0x80 needs the UTF-8 flag
                    if any(b >= 0x80 for b in name.encode("cp437")):
                        die(f"nupkg entry {name!r} is not marked UTF-8")
                if name == "":
                    die("nupkg has an entry with an empty name")
                if any(ord(c) < 0x20 or ord(c) == 0x7f for c in name):
                    die(f"nupkg entry {name!r} has a control character")
                if "\\" in name:
                    die(f"nupkg entry {name!r} has a backslash")
                if name.startswith("/") or re.match(r"[A-Za-z]:", name):
                    die(f"nupkg entry {name!r} is absolute")
                if ".." in name.split("/"):
                    die(f"nupkg entry {name!r} has a .. segment")
                if name in seen:
                    die(f"nupkg entry {name!r} appears twice")
                seen.add(name)
                if info.flag_bits & 0x41 or info.compress_type == 99:
                    die(f"nupkg entry {name!r} is encrypted")
                if name.endswith("/"):
                    continue
                if info.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
                    die(f"nupkg entry {name!r} uses compression method {info.compress_type}")
                h = hashlib.sha256()
                with z.open(info) as f:
                    for chunk in iter(lambda: f.read(1 << 20), b""):
                        h.update(chunk)
                lines[name] = h.hexdigest()
    except (zipfile.BadZipFile, zipfile.LargeZipFile, NotImplementedError, UnicodeError, zlib.error, EOFError,
            OSError) as e:
        die(f"nupkg is not a readable zip: {e}")
    text = "".join(f"{n}\t{lines[n]}\n" for n in sorted(lines, key=lambda n: n.encode("utf-8")))
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def fetch(url: str) -> tuple[int, dict, bytes]:
    req = urllib.request.Request(url, headers={"User-Agent": "tetatet-publish-desktop", "Cache-Control": "no-cache"})
    try:
        with urllib.request.urlopen(req, timeout=300) as r:
            return r.status, {k.lower(): v for k, v in r.headers.items()}, r.read()
    except urllib.error.HTTPError as e:
        return e.code, {k.lower(): v for k, v in e.headers.items()}, e.read()


def head(url: str) -> tuple[int, int | None]:
    req = urllib.request.Request(url, method="HEAD",
                                 headers={"User-Agent": "tetatet-publish-desktop", "Cache-Control": "no-cache"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            length = r.headers.get("content-length")
            return r.status, int(length) if length else None
    except urllib.error.HTTPError as e:
        return e.code, None


def bucket_objects() -> dict[str, int]:
    out = rclone("lsjson", "-R", "--files-only", f"r2:{BUCKET}")
    return {o["Path"]: o["Size"] for o in json.loads(out or "[]")}


def build_tuple(build_version) -> tuple[int, ...] | None:
    if not isinstance(build_version, str) or not re.fullmatch(r"\d+(\.\d+)*", build_version):
        return None
    return tuple(int(p) for p in build_version.split("."))


def build_key(build_version: str) -> tuple[int, ...]:
    key = build_tuple(build_version)
    if key is None:
        die(f"unexpected build version {build_version!r}")
    return key


def now() -> str:
    return dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def age_key(entry: dict) -> tuple:
    return entry["pub_date"], build_key(entry["build_version"])


def load_inventory() -> dict:
    if INVENTORY.exists():
        return json.loads(INVENTORY.read_text())
    return {"bucket": BUCKET, "base": BASE, "versions": {}}


def versions(inv: dict) -> dict:
    """The channel's releases. Stable stays at the top level, where the inventory has always kept it."""
    if CHANNEL == "stable":
        return inv.setdefault("versions", {})
    return inv.setdefault("channels", {}).setdefault(CHANNEL, {}).setdefault("versions", {})


def nupkg_records(inv: dict) -> dict:
    """The channel's Velopack packages by build: {"release", "withdrawn", "full", "delta"}, each package
    {name, size, sha256, sha1} and a delta also {base}. Kept apart from versions: --remove and --prune drop a release,
    but its delta can stay in the chain of a later build."""
    if CHANNEL == "stable":
        return inv.setdefault("nupkgs", {})
    return inv.setdefault("channels", {}).setdefault(CHANNEL, {}).setdefault("nupkgs", {})


def save_inventory(inv: dict) -> None:
    INVENTORY.parent.mkdir(parents=True, exist_ok=True)
    INVENTORY.write_text(json.dumps(inv, indent=2, sort_keys=True) + "\n")


# --- feed signing (updater.md 4.2) ---------------------------------------------------------------------------------

def is_bare(name) -> bool:
    return isinstance(name, str) and name not in ("", ".", "..") and not any(c in name for c in "/\\:")


def feed_payload(ch: str, target: str, name: str, build: str, ts: int, digest: str) -> str:
    return f"{FEED_MAGIC}\nch={ch}\ntarget={target}\nname={name}\nbuild={build}\nts={ts}\nsha256={digest}"


def sign_feed(key: Ed25519PrivateKey, key_id: str, ch: str, target: str, name: str, body: bytes, build: str,
              ts: int) -> bytes:
    payload = feed_payload(ch, target, name, build, ts, hashlib.sha256(body).hexdigest())
    sig = base64.b64encode(key.sign(payload.encode())).decode()
    return (json.dumps({"v": 1, "key_id": key_id, "payload": payload, "sig": sig}, indent=2) + "\n").encode()


def feed_build(name: str, doc) -> str:
    """The build a feed file announces: version for latest, the highest Full Version for releases.win.json."""
    if not isinstance(doc, dict):
        raise FeedError("format", f"{name} is not a JSON object")
    if name == "latest":
        return doc.get("version")
    if name == RELEASES_WIN:
        assets = doc.get("Assets")
        if not isinstance(assets, list):
            raise FeedError("format", f"{name} has no Assets list")
        fulls = [a.get("Version") for a in assets if isinstance(a, dict) and a.get("Type") == "Full"]
        if not fulls or any(build_tuple(v) is None for v in fulls):
            raise FeedError("build", f"{name} has no Full asset with a numeric Version")
        return max(fulls, key=build_tuple)
    raise FeedError("name", f"{name} is not a signed feed file")


def check_feed_refs(name: str, doc: dict) -> None:
    """Check 6: every URL is https on exactly our host; every Velopack FileName is a bare name."""
    if name == "latest":
        files = doc.get("files")
        if not isinstance(files, dict):
            raise FeedError("format", "latest has no files object")
        for fmt, f in files.items():
            url = f.get("url") if isinstance(f, dict) else None
            u = urllib.parse.urlsplit(url) if isinstance(url, str) else None
            if u is None or u.scheme != "https" or u.netloc != HOST:
                raise FeedError("url", f"files.{fmt}.url {url!r} is not https://{HOST}/...")
    else:
        for a in doc["Assets"]:
            if not isinstance(a, dict) or not is_bare(a.get("FileName")):
                bad = a.get("FileName") if isinstance(a, dict) else a
                raise FeedError("filename", f"FileName {bad!r} is not a bare file name")


def verify_feed(ch: str, target: str, name: str, body: bytes, sig_body: bytes, keys: dict | None = None) -> dict:
    """Checks 1, 2, 3, 4 and 6 of updater.md 4.2 (5, the rollback store, is the client's). Returns the payload fields."""
    keys = PUBLIC_KEYS if keys is None else keys
    try:
        sig = json.loads(sig_body)
    except ValueError:
        raise FeedError("format", f"{name}.sig is not JSON") from None
    if (not isinstance(sig, dict) or sig.get("v") != 1
            or not all(isinstance(sig.get(k), str) for k in ("key_id", "payload", "sig"))):
        raise FeedError("format", f"{name}.sig is not a v1 signature file")
    if sig["key_id"] not in keys:
        raise FeedError("key_id", f"key_id {sig['key_id']!r} is not a baked key")
    try:
        public = Ed25519PublicKey.from_public_bytes(base64.b64decode(keys[sig["key_id"]], validate=True))
        public.verify(base64.b64decode(sig["sig"], validate=True), sig["payload"].encode())
    except (InvalidSignature, ValueError):
        raise FeedError("signature", f"{name}.sig does not verify with {sig['key_id']}") from None
    lines = sig["payload"].split("\n")
    if len(lines) != len(PAYLOAD_FIELDS) + 1 or lines[0] != FEED_MAGIC:
        raise FeedError("format", "payload is not tetatet-feed v1")
    fields = {}
    for line, field in zip(lines[1:], PAYLOAD_FIELDS):
        key, sep, value = line.partition("=")
        if key != field or not sep:
            raise FeedError("format", f"payload line {line!r} is not {field}=...")
        fields[key] = value
    if not re.fullmatch(r"\d+", fields["ts"]):
        raise FeedError("format", f"payload ts {fields['ts']!r} is not unix seconds")
    if hashlib.sha256(body).hexdigest() != fields["sha256"]:
        raise FeedError("sha256", f"sha256 of {name} does not match the signed payload")
    for field, want in (("ch", ch), ("target", target), ("name", name)):
        if fields[field] != want:
            raise FeedError({"ch": "channel"}.get(field, field), f"payload {field}={fields[field]}, expected {want}")
    try:
        doc = json.loads(body)
    except ValueError:
        raise FeedError("format", f"{name} is not JSON") from None
    build = feed_build(name, doc)
    if fields["build"] != build:
        raise FeedError("build", f"payload build={fields['build']}, but {name} announces {build}")
    check_feed_refs(name, doc)
    return fields


def signer() -> tuple[str, Ed25519PrivateKey]:
    key_id, raw = SIGNING_KEY
    if not key_id or not raw:
        die("FEED_SIGNING_KEY_ID and FEED_SIGNING_KEY are not set; run through bin/publish-desktop")
    if key_id not in PUBLIC_KEYS:
        die(f"signing key id {key_id!r} is not one of the baked keys {sorted(PUBLIC_KEYS)}")
    try:
        seed = base64.b64decode(raw, validate=True)
        if len(seed) != 32:
            raise ValueError
        key = Ed25519PrivateKey.from_private_bytes(seed)
    except ValueError:
        die("FEED_SIGNING_KEY is not a base64 32-byte Ed25519 seed")
    public = key.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    if public != base64.b64decode(PUBLIC_KEYS[key_id]):
        die(f"FEED_SIGNING_KEY does not match the baked public key {key_id}")
    return key_id, key


def check_key() -> None:
    key_id, key = signer()
    body = b'{"files": {}, "version": "0"}'
    sig = sign_feed(key, key_id, CHANNEL, WIN, "latest", body, "0", int(time.time()))
    try:
        verify_feed(CHANNEL, WIN, "latest", body, sig)
    except FeedError as e:
        die(f"a test signature does not verify ({e.code}): {e}")
    print(f"signing key {key_id} matches the baked public key")


# --- uploads -------------------------------------------------------------------------------------------------------

def put_bytes(key: str, data: bytes, cache: str, ctype: str) -> None:
    with tempfile.TemporaryDirectory() as tmp:
        (pathlib.Path(tmp) / "f").write_bytes(data)
        os.chmod(tmp, 0o755)
        os.chmod(pathlib.Path(tmp) / "f", 0o644)
        rclone("copyto", "/data/f", f"r2:{BUCKET}/{key}", "--metadata",
               "--metadata-set", f"sha256={hashlib.sha256(data).hexdigest()}", "--metadata-set", f"content-type={ctype}",
               "--header-upload", f"Cache-Control: {cache}", mount=pathlib.Path(tmp))


def delete_key(key: str) -> bool:
    if not exists(key):
        return False
    rclone("deletefile", f"r2:{BUCKET}/{key}")
    print(f"deleted {key}")
    return True


def write_feed(target: str, name: str, body: bytes | None, build: str | None = None) -> None:
    """Sign and upload one feed file: .sig first, then the file, then read both back and verify them."""
    key = f"{PREFIX}/{target}/{name}"
    if body is None:
        delete_key(key)
        delete_key(f"{key}.sig")
        for k in (key, f"{key}.sig"):
            status, _, _ = fetch(f"{BASE}/{k}")
            if status != 404:
                die(f"{k} still served after delete (HTTP {status})")
        print(f"readback {key}: 404 as expected")
        return
    key_id, private = signer()
    sig = sign_feed(private, key_id, CHANNEL, target, name, body, build, int(time.time()))
    put_bytes(f"{key}.sig", sig, NO_STORE, JSON_TYPE)
    put_bytes(key, body, NO_STORE, JSON_TYPE)
    print(f"wrote   {key} and .sig (build {build}, {key_id})")
    status, headers, got = fetch(f"{BASE}/{key}")
    sig_status, _, got_sig = fetch(f"{BASE}/{key}.sig")
    if status != 200 or got != body or sig_status != 200 or got_sig != sig:
        die(f"{key} readback differs (HTTP {status}, .sig HTTP {sig_status})")
    try:
        verify_feed(CHANNEL, target, name, got, got_sig)
    except FeedError as e:
        die(f"{key} readback fails verification ({e.code}): {e}")
    print(f"readback {key}: signature ok (cache-control {headers.get('cache-control')}, "
          f"cf-cache-status {headers.get('cf-cache-status')})")


def selector_bytes(selector: dict) -> bytes:
    return (json.dumps(selector, indent=2, sort_keys=True) + "\n").encode()


def write_selector(target: str, selector: dict | None) -> None:
    write_feed(target, "latest", None if selector is None else selector_bytes(selector),
               None if selector is None else selector["version"])


def current_selectors(targets) -> dict:
    out = {}
    for target in targets:
        status, _, body = fetch(f"{BASE}/{PREFIX}/{target}/latest")
        out[target] = json.loads(body) if status == 200 else None
    return out


# --- release files -------------------------------------------------------------------------------------------------

def classify(f: dict, build: str) -> tuple[str | None, str]:
    """(kind, format) for a desktop.json entry, or (None, why) for a file this channel does not publish."""
    name = f.get("name")
    if not is_bare(name):
        die(f"desktop.json names {name!r}, not a bare file name")
    target = f"{f.get('platform')}/{f.get('arch')}"
    m = NUPKG_RE.match(name)
    if m:
        if target != WIN:
            die(f"{name} is listed for {target}, not {WIN}")
        if m[1] != build:
            die(f"{name} is not for build {build}")
        return "nupkg", m[2]
    if name in STUB_NAMES.values():
        if name != STUB_NAMES[CHANNEL]:
            die(f"{name} is another channel's stub; this is --channel {CHANNEL}, whose stub is {STUB_NAMES[CHANNEL]}")
        if target != WIN:
            die(f"{name} is listed for {target}, not {WIN}")
        return "stub", "stub"
    for suffix, (platform, arch, fmt) in RELEASE_FILES.items():
        if name.startswith("tetatet-") and name.endswith(suffix):
            if target != f"{platform}/{arch}":
                die(f"{name} is listed for {target}, not {platform}/{arch}")
            if fmt == "zip" and CHANNEL == "test":
                return None, "the test channel publishes no portable zip"
            if fmt == "deb" and CHANNEL == "test":
                return None, "the test channel publishes no deb"
            return "release", fmt
    die(f"unexpected file {name} in desktop.json")


def download(version: str) -> tuple[pathlib.Path, dict]:
    d = CACHE / version
    d.mkdir(parents=True, exist_ok=True)
    subprocess.run(["gh", "release", "download", version, "-R", REPO, "-D", str(d), "--clobber",
                    "-p", "SHA256SUMS", "-p", "desktop.json"], check=True)
    manifest = json.loads((d / "desktop.json").read_text())
    if manifest.get("release") != version:
        die(f"desktop.json is for {manifest.get('release')}, not {version}")
    sums = {}
    for line in (d / "SHA256SUMS").read_text().splitlines():
        digest, name = line.split(maxsplit=1)
        sums[name.lstrip("*")] = digest
    if sorted(sums) != sorted(f["name"] for f in manifest["files"]):
        die("SHA256SUMS and desktop.json list different files")
    # Only what this channel publishes: the test channel's portable zip is never fetched.
    wanted = [f for f in manifest["files"] if classify(f, manifest["build_version"])[0] is not None]
    patterns = [a for f in wanted for a in ("-p", f["name"])]
    subprocess.run(["gh", "release", "download", version, "-R", REPO, "-D", str(d), "--clobber", *patterns], check=True)
    for f in wanted:
        p = d / f["name"]
        got = sha256_file(p)
        if got != sums[f["name"]] or got != f["sha256"] or p.stat().st_size != f["size"]:
            die(f"{f['name']}: sha256 or size does not match SHA256SUMS/desktop.json")
        print(f"verified {f['name']} {f['size']} bytes sha256 {got}")
    return d, manifest


def object_key(f: dict, version: str) -> str:
    return f"{PREFIX}/{f['platform']}/{f['arch']}/{version}/{f['name']}"


def plan_files(d: pathlib.Path, manifest: dict, version: str) -> list[dict]:
    """Every object this release puts in the bucket. Entries with a format end up in latest."""
    build = manifest["build_version"]
    build_key(build)
    plan = []
    for f in manifest["files"]:
        kind, fmt = classify(f, build)
        if kind is None:
            print(f"skip    {f['name']}: {fmt}")
            continue
        entry = {"name": f["name"], "sha256": f["sha256"], "size": f["size"],
                 "ctype": TYPES[pathlib.Path(f["name"]).suffix], "cache": IMMUTABLE}
        if kind == "nupkg":
            extra = {"content_sha256": content_digest(d / f["name"])} if fmt == "full" else {}
            plan.append({**entry, "key": f"{PREFIX}/{WIN}/{f['name']}", "nupkg": fmt,
                         "sha1": file_digest(d / f["name"], "sha1"), **extra})
        elif kind == "stub":
            plan.append({**entry, "key": f"{PREFIX}/{WIN}/{version}/{f['name']}", "target": WIN, "format": "stub"})
            plan.append({**entry, "key": f"{PREFIX}/{WIN}/{f['name']}", "cache": STUB_CACHE, "mutable": True})
        else:
            plan.append({**entry, "key": object_key(f, version), "target": f"{f['platform']}/{f['arch']}",
                         "format": fmt})
    formats = [(p["target"], p["format"]) for p in plan if "format" in p]
    formats += [(WIN, f"nupkg-{p['nupkg']}") for p in plan if "nupkg" in p]
    if len(formats) != len(set(formats)):
        die(f"desktop.json lists one format twice: {sorted(formats)}")
    if any(t == WIN for t, _ in formats):
        for need in ("setup", "nupkg-full"):
            if (WIN, need) not in formats:
                die(f"desktop.json has {WIN} files but no {need} "
                    f"({'tetatet_desktop-' + build + '-full.nupkg' if need == 'nupkg-full' else 'Setup.exe'})")
    return plan


def upload_immutable(d: pathlib.Path, name: str, key: str, digest: str, size: int, ctype: str,
                     sha1: str | None = None) -> int:
    folder = key.rsplit("/", 1)[0]
    existing = {o["Name"]: o for o in remote_dir(folder)}
    if name in existing:
        meta = existing[name].get("Metadata") or {}
        if meta.get("sha256") != digest or existing[name].get("Size") != size:
            die(f"{key} exists with a different sha256 or size; refusing to overwrite an immutable object")
        if sha1 and meta.get("sha1") != sha1:
            die(f"{key} exists without the sha1 releases.win.json needs")
        print(f"exists  {key}")
        return 0
    extra = ["--metadata-set", f"sha1={sha1}"] if sha1 else []
    rclone("copyto", f"/data/{name}", f"r2:{BUCKET}/{key}", "--metadata",
           "--metadata-set", f"sha256={digest}", "--metadata-set", f"content-type={ctype}", *extra,
           "--header-upload", f"Cache-Control: {IMMUTABLE}", mount=d)
    print(f"uploaded {key}")
    return size


def upload_stub(d: pathlib.Path, p: dict) -> None:
    """The channel's versionless stub: replaced on every release, cached for 5 minutes."""
    rclone("copyto", f"/data/{p['name']}", f"r2:{BUCKET}/{p['key']}", "--metadata",
           "--metadata-set", f"sha256={p['sha256']}", "--metadata-set", f"content-type={p['ctype']}",
           "--header-upload", f"Cache-Control: {STUB_CACHE}", mount=d)
    print(f"uploaded {p['key']}")
    # The query string is a fresh cache key, so this reads R2 and not an edge copy of the previous stub.
    verify_served(f"{BASE}/{p['key']}?sha256={p['sha256']}", p["sha256"], p["size"], "max-age=300")


def verify_served(url: str, digest: str, size: int, cache: str = "immutable") -> None:
    status, headers, body = fetch(url)
    if status != 200:
        die(f"{url}: HTTP {status}")
    if len(body) != size or hashlib.sha256(body).hexdigest() != digest:
        die(f"{url}: served bytes do not match")
    if cache not in headers.get("cache-control", ""):
        die(f"{url}: Cache-Control is {headers.get('cache-control')!r}")
    print(f"served  {url} ok (cache-control {headers.get('cache-control')}, cf-cache-status {headers.get('cf-cache-status')})")


def selectors_for(plan: list[dict], manifest: dict, version: str, pub_date: str, archive: str | None) -> dict:
    out: dict[str, dict] = {}
    for p in plan:
        if "format" not in p:
            continue
        sel = out.setdefault(p["target"], {
            "version": manifest["build_version"], "release": version, "pub_date": pub_date, "files": {},
            "source": {"url": SOURCE_OFFER, "sha": manifest["source_sha"], "archive": archive},
        })
        sel["files"][p["format"]] = {"url": f"{BASE}/{p['key']}", "sha256": p["sha256"], "size": p["size"],
                                     "name": p["name"]}
    return out


# --- releases.win.json ---------------------------------------------------------------------------------------------

def nupkgs_in_bucket() -> list[dict]:
    out = []
    for o in remote_dir(f"{PREFIX}/{WIN}"):
        m = NUPKG_RE.match(o["Name"])
        if not m:
            continue
        meta = o.get("Metadata") or {}
        if not re.fullmatch(r"[0-9a-f]{64}", meta.get("sha256", "")) or not re.fullmatch(r"[0-9a-f]{40}", meta.get("sha1", "")):
            die(f"{PREFIX}/{WIN}/{o['Name']} has no sha256 and sha1 metadata")
        out.append({"name": o["Name"], "version": m[1], "type": m[2], "size": o["Size"], "sha256": meta["sha256"],
                    "sha1": meta["sha1"]})
    return out


def feed_assets(inv: dict, build: str) -> list[dict] | None:
    """What releases.win.json lists for build, taken from the inventory only: its full nupkg, then its delta, the delta
    of that delta's base, and so on (updater.md 4.7: at most the retention count). The chain stops at a base that is
    withdrawn or unknown, and at a delta no longer in the bucket. None when the full nupkg is not recorded or not in
    the bucket. A listed object whose bucket size or hashes differ from the inventory stops the script: someone
    who can write to the bucket must not get a package signed."""
    records = {b: r for b, r in nupkg_records(inv).items() if not r.get("withdrawn")}
    listing = {o["Name"]: o for o in remote_dir(f"{PREFIX}/{WIN}")}

    def in_bucket(n: dict) -> bool:
        o = listing.get(n["name"])
        if o is None:
            return False
        meta = o.get("Metadata") or {}
        if o.get("Size") != n["size"] or meta.get("sha256") != n["sha256"] or meta.get("sha1") != n["sha1"]:
            die(f"{PREFIX}/{WIN}/{n['name']} in the bucket does not match the size and hashes in {INVENTORY.name}; "
                f"refusing to sign {RELEASES_WIN}")
        return True

    def asset(version: str, kind: str, n: dict) -> dict:
        a = {"name": n["name"], "version": version, "type": kind, "size": n["size"], "sha256": n["sha256"],
             "sha1": n["sha1"]}
        if kind == "full" and n.get("content_sha256"):
            a["content_sha256"] = n["content_sha256"]
        return a

    full = (records.get(build) or {}).get("full")
    if not full or not in_bucket(full):
        return None
    assets = [asset(build, "full", full)]
    b = build
    while len(assets) - 1 < RETENTION[CHANNEL]["deltas"]:
        delta = records[b].get("delta")
        base = (delta or {}).get("base")
        if base not in records or build_key(base) >= build_key(b) or not in_bucket(delta):
            break
        assets.append(asset(b, "delta", delta))
        b = base
    return assets


def releases_doc(assets: list[dict]) -> bytes:
    for a in assets:
        if not is_bare(a["name"]):
            die(f"refusing FileName {a['name']!r} in {RELEASES_WIN}: Velopack joins it to the feed URL")
    return releases_json(assets)


def releases_json(assets: list[dict]) -> bytes:
    entries, digests = [], {}
    for a in sorted(assets, key=lambda a: (build_key(a["version"]), a["type"] == "full")):
        # vpk writes the hashes as upper-case hex
        entries.append({"PackageId": PACK_ID, "Version": a["version"], "Type": a["type"].capitalize(),
                        "FileName": a["name"], "SHA1": a["sha1"].upper(), "SHA256": a["sha256"].upper(),
                        "Size": a["size"], "NotesMarkdown": "", "NotesHtml": ""})
        if a["type"] == "full" and "content_sha256" in a:
            if not re.fullmatch(r"[0-9a-f]{64}", a["content_sha256"]):
                die(f"content_sha256 of {a['name']} is not 64 lower-case hex digits")
            digests[a["name"]] = a["content_sha256"]
    return (json.dumps({"Assets": entries, "TetatetContentSha256": digests}, indent=2) + "\n").encode()


def backfill_content_digest(inv: dict, build: str) -> str | None:
    """content_sha256 for a full nupkg recorded before D31: from the publish cache, else from pkgs, in both cases only
    after the bytes match the recorded size and sha256. Saved into the inventory. None (with a warning) when neither
    has the file."""
    rec = nupkg_records(inv)[build]
    full = rec["full"]
    path = CACHE / str(rec.get("release")) / full["name"]
    if path.is_file() and path.stat().st_size == full["size"] and sha256_file(path) == full["sha256"]:
        digest, origin = content_digest(path), str(path)
    else:
        url = f"{BASE}/{PREFIX}/{WIN}/{full['name']}"
        try:
            status, _, body = fetch(url)
            why = f"gives HTTP {status}"
        except (urllib.error.URLError, http.client.HTTPException, OSError) as e:
            status, why = None, f"failed ({type(e).__name__})"
        if status != 200:
            print(f"warning {full['name']}: no content digest recorded, not in {path.parent} and {url} {why}; "
                  f"{RELEASES_WIN} leaves it out of TetatetContentSha256, so the app will not use deltas to reach it",
                  file=sys.stderr)
            return None
        if len(body) != full["size"] or hashlib.sha256(body).hexdigest() != full["sha256"]:
            die(f"{url}: served bytes do not match the size and sha256 in {INVENTORY.name}")
        digest, origin = content_digest(io.BytesIO(body)), url
    full["content_sha256"] = digest
    save_inventory(inv)
    print(f"content digest of {full['name']} from {origin}: {digest}")
    return digest


def win_feed(inv: dict, build: str | None, fetch_all: bool = False) -> bytes | None:
    """releases.win.json for build, or None when there is no full nupkg for it. fetch_all also downloads every listed
    package through pkgs and hashes it: --withdraw signs packages this run did not upload."""
    assets = feed_assets(inv, build) if build else None
    if assets is None:
        return None
    if fetch_all:
        for a in assets:
            verify_served(f"{BASE}/{PREFIX}/{WIN}/{a['name']}", a["sha256"], a["size"])
    for a in assets:
        if a["type"] == "full" and "content_sha256" not in a:
            digest = backfill_content_digest(inv, a["version"])
            if digest is not None:
                a["content_sha256"] = digest
    return releases_doc(assets)


def write_win_feed(body: bytes | None, build: str | None) -> None:
    if body is None:
        print(f"{WIN}: no full nupkg for build {build}; {RELEASES_WIN} is removed")
        write_feed(WIN, RELEASES_WIN, None)
    else:
        write_feed(WIN, RELEASES_WIN, body, build)


def delta_base(inv: dict, build: str) -> str | None:
    """The build whose full nupkg desktop.yaml made this build's delta against: the Full of the live releases.win.json
    (vpk download reads it), or what an earlier run recorded. None when unknown; such a delta is never listed."""
    old = (nupkg_records(inv).get(build) or {}).get("delta") or {}
    if "base" in old:
        return old["base"]
    key = f"{PREFIX}/{WIN}/{RELEASES_WIN}"
    status, _, body = fetch(f"{BASE}/{key}")
    if status == 404:
        return None
    sig_status, _, sig = fetch(f"{BASE}/{key}.sig")
    if status != 200 or sig_status != 200:
        die(f"{key}: HTTP {status}, .sig HTTP {sig_status}")
    try:
        live = verify_feed(CHANNEL, WIN, RELEASES_WIN, body, sig)["build"]
    except FeedError as e:
        die(f"live {key} fails verification ({e.code}): {e}")
    return live if build_key(live) < build_key(build) else None


def live_feed_names() -> set[str]:
    """FileNames the live releases.win.json lists, signed or not: prune never deletes those."""
    status, _, body = fetch(f"{BASE}/{PREFIX}/{WIN}/{RELEASES_WIN}")
    if status == 404:
        return set()
    if status != 200:
        die(f"{PREFIX}/{WIN}/{RELEASES_WIN}: HTTP {status}")
    return {a.get("FileName") for a in json.loads(body).get("Assets", [])}


# --- checks --------------------------------------------------------------------------------------------------------

def check_size(plan: list[dict]) -> None:
    objects = bucket_objects()
    pending = sum(p["size"] for p in plan if p["key"] not in objects or p.get("mutable"))
    total = sum(objects.values())
    print(f"{BUCKET}: {total} bytes now, {pending} to upload, limit {BUCKET_LIMIT}")
    if total + pending > BUCKET_LIMIT:
        die(f"{BUCKET} would hold {total + pending} bytes, over {BUCKET_LIMIT}; run --prune (or --withdraw and --remove "
            "an old release) first")


def check_not_older(targets, manifest: dict, version: str, force: bool) -> None:
    for target, live in current_selectors(sorted(targets)).items():
        if live is None or live.get("release") == version:
            continue
        if build_key(live.get("version", "")) > build_key(manifest["build_version"]):
            if not force:
                die(f"{target}: latest is {live['release']} (build {live['version']}), newer than {version} (build "
                    f"{manifest['build_version']}); pass --force to move latest back on purpose")
            print(f"{target}: moving latest back from {live['release']} because of --force")


# --- source archives -----------------------------------------------------------------------------------------------

def source_name(version: str) -> str:
    return f"tetatet-source-{version}.tar.gz"


def source_key(version: str, name: str) -> str:
    return f"{SOURCE_PREFIX}/{version}/{name}"


def download_source(version: str) -> tuple[pathlib.Path, dict]:
    d = CACHE / version / "source"
    d.mkdir(parents=True, exist_ok=True)
    name = source_name(version)
    subprocess.run(["gh", "release", "download", version, "-R", REPO, "-D", str(d), "--clobber",
                    "-p", name, "-p", f"{name}.sha256"], check=True)
    fields = (d / f"{name}.sha256").read_text().split()
    if len(fields) != 2 or fields[1].lstrip("*") != name or not re.fullmatch(r"[0-9a-f]{64}", fields[0]):
        die(f"{name}.sha256 is not one sha256sum line for {name}")
    got = sha256_file(d / name)
    if got != fields[0]:
        die(f"{name}: sha256 {got} does not match {name}.sha256")
    size = (d / name).stat().st_size
    print(f"verified {name} {size} bytes sha256 {got}")
    return d, {"name": name, "sha256": got, "size": size}


def source_index() -> list[dict]:
    status, _, body = fetch(f"{BASE}/{SOURCE_INDEX}")
    if status == 404:
        return []
    if status != 200:
        die(f"{SOURCE_INDEX}: HTTP {status}")
    return json.loads(body)["releases"]


def write_source_index(releases: list[dict]) -> None:
    doc = {"offer": SOURCE_OFFER, "releases": releases}
    with tempfile.TemporaryDirectory() as tmp:
        (pathlib.Path(tmp) / "latest").write_text(json.dumps(doc, indent=2, sort_keys=True) + "\n")
        os.chmod(tmp, 0o755)
        os.chmod(pathlib.Path(tmp) / "latest", 0o644)
        rclone("copyto", "/data/latest", f"r2:{BUCKET}/{SOURCE_INDEX}", "--metadata",
               "--metadata-set", "content-type=application/json", "--header-upload", "Cache-Control: no-store",
               mount=pathlib.Path(tmp))
    print(f"wrote   {SOURCE_INDEX} ({len(releases)} archive(s))")
    status, headers, body = fetch(f"{BASE}/{SOURCE_INDEX}")
    if status != 200 or json.loads(body) != doc:
        die(f"{SOURCE_INDEX} readback differs (HTTP {status})")
    print(f"readback {SOURCE_INDEX}: ok (cache-control {headers.get('cache-control')}, cf-cache-status {headers.get('cf-cache-status')})")


def version_key(version: str) -> tuple:
    core, _, pre = version[1:].partition("-")
    return tuple(int(p) for p in core.split(".")), pre == "", pre


def publish_source(version: str) -> None:
    d, src = download_source(version)
    name, sums = src["name"], f"{src['name']}.sha256"
    sums_bytes = (d / sums).read_bytes()
    sums_digest = hashlib.sha256(sums_bytes).hexdigest()
    objects = bucket_objects()
    pending = sum(n for k, n in ((source_key(version, name), src["size"]), (source_key(version, sums), len(sums_bytes)))
                  if k not in objects)
    total = sum(objects.values())
    print(f"{BUCKET}: {total} bytes now, {pending} to upload, limit {BUCKET_LIMIT}")
    if total + pending > BUCKET_LIMIT:
        die(f"{BUCKET} would hold {total + pending} bytes, over {BUCKET_LIMIT}; run --prune (or --withdraw and --remove "
            "an old release) first")
    added = upload_immutable(d, name, source_key(version, name), src["sha256"], src["size"], "application/gzip")
    added += upload_immutable(d, sums, source_key(version, sums), sums_digest, len(sums_bytes), "text/plain; charset=utf-8")
    url = f"{BASE}/{source_key(version, name)}"
    verify_served(url, src["sha256"], src["size"])
    verify_served(f"{BASE}/{source_key(version, sums)}", sums_digest, len(sums_bytes))
    releases = source_index()
    old = next((r for r in releases if r.get("release") == version), None)
    if old is not None and (old.get("sha256") != src["sha256"] or old.get("size") != src["size"]):
        die(f"{SOURCE_INDEX} lists {version} with another sha256 or size")
    entry = {"release": version, "url": url, "sha256": src["sha256"], "size": src["size"],
             "sha256_url": f"{BASE}/{source_key(version, sums)}", "pub_date": (old or {}).get("pub_date") or now()}
    releases = sorted([r for r in releases if r.get("release") != version] + [entry],
                      key=lambda r: version_key(r["release"]), reverse=True)
    write_source_index(releases)
    inv = load_inventory()
    inv.setdefault("sources", {})[version] = entry
    save_inventory(inv)
    print(f"published source {version}; {added} bytes added to {BUCKET}")


def require_source(version: str) -> dict:
    entry = next((r for r in source_index() if r.get("release") == version), None)
    if entry is None:
        die(f"{version} has no source archive on pkgs; run publish-desktop --source {version} first (D19)")
    status, length = head(entry["url"])
    if status != 200 or (length is not None and length != entry["size"]):
        die(f"{entry['url']}: HTTP {status}, length {length}; the source archive must be served before the binaries")
    return entry


# --- publish, withdraw, remove -------------------------------------------------------------------------------------

def publish(version: str, force: bool = False) -> None:
    if SOURCE_OFFER is None:
        die("no source offer for the binaries yet: friends would get AGPL object code with no way to get its source. "
            "Settle D19 (public mirror or source tarball on pkgs), then set SOURCE_OFFER")
    # A test build is baked with tetatetUpdateChannel=test and its label carries -test.N (updater.md 4.1).
    if ("-test." in version) != (CHANNEL == "test"):
        die(f"{version} is {'a test' if '-test.' in version else 'not a test'} release label; this is --channel "
            f"{CHANNEL}")
    # Test builds go only to the owner's machines, and source/ is the public list /about reads.
    archive = require_source(version)["url"] if CHANNEL == "stable" else None
    signer()  # refuse before uploading anything when the key is missing or wrong
    inv = load_inventory()
    vers = versions(inv)
    entry = vers.get(version, {})
    if entry.get("withdrawn"):
        die(f"{version} was withdrawn on {entry['withdrawn']}; publish a new release instead")
    d, manifest = download(version)
    # Only manifests from before the updater, which list no nupkg or stub, may leave the channel out.
    updater = any(NUPKG_RE.match(str(f.get("name"))) or f.get("name") in STUB_NAMES.values() for f in manifest["files"])
    if "channel" not in manifest and updater:
        die("desktop.json lists Velopack packages or a stub but has no channel field")
    if manifest.get("channel", "stable") != CHANNEL:
        die(f"desktop.json is a {manifest.get('channel')} build; this is --channel {CHANNEL}")
    plan = plan_files(d, manifest, version)
    targets = {p["target"] for p in plan if "target" in p}
    check_not_older(targets, manifest, version, force)
    build = manifest["build_version"]
    packages = {p["nupkg"]: {k: p[k] for k in ("name", "size", "sha256", "sha1", "content_sha256") if k in p}
                for p in plan if "nupkg" in p}
    old_pk = nupkg_records(inv).get(build) or {}
    if old_pk.get("withdrawn"):
        die(f"build {build} was withdrawn on {old_pk['withdrawn']} (as {old_pk.get('release')})")
    for kind, n in packages.items():
        # records from before D31 have no content_sha256; this run adds it. Every other field must match.
        old_n = old_pk.get(kind)
        if old_n and any(old_n.get(k) != v for k, v in n.items() if k != "content_sha256" or k in old_n):
            die(f"{n['name']} is recorded in {INVENTORY.name} with another size or hash")
    if "delta" in packages:
        # read before any feed is written: the live feed is what the delta was built against
        packages["delta"]["base"] = delta_base(inv, build)
        if packages["delta"]["base"] is None:
            print(f"note    {packages['delta']['name']}: no known base build, so {RELEASES_WIN} does not list it")
    check_size(plan)
    # 1. immutable objects
    added = 0
    for p in plan:
        if not p.get("mutable"):
            added += upload_immutable(d, p["name"], p["key"], p["sha256"], p["size"], p["ctype"], p.get("sha1"))
    for p in plan:
        if not p.get("mutable"):
            verify_served(f"{BASE}/{p['key']}", p["sha256"], p["size"])
    for p in plan:
        if p.get("mutable"):
            upload_stub(d, p)
    if packages:
        # the bytes behind these were verified against desktop.json and read back through pkgs above
        nupkg_records(inv)[build] = {"release": version, "withdrawn": None, "full": packages.get("full"),
                                     "delta": packages.get("delta")}
        save_inventory(inv)
    # 2. feeds, each .sig before its file; releases.win.json before latest, so a client that sees the new latest
    # finds the Velopack feed for it
    pub_date = entry.get("pub_date") or now()
    selectors = selectors_for(plan, manifest, version, pub_date, archive)
    replaced = {s["release"] for s in current_selectors(selectors).values() if s and s.get("release") != version}
    if WIN in selectors:
        write_win_feed(win_feed(inv, build), build)
    for target, selector in sorted(selectors.items()):
        write_selector(target, selector)
    # Saved only after every selector is written and read back.
    for v in replaced:
        if v in vers:
            vers[v]["unreferenced"] = vers[v].get("unreferenced") or now()
    vers[version] = {"build_version": manifest["build_version"], "source_sha": manifest["source_sha"],
                     "pub_date": pub_date, "withdrawn": None, "unreferenced": None,
                     "bytes": sum(p["size"] for p in plan), "selectors": selectors,
                     "packages": sorted(p["name"] for p in plan if "nupkg" in p)}
    save_inventory(inv)
    print(f"published {version} (build {manifest['build_version']}) to {PREFIX}; {added} bytes added to {BUCKET}")


def without_zip(selector: dict) -> dict:
    """A selector as it may be served once it is not the latest: --prune removes its portable zip."""
    return {**selector, "files": {k: v for k, v in selector["files"].items() if k != "zip"}}


def served(selector: dict) -> bool:
    for f in selector["files"].values():
        status, length = head(f["url"])
        if status != 200 or (length is not None and length != f["size"]):
            print(f"  {f['url']}: HTTP {status}, length {length}")
            return False
    return True


def withdraw(version: str) -> None:
    inv = load_inventory()
    vers = versions(inv)
    entry = vers.get(version)
    if entry is None:
        die(f"{version} is not in {INVENTORY.name} for {CHANNEL}")
    signer()
    entry["withdrawn"] = entry.get("withdrawn") or now()
    entry["unreferenced"] = entry.get("unreferenced") or entry["withdrawn"]
    pk = nupkg_records(inv).get(entry["build_version"])
    if pk is not None and pk.get("release") == version:
        pk["withdrawn"] = pk.get("withdrawn") or entry["withdrawn"]
    save_inventory(inv)
    live = current_selectors(set(entry["selectors"]) | {WIN})
    fallbacks = {}
    for target, selector in sorted(live.items()):
        if selector is None or selector.get("release") != version:
            if target in entry["selectors"]:
                print(f"{target}: latest is {selector and selector.get('release')}, not {version}; unchanged")
            continue
        previous = [(v, e) for v, e in vers.items()
                    if v != version and not e.get("withdrawn") and target in e["selectors"]]
        previous.sort(key=lambda ve: age_key(ve[1]), reverse=True)
        fallback = None
        for v, e in previous:
            candidate = without_zip(e["selectors"][target])
            if served(candidate):
                fallback = candidate
                break
            print(f"{target}: {v}'s files are not all served; not pointing latest at it")
        fallbacks[target] = fallback
    # releases.win.json is built and its packages fetched and hashed before any selector moves. It is rewritten also
    # when latest stays, since the withdrawn build's delta may be in the current build's chain.
    if WIN in fallbacks:
        win_build = (fallbacks[WIN] or {}).get("version")
        win_body = win_feed(inv, win_build, fetch_all=True)
    elif live.get(WIN):
        win_build = live[WIN]["version"]
        status_, _, live_body = fetch(f"{BASE}/{PREFIX}/{WIN}/{RELEASES_WIN}")
        if win_feed(inv, win_build) != (live_body if status_ == 200 else None):
            print(f"{WIN}: latest stays, but {RELEASES_WIN} for build {win_build} changes")
            write_win_feed(win_feed(inv, win_build, fetch_all=True), win_build)
    for target, fallback in sorted(fallbacks.items()):
        if target == WIN:
            write_win_feed(win_body, win_build)
        write_selector(target, fallback)
        if fallback is not None:
            vers[fallback["release"]]["unreferenced"] = None
            save_inventory(inv)
    print(f"withdrew {version} from {PREFIX}")


def remove(version: str) -> None:
    inv = load_inventory()
    vers = versions(inv)
    entry = vers.get(version)
    if entry is None:
        die(f"{version} is not in {INVENTORY.name} for {CHANNEL}")
    live = current_selectors(entry["selectors"].keys())
    named = [t for t, s in live.items() if s and s.get("release") == version]
    if named:
        die(f"latest still names {version} for {named}; withdraw it first")
    removed, urls = 0, []
    for target, selector in entry["selectors"].items():
        for f in selector["files"].values():
            key = f"{PREFIX}/{target}/{version}/{f['name']}"
            if delete_key(key):
                removed += f["size"]
                urls.append(f"{BASE}/{key}")
    del vers[version]
    save_inventory(inv)
    # The edge may still hold copies (cached for a year); bin/publish-desktop purges these URLs.
    write_purge_list(f"{CHANNEL}-{version}", urls)
    print(f"removed {version}; {removed} bytes deleted from {BUCKET}")


def write_purge_list(tag: str, urls: list[str]) -> None:
    CACHE.mkdir(parents=True, exist_ok=True)
    path = CACHE / f"purge-{tag}.txt"
    old = path.read_text() if path.exists() else ""
    path.write_text(old + "".join(u + "\n" for u in urls))


# --- retention (updater.md 4.7) ------------------------------------------------------------------------------------

def prune(apply: bool) -> None:
    """Keep what a live feed names, the release before the current one, the current full nupkg and the newest deltas.
    Everything else in this channel goes. Dry run unless apply."""
    inv = load_inventory()
    vers = versions(inv)
    keep_n = RETENTION[CHANNEL]["releases"]
    targets = sorted({t for e in vers.values() for t in e["selectors"]} | {WIN, "linux/x64"})
    live = current_selectors(targets)
    named = {s["release"] for s in live.values() if s}
    ordered = sorted((v for v, e in vers.items() if not e.get("withdrawn")), key=lambda v: age_key(vers[v]),
                     reverse=True)
    current = max((v for v in named if v in vers), key=lambda v: age_key(vers[v]), default=None)
    older = [v for v in ordered if v not in named and (current is None or age_key(vers[v]) < age_key(vers[current]))]
    previous = older[:max(0, keep_n - 1)] if current else older[:keep_n]
    doomed = []
    print(f"{PREFIX}: releases")
    for v, e in sorted(vers.items(), key=lambda ve: age_key(ve[1])):
        if v in named:
            why = "a selector names it"
        elif v in previous:
            why = "the release before the current one"
        else:
            doomed.append(v)
            why = f"remove ({e['bytes']} bytes)"
        print(f"  {v}: {why}")
    # Only the latest release keeps its portable zip on R2 (owner, 2026-10-31); a kept release loses it once
    # latest stops naming it.
    zips = []
    for v in sorted(set(vers) - set(doomed)):
        for target, sel in vers[v]["selectors"].items():
            f = sel["files"].get("zip")
            live_sel = live.get(target)
            if f and not (live_sel and live_sel.get("release") == v and "zip" in live_sel.get("files", {})):
                zips.append((v, target, f))
                print(f"  {v}: remove {f['name']} ({f['size']} bytes), only the latest release keeps its portable zip")
    win = live.get(WIN)
    nupkgs = nupkgs_in_bucket()
    if win is None:
        print(f"{PREFIX}/{WIN}: no latest, so no current build; keeping all {len(nupkgs)} nupkg(s)")
        keep_pkgs = {n["name"] for n in nupkgs}
    else:
        keep_pkgs = {a["name"] for a in feed_assets(inv, win["version"]) or []} | live_feed_names()
    doomed_pkgs = [n for n in sorted(nupkgs, key=lambda n: (build_key(n["version"]), n["type"]))
                   if n["name"] not in keep_pkgs]
    print(f"{PREFIX}/{WIN}: nupkgs")
    for n in sorted(nupkgs, key=lambda n: (build_key(n["version"]), n["type"])):
        print(f"  {n['name']}: {'remove (' + str(n['size']) + ' bytes)' if n in doomed_pkgs else 'keep'}")
    if not doomed and not zips and not doomed_pkgs:
        print("nothing to prune")
        return
    if not apply:
        print(f"would remove {len(doomed)} release(s), {len(zips)} zip(s), {len(doomed_pkgs)} nupkg(s); "
              "rerun with --prune --apply")
        return
    for v in doomed:
        remove(v)
    urls = []
    inv = load_inventory()
    vers = versions(inv)
    for v, target, f in zips:
        key = f"{PREFIX}/{target}/{v}/{f['name']}"
        if delete_key(key):
            urls.append(f"{BASE}/{key}")
        vers[v]["selectors"][target]["files"].pop("zip", None)
        vers[v]["bytes"] -= f["size"]
        save_inventory(inv)
    # A pruned package's record stays, without the package: its build may still be the base of a listed delta.
    records = nupkg_records(inv)
    for n in doomed_pkgs:
        key = f"{PREFIX}/{WIN}/{n['name']}"
        if delete_key(key):
            urls.append(f"{BASE}/{key}")
        rec = records.get(n["version"])
        if rec and (rec.get(n["type"]) or {}).get("name") == n["name"]:
            rec[n["type"]] = None
            save_inventory(inv)
    write_purge_list(f"{CHANNEL}-prune", urls)


def wipe_test(apply: bool) -> None:
    set_channel("test")
    objects = {k: n for k, n in bucket_objects().items() if k.startswith(PREFIX + "/")}
    for k in sorted(objects):
        print(f"  {k} ({objects[k]} bytes)")
    if not objects:
        print(f"nothing under {PREFIX}/")
        return
    if not apply:
        print(f"would delete {len(objects)} object(s), {sum(objects.values())} bytes; rerun with --wipe-test --apply")
        return
    # Feeds first, so no client is pointed at files that are already gone.
    order = sorted(objects, key=lambda k: (not k.endswith(("/latest", "/" + RELEASES_WIN)), not k.endswith(".sig"), k))
    for k in order:
        rclone("deletefile", f"r2:{BUCKET}/{k}")
        print(f"deleted {k}")
    inv = load_inventory()
    if inv.get("channels", {}).pop("test", None) is not None:
        if not inv["channels"]:
            del inv["channels"]
        save_inventory(inv)
    write_purge_list("test-wipe", [f"{BASE}/{k}" for k in order])
    print(f"wiped {PREFIX}/: {len(objects)} object(s), {sum(objects.values())} bytes")


# --- status --------------------------------------------------------------------------------------------------------

def feed_state(target: str, name: str) -> str:
    key = f"{PREFIX}/{target}/{name}"
    status, _, body = fetch(f"{BASE}/{key}")
    if status == 404:
        return "none"
    sig_status, _, sig = fetch(f"{BASE}/{key}.sig")
    if status != 200 or sig_status != 200:
        return f"HTTP {status}, .sig HTTP {sig_status}"
    try:
        fields = verify_feed(CHANNEL, target, name, body, sig)
    except FeedError as e:
        return f"signature FAILED ({e.code}): {e}"
    return f"signed by {json.loads(sig)['key_id']}, build {fields['build']}, ts {fields['ts']}"


def status() -> None:
    inv = load_inventory()
    vers = versions(inv)
    targets = sorted({t for e in vers.values() for t in e["selectors"]} | {WIN, "linux/x64"})
    for target, selector in current_selectors(targets).items():
        print(f"latest {PREFIX}/{target}: {selector['release'] + ' build ' + selector['version'] if selector else 'none'}")
        for name in ("latest", RELEASES_WIN) if target == WIN else ("latest",):
            print(f"  {name}: {feed_state(target, name)}")
    objects = bucket_objects()
    print(f"{BUCKET}: {len(objects)} objects, {sum(objects.values())} bytes (publish refuses above {BUCKET_LIMIT})")
    for v, e in sorted(vers.items()):
        print(f"  {v}: build {e['build_version']}, published {e['pub_date']}, withdrawn {e.get('withdrawn')}, "
              f"unreferenced {e.get('unreferenced')}, {e['bytes']} bytes")
    for r in source_index():
        print(f"source {r['release']}: {r['size']} bytes, sha256 {r['sha256']}, published {r['pub_date']}")


def main(argv: list[str]) -> None:
    argv = list(argv)
    explicit = None
    if "--channel" in argv:
        i = argv.index("--channel")
        if i + 1 < len(argv):
            explicit = argv[i + 1]
            set_channel(explicit)
            del argv[i:i + 2]
    if "--channel" not in argv:
        if argv in (["--wipe-test"], ["--wipe-test", "--apply"]):
            if explicit not in (None, "test"):
                die("--wipe-test only ever deletes desktop/test/")
            return wipe_test(apply=len(argv) == 2)
        if argv == ["--check-key"]:
            return check_key()
        if argv == ["--status"]:
            return status()
        if argv in (["--prune"], ["--prune", "--apply"]):
            return prune(apply=len(argv) == 2)
        if len(argv) == 2 and argv[0] == "--source" and VERSION_RE.match(argv[1]):
            if CHANNEL != "stable":
                die("source archives are published for stable releases only")
            return publish_source(argv[1])
        if len(argv) == 2 and argv[0] in ("--withdraw", "--remove") and VERSION_RE.match(argv[1]):
            return withdraw(argv[1]) if argv[0] == "--withdraw" else remove(argv[1])
        if len(argv) == 1 and VERSION_RE.match(argv[0]):
            return publish(argv[0])
        if len(argv) == 2 and argv[0] == "--force" and VERSION_RE.match(argv[1]):
            return publish(argv[1], force=True)
    print(__doc__, file=sys.stderr)
    sys.exit(2)


IMAGE = rclone_image()
if __name__ == "__main__":
    main(sys.argv[2:])
