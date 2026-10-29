#!/usr/bin/env python3
"""Publish the desktop apps of a tet-a-tet GitHub Release to pkgs.tetatet.app.br (R2 bucket tetatet-releases).

Run through bin/publish-desktop, which loads the bucket-scoped R2 keys with with-secret. Usage:
  publish-desktop [--force] vX.Y.Z     download, verify, upload immutable objects, then move the latest selectors.
                                       Refused when the bucket would pass 4 GB, when no source offer is set (D19),
                                       and, without --force, when latest already names a newer build
  publish-desktop --withdraw vX.Y.Z    point every selector that names vX.Y.Z at the newest earlier release whose
                                       files are still served (or delete it when there is none), then read back
  publish-desktop --remove vX.Y.Z      delete vX.Y.Z's objects; refused while a selector still names it
  publish-desktop --prune [--apply]    list (or, with --apply, remove) releases that no selector names, that are not
                                       among the two newest, and that nothing has named for 30 days (plan W4.5 step 6)
  publish-desktop --status             selectors, bucket size and inventory

Layout: desktop/stable/<platform>/<arch>/<vX.Y.Z>/<file> (immutable, cached a year) and
desktop/stable/<platform>/<arch>/latest (JSON, no-store). <platform> is Node's process.platform (linux,
win32), because that is the path the app polls. latest carries version (the app's CalVer build version,
which the app compares), release, pub_date, files.<format>.{url,sha256,size} and source.
Every step is safe to rerun: objects that exist with the same sha256 are skipped, a different one stops.
release/desktop-inventory.json records what was published and withdrawn. publish saves it only after every selector
is written and read back; if it stops halfway, rerun it.
"""
import datetime as dt
import hashlib
import json
import os
import pathlib
import re
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request

REPO = "Dagdelo/tet-a-tet"
BUCKET = "tetatet-releases"
BASE = "https://pkgs.tetatet.app.br"
PREFIX = "desktop/stable"
IMMUTABLE = "public, max-age=31536000, immutable"
TYPES = {".AppImage": "application/octet-stream", ".deb": "application/vnd.debian.binary-package",
         ".exe": "application/vnd.microsoft.portable-executable", ".zip": "application/zip"}
VERSION_RE = re.compile(r"^v\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$")
# The tetatet buckets share R2's 10 GB of free storage; a release is about 1.3 GB.
BUCKET_LIMIT = 4_000_000_000
KEEP_NEWEST, KEEP_DAYS = 2, 30
# Where friends get the Corresponding Source of these AGPL binaries. The fork is private, so this stays None, and
# publish refuses, until D19 settles on a public mirror or a source tarball next to the binaries.
SOURCE_OFFER: str | None = None
DEPLOY = pathlib.Path(sys.argv[1])
INVENTORY = DEPLOY / "release" / "desktop-inventory.json"
CACHE = pathlib.Path.home() / ".cache" / "tetatet-desktop"


def die(msg: str) -> None:
    print(f"publish-desktop: {msg}", file=sys.stderr)
    sys.exit(1)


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


def sha256_file(path: pathlib.Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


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


def build_key(build_version: str) -> tuple[int, ...]:
    if not re.fullmatch(r"\d+(\.\d+)*", build_version or ""):
        die(f"unexpected build version {build_version!r}")
    return tuple(int(p) for p in build_version.split("."))


def now() -> str:
    return dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def age_key(entry: dict) -> tuple:
    return entry["pub_date"], build_key(entry["build_version"])


def parse_time(stamp: str) -> dt.datetime:
    return dt.datetime.strptime(stamp, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=dt.timezone.utc)


def load_inventory() -> dict:
    if INVENTORY.exists():
        return json.loads(INVENTORY.read_text())
    return {"bucket": BUCKET, "base": BASE, "versions": {}}


def save_inventory(inv: dict) -> None:
    INVENTORY.parent.mkdir(parents=True, exist_ok=True)
    INVENTORY.write_text(json.dumps(inv, indent=2, sort_keys=True) + "\n")


def download(version: str) -> tuple[pathlib.Path, dict]:
    d = CACHE / version
    d.mkdir(parents=True, exist_ok=True)
    subprocess.run(["gh", "release", "download", version, "-R", REPO, "-D", str(d), "--clobber",
                    "-p", "tetatet-*", "-p", "SHA256SUMS", "-p", "desktop.json"], check=True)
    manifest = json.loads((d / "desktop.json").read_text())
    if manifest.get("release") != version:
        die(f"desktop.json is for {manifest.get('release')}, not {version}")
    sums = {}
    for line in (d / "SHA256SUMS").read_text().splitlines():
        digest, name = line.split(maxsplit=1)
        sums[name.lstrip("*")] = digest
    if sorted(sums) != sorted(f["name"] for f in manifest["files"]):
        die("SHA256SUMS and desktop.json list different files")
    for f in manifest["files"]:
        p = d / f["name"]
        got = sha256_file(p)
        if got != sums[f["name"]] or got != f["sha256"] or p.stat().st_size != f["size"]:
            die(f"{f['name']}: sha256 or size does not match SHA256SUMS/desktop.json")
        print(f"verified {f['name']} {f['size']} bytes sha256 {got}")
    return d, manifest


def object_key(f: dict, version: str) -> str:
    return f"{PREFIX}/{f['platform']}/{f['arch']}/{version}/{f['name']}"


def upload_objects(d: pathlib.Path, manifest: dict, version: str) -> int:
    added = 0
    for f in manifest["files"]:
        key = object_key(f, version)
        folder = key.rsplit("/", 1)[0]
        existing = {o["Name"]: o for o in remote_dir(folder)}
        if f["name"] in existing:
            meta = existing[f["name"]].get("Metadata") or {}
            if meta.get("sha256") != f["sha256"] or existing[f["name"]].get("Size") != f["size"]:
                die(f"{key} exists with a different sha256 or size; refusing to overwrite an immutable object")
            print(f"exists  {key}")
            continue
        ctype = TYPES[pathlib.Path(f["name"]).suffix]
        rclone("copyto", f"/data/{f['name']}", f"r2:{BUCKET}/{key}", "--metadata",
               "--metadata-set", f"sha256={f['sha256']}", "--metadata-set", f"content-type={ctype}",
               "--header-upload", f"Cache-Control: {IMMUTABLE}", mount=d)
        added += f["size"]
        print(f"uploaded {key}")
    return added


def verify_public(manifest: dict, version: str) -> None:
    for f in manifest["files"]:
        url = f"{BASE}/{object_key(f, version)}"
        status, headers, body = fetch(url)
        if status != 200:
            die(f"{url}: HTTP {status}")
        if len(body) != f["size"] or hashlib.sha256(body).hexdigest() != f["sha256"]:
            die(f"{url}: served bytes do not match")
        if "immutable" not in headers.get("cache-control", ""):
            die(f"{url}: Cache-Control is {headers.get('cache-control')!r}")
        print(f"served  {url} ok (cache-control {headers.get('cache-control')}, cf-cache-status {headers.get('cf-cache-status')})")


def selectors_for(manifest: dict, version: str, pub_date: str) -> dict:
    out: dict[str, dict] = {}
    for f in manifest["files"]:
        target = f"{f['platform']}/{f['arch']}"
        sel = out.setdefault(target, {
            "version": manifest["build_version"], "release": version, "pub_date": pub_date, "files": {},
            "source": {"url": SOURCE_OFFER, "sha": manifest["source_sha"]},
        })
        sel["files"][f["format"]] = {"url": f"{BASE}/{object_key(f, version)}", "sha256": f["sha256"], "size": f["size"],
                                     "name": f["name"]}
    return out


def write_selector(target: str, selector: dict | None) -> None:
    key = f"{PREFIX}/{target}/latest"
    if selector is None:
        rclone("deletefile", f"r2:{BUCKET}/{key}")
        print(f"deleted {key}")
    else:
        with tempfile.TemporaryDirectory() as tmp:
            (pathlib.Path(tmp) / "latest").write_text(json.dumps(selector, indent=2, sort_keys=True) + "\n")
            os.chmod(tmp, 0o755)
            os.chmod(pathlib.Path(tmp) / "latest", 0o644)
            rclone("copyto", "/data/latest", f"r2:{BUCKET}/{key}", "--metadata",
                   "--metadata-set", "content-type=application/json", "--header-upload", "Cache-Control: no-store",
                   mount=pathlib.Path(tmp))
        print(f"wrote   {key} -> {selector['release']}")
    status, headers, body = fetch(f"{BASE}/{key}")
    if selector is None:
        if status != 404:
            die(f"{key} still served after delete (HTTP {status})")
        print(f"readback {key}: 404 as expected")
        return
    if status != 200 or json.loads(body) != selector:
        die(f"{key} readback differs (HTTP {status})")
    print(f"readback {key}: ok (cache-control {headers.get('cache-control')}, cf-cache-status {headers.get('cf-cache-status')})")


def current_selectors(targets) -> dict:
    out = {}
    for target in targets:
        status, _, body = fetch(f"{BASE}/{PREFIX}/{target}/latest")
        out[target] = json.loads(body) if status == 200 else None
    return out


def check_size(manifest: dict, version: str) -> None:
    objects = bucket_objects()
    pending = sum(f["size"] for f in manifest["files"] if object_key(f, version) not in objects)
    total = sum(objects.values())
    print(f"{BUCKET}: {total} bytes now, {pending} to upload, limit {BUCKET_LIMIT}")
    if total + pending > BUCKET_LIMIT:
        die(f"{BUCKET} would hold {total + pending} bytes, over {BUCKET_LIMIT}; run --prune (or --withdraw and --remove "
            "an old release) first")


def check_not_older(manifest: dict, version: str, force: bool) -> None:
    targets = sorted({f"{f['platform']}/{f['arch']}" for f in manifest["files"]})
    for target, live in current_selectors(targets).items():
        if live is None or live.get("release") == version:
            continue
        if build_key(live.get("version", "")) > build_key(manifest["build_version"]):
            if not force:
                die(f"{target}: latest is {live['release']} (build {live['version']}), newer than {version} (build "
                    f"{manifest['build_version']}); pass --force to move latest back on purpose")
            print(f"{target}: moving latest back from {live['release']} because of --force")


def publish(version: str, force: bool = False) -> None:
    if SOURCE_OFFER is None:
        die("no source offer for the binaries yet: friends would get AGPL object code with no way to get its source. "
            "Settle D19 (public mirror or source tarball on pkgs), then set SOURCE_OFFER")
    inv = load_inventory()
    entry = inv["versions"].get(version, {})
    if entry.get("withdrawn"):
        die(f"{version} was withdrawn on {entry['withdrawn']}; publish a new release instead")
    d, manifest = download(version)
    check_not_older(manifest, version, force)
    check_size(manifest, version)
    added = upload_objects(d, manifest, version)
    verify_public(manifest, version)
    pub_date = entry.get("pub_date") or now()
    selectors = selectors_for(manifest, version, pub_date)
    replaced = {s["release"] for s in current_selectors(selectors).values() if s and s.get("release") != version}
    for target, selector in sorted(selectors.items()):
        write_selector(target, selector)
    # Saved only after every selector is written and read back.
    for v in replaced:
        if v in inv["versions"]:
            inv["versions"][v]["unreferenced"] = inv["versions"][v].get("unreferenced") or now()
    inv["versions"][version] = {"build_version": manifest["build_version"], "source_sha": manifest["source_sha"],
                                "pub_date": pub_date, "withdrawn": None, "unreferenced": None,
                                "bytes": sum(f["size"] for f in manifest["files"]), "selectors": selectors}
    save_inventory(inv)
    print(f"published {version} (build {manifest['build_version']}); {added} bytes added to {BUCKET}")


def served(selector: dict) -> bool:
    for f in selector["files"].values():
        status, length = head(f["url"])
        if status != 200 or (length is not None and length != f["size"]):
            print(f"  {f['url']}: HTTP {status}, length {length}")
            return False
    return True


def withdraw(version: str) -> None:
    inv = load_inventory()
    entry = inv["versions"].get(version)
    if entry is None:
        die(f"{version} is not in {INVENTORY.name}")
    entry["withdrawn"] = entry.get("withdrawn") or now()
    entry["unreferenced"] = entry.get("unreferenced") or entry["withdrawn"]
    save_inventory(inv)
    live = current_selectors(entry["selectors"].keys())
    for target, selector in sorted(live.items()):
        if selector is None or selector.get("release") != version:
            print(f"{target}: latest is {selector and selector.get('release')}, not {version}; unchanged")
            continue
        previous = [(v, e) for v, e in inv["versions"].items()
                    if v != version and not e.get("withdrawn") and target in e["selectors"]]
        previous.sort(key=lambda ve: age_key(ve[1]), reverse=True)
        fallback = None
        for v, e in previous:
            if served(e["selectors"][target]):
                fallback = e["selectors"][target]
                break
            print(f"{target}: {v}'s files are not all served; not pointing latest at it")
        write_selector(target, fallback)
        if fallback is not None:
            inv["versions"][fallback["release"]]["unreferenced"] = None
            save_inventory(inv)
    print(f"withdrew {version}")


def prune(apply: bool) -> None:
    inv = load_inventory()
    targets = sorted({t for e in inv["versions"].values() for t in e["selectors"]})
    named = {s["release"] for s in current_selectors(targets).values() if s}
    newest = sorted((v for v, e in inv["versions"].items() if not e.get("withdrawn")),
                    key=lambda v: age_key(inv["versions"][v]), reverse=True)[:KEEP_NEWEST]
    cutoff = dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=KEEP_DAYS)
    doomed = []
    for v, e in sorted(inv["versions"].items(), key=lambda ve: age_key(ve[1])):
        last = e.get("unreferenced") or e.get("withdrawn") or e["pub_date"]
        if v in named:
            why = "a selector names it"
        elif v in newest:
            why = f"one of the {KEEP_NEWEST} newest"
        elif parse_time(last) > cutoff:
            why = f"last named {last}, under {KEEP_DAYS} days ago"
        else:
            doomed.append(v)
            why = f"remove ({e['bytes']} bytes, last named {last})"
        print(f"  {v}: {why}")
    if not doomed:
        print("nothing to prune")
        return
    if not apply:
        print(f"would remove {', '.join(doomed)}; rerun with --prune --apply")
        return
    for v in doomed:
        remove(v)


def remove(version: str) -> None:
    inv = load_inventory()
    entry = inv["versions"].get(version)
    if entry is None:
        die(f"{version} is not in {INVENTORY.name}")
    live = current_selectors(entry["selectors"].keys())
    named = [t for t, s in live.items() if s and s.get("release") == version]
    if named:
        die(f"latest still names {version} for {named}; withdraw it first")
    removed, urls = 0, []
    for target, selector in entry["selectors"].items():
        for f in selector["files"].values():
            key = f"{PREFIX}/{target}/{version}/{f['name']}"
            if any(o["Name"] == f["name"] for o in remote_dir(key.rsplit("/", 1)[0])):
                rclone("deletefile", f"r2:{BUCKET}/{key}")
                removed += f["size"]
                urls.append(f"{BASE}/{key}")
                print(f"deleted {key}")
    del inv["versions"][version]
    save_inventory(inv)
    # The edge may still hold copies (cached for a year); bin/publish-desktop purges these URLs.
    CACHE.mkdir(parents=True, exist_ok=True)
    (CACHE / f"purge-{version}.txt").write_text("".join(u + "\n" for u in urls))
    print(f"removed {version}; {removed} bytes deleted from {BUCKET}")


def status() -> None:
    inv = load_inventory()
    targets = sorted({t for e in inv["versions"].values() for t in e["selectors"]}) or ["linux/x64", "win32/x64"]
    for target, selector in current_selectors(targets).items():
        print(f"latest {target}: {selector['release'] + ' build ' + selector['version'] if selector else 'none'}")
    objects = bucket_objects()
    print(f"{BUCKET}: {len(objects)} objects, {sum(objects.values())} bytes (publish refuses above {BUCKET_LIMIT})")
    for v, e in sorted(inv["versions"].items()):
        print(f"  {v}: build {e['build_version']}, published {e['pub_date']}, withdrawn {e.get('withdrawn')}, "
              f"unreferenced {e.get('unreferenced')}, {e['bytes']} bytes")


def main(argv: list[str]) -> None:
    if argv == ["--status"]:
        return status()
    if argv in (["--prune"], ["--prune", "--apply"]):
        return prune(apply=len(argv) == 2)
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
