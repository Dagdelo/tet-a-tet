#!/usr/bin/env python3
"""Offline self-test of bin/publish-desktop.py: R2 (rclone), pkgs.tetatet.app.br and gh are replaced by an in-memory
bucket, and the signing keys are throwaway keys made here, so it needs no secrets or network. Covers the size limit,
the source-offer and older-release refusals, the inventory being saved only after the selectors, withdraw, the
source archives, and the updater feed (tet-a-tet tetatet/docs/updater.md 4.1, 4.2, 4.7): nupkg and stub uploads,
--channel, releases.win.json, Ed25519 signing and verification with the exact payload, upload order, bare
FileNames, the latest stable portable zip on R2, releases.win.json built from the inventory along the delta lineage and refused
when the bucket's packages differ, the release label and desktop.json channel checks, retention in --prune,
--wipe-test, the content digest of full nupkgs (D31), and the cross-language vectors tests/feed-sig-vector.json and
tests/nupkg-content-digest-vector.json. --write-vector rewrites both.
Usage: python3 -I scripts/publish-desktop-selftest.py [--write-vector]"""
import base64
import contextlib
import hashlib
import importlib.util
import io
import json
import os
import pathlib
import sys
import tempfile
import unittest
import urllib.error
import warnings
import zipfile
import zlib

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

ROOT = pathlib.Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "bin" / "publish-desktop.py"
VECTOR = ROOT / "tests" / "feed-sig-vector.json"
DIGEST_VECTOR = ROOT / "tests" / "nupkg-content-digest-vector.json"
DEPLOY = pathlib.Path(tempfile.mkdtemp())
(DEPLOY / "release" / "x").mkdir(parents=True)
(DEPLOY / "release" / "x" / "images.lock").write_text("aux:rclone\trclone@sha256:test\n")
ARGS = sys.argv[1:]
sys.dont_write_bytecode = True
sys.argv = ["publish-desktop.py", str(DEPLOY)]
spec = importlib.util.spec_from_file_location("pd", SCRIPT)
pd = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pd)
pd.CACHE = DEPLOY / "cache"


def raw_public(key: Ed25519PrivateKey) -> str:
    return base64.b64encode(key.public_key().public_bytes(serialization.Encoding.Raw,
                                                          serialization.PublicFormat.Raw)).decode()


def raw_seed(key: Ed25519PrivateKey) -> str:
    return base64.b64encode(key.private_bytes(serialization.Encoding.Raw, serialization.PrivateFormat.Raw,
                                              serialization.NoEncryption())).decode()


# Throwaway keys: tk1 signs, tk2 is only baked.
KEYS = {"tk1": Ed25519PrivateKey.generate(), "tk2": Ed25519PrivateKey.generate()}
pd.PUBLIC_KEYS = {k: raw_public(v) for k, v in KEYS.items()}
SEED = raw_seed(KEYS["tk1"])


def use_key(key_id="tk1", seed=None):
    os.environ["FEED_SIGNING_KEY_ID"] = key_id
    os.environ["FEED_SIGNING_KEY"] = SEED if seed is None else seed
    pd.take_signing_key()


BUCKET: dict[str, bytes] = {}
META: dict[str, dict] = {}
ORDER: list[tuple[str, str]] = []
FAIL_SELECTOR = {"target": None}


class Died(Exception):
    pass


def die(msg):
    raise Died(msg)


def rclone(*args, mount=None, capture=True, ok=(0,)):
    cmd = args[0]
    if cmd == "lsjson":
        path = args[-1].split(":", 1)[1]
        prefix = path[len(pd.BUCKET):].lstrip("/")
        if "-R" in args:
            return json.dumps([{"Path": k, "Size": len(v)} for k, v in BUCKET.items()])
        return json.dumps([{"Name": k[len(prefix) + 1:], "Size": len(v), "Metadata": META[k]}
                           for k, v in BUCKET.items() if k.startswith(prefix + "/") and "/" not in k[len(prefix) + 1:]])
    if cmd == "copyto":
        key = args[2].split(":", 1)[1][len(pd.BUCKET) + 1:]
        if key.endswith("/latest") and FAIL_SELECTOR["target"] and FAIL_SELECTOR["target"] in key:
            die("simulated selector failure")
        meta = {}
        for i, a in enumerate(args):
            if a == "--metadata-set":
                k, v = args[i + 1].split("=", 1)
                meta[k] = v
            if a == "--header-upload":
                meta["cache-control"] = args[i + 1].split(": ", 1)[1]
        BUCKET[key] = (mount / args[1][len("/data/"):]).read_bytes()
        META[key] = meta
        ORDER.append(("put", key))
        return ""
    if cmd == "deletefile":
        key = args[1].split(":", 1)[1][len(pd.BUCKET) + 1:]
        BUCKET.pop(key, None)
        META.pop(key, None)
        ORDER.append(("del", key))
        return ""
    raise AssertionError(args)


def key_of(url):
    return url[len(pd.BASE) + 1:].split("?", 1)[0]


def fetch(url):
    key = key_of(url)
    body = BUCKET.get(key)
    if body is None:
        return 404, {}, b""
    return 200, {"cache-control": META[key].get("cache-control", "")}, body


def head(url):
    body = BUCKET.get(key_of(url))
    return (200, len(body)) if body is not None else (404, None)


def make_zip(entries, compression=zipfile.ZIP_DEFLATED, flags=0, clear=0, replace=()) -> bytes:
    """A zip with a fixed timestamp, so the same entries give the same bytes. entries: [(name, bytes)]; a name ending
    in / is a directory. flags are set and clear cleared in every local and central header (zipfile itself sets
    them), and each (old, new) in replace swaps bytes of the same length, for names zipfile will not write."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for name, data in entries:
            info = zipfile.ZipInfo(name, date_time=(2026, 10, 31, 12, 0, 0))
            info.compress_type = compression
            z.writestr(info, data)
    out = bytearray(buf.getvalue())
    for sig, at in ((b"PK\x03\x04", 6), (b"PK\x01\x02", 8)):
        i = out.find(sig) if flags or clear else -1
        while i >= 0:
            bits = (int.from_bytes(out[i + at:i + at + 2], "little") | flags) & ~clear
            out[i + at:i + at + 2] = bits.to_bytes(2, "little")
            i = out.find(sig, i + 4)
    for old, new in replace:
        assert len(old) == len(new)
        out = out.replace(old, new)
    return bytes(out)


def nupkg_entries(text: str) -> list[tuple[str, bytes]]:
    return [("[Content_Types].xml", b"<Types/>"), ("lib/", b""), ("lib/app/tetatet.exe", text.encode() * 20),
            ("tetatet_desktop.nuspec", b"<package/>")]


def make_download(build, size=1000, channel="stable", delta=True, stub=True, extra=()):
    def download(version):
        d = pd.CACHE / version
        d.mkdir(parents=True, exist_ok=True)
        names = [("linux", "linux-x64.AppImage"), ("win32", "win-x64-setup.exe"), ("win32", "win-x64-portable.zip")]
        names = [(p, f"tetatet-{version[1:]}-{n}") for p, n in names]
        if channel == "stable":
            names.append(("linux", f"tetatet-{version[1:]}-linux-x64.deb"))
        names.append(("win32", f"tetatet_desktop-{build}-full.nupkg"))
        if delta:
            names.append(("win32", f"tetatet_desktop-{build}-delta.nupkg"))
        if stub:
            names.append(("win32", pd.STUB_NAMES[channel]))
        names += list(extra)
        files = []
        for platform, fname in names:
            if fname.endswith("-full.nupkg"):
                data = make_zip(nupkg_entries(version + build + fname))
            else:
                data = (version + build + fname).encode().ljust(size, b".")
            (d / fname).write_bytes(data)
            files.append({"name": fname, "platform": platform, "arch": "x64", "size": len(data),
                          "sha256": hashlib.sha256(data).hexdigest()})
        return d, {"release": version, "build_version": build, "source_sha": "abc", "channel": channel,
                   "files": files}
    return download


def make_download_source(content=b"", size=500):
    def download_source(version):
        d = pd.CACHE / version / "source"
        d.mkdir(parents=True, exist_ok=True)
        name = pd.source_name(version)
        data = (content or (version + name).encode()).ljust(size, b"#")
        (d / name).write_bytes(data)
        digest = hashlib.sha256(data).hexdigest()
        (d / f"{name}.sha256").write_text(f"{digest}  {name}\n")
        return d, {"name": name, "sha256": digest, "size": len(data)}
    return download_source


pd.die, pd.rclone, pd.fetch, pd.head = die, rclone, fetch, head
pd.SOURCE_OFFER = "https://example.invalid/source"
pd.download_source = make_download_source()


def source_list():
    raw = BUCKET.get(pd.SOURCE_INDEX)
    return [r["release"] for r in json.loads(raw)["releases"]] if raw else []


def latest(target="linux/x64"):
    raw = BUCKET.get(f"{pd.PREFIX}/{target}/latest")
    return json.loads(raw)["release"] if raw else None


def feed(target, name):
    key = f"{pd.PREFIX}/{target}/{name}"
    return BUCKET.get(key), BUCKET.get(f"{key}.sig")


def inventory():
    return pd.versions(json.loads(pd.INVENTORY.read_text())) if pd.INVENTORY.exists() else {}


def keys_under(fragment):
    return sorted(k for k in BUCKET if fragment in k)


def inventory_nupkgs():
    return pd.nupkg_records(json.loads(pd.INVENTORY.read_text())) if pd.INVENTORY.exists() else {}


EVIL = b"EVIL".ljust(1000, b"!")


def plant(key, data=EVIL, meta=True):
    """What someone who can write to the bucket does: new bytes, and (meta) metadata to match."""
    BUCKET[key] = data
    if meta:
        META[key] = {**META.get(key, {"cache-control": pd.IMMUTABLE}), "sha256": hashlib.sha256(data).hexdigest(),
                     "sha1": hashlib.sha1(data).hexdigest()}


# --- cross-language vector -----------------------------------------------------------------------------------------

VECTOR_SEED = hashlib.sha256(b"tetatet-feed test vector; throwaway, never used for a real feed").digest()
VECTOR_TS = 1762344000


def build_vector() -> dict:
    """Deterministic (Ed25519 signatures are), so the self-test can check the committed file is current."""
    key = Ed25519PrivateKey.from_private_bytes(VECTOR_SEED)
    kid, keys = "tv1", {"tv1": raw_public(key)}
    host = f"https://{pd.HOST}/desktop/test/win32/x64"

    def latest_doc(url=f"{host}/v1.2.0-test.1/tetatet-1.2.0-test.1-win-x64-setup.exe", version="2026.1105.120000"):
        return pd.selector_bytes({"version": version, "release": "v1.2.0-test.1", "pub_date": "2026-11-05T12:00:00Z",
                                  "files": {"setup": {"name": url.rsplit("/", 1)[1], "url": url, "sha256": "ab" * 32,
                                                      "size": 352000000}},
                                  "source": {"url": "https://tetatet.app.br/about#codigo-fonte", "sha": "0" * 40,
                                             "archive": None}})

    def releases(name="tetatet_desktop-2026.1105.120000-full.nupkg"):
        return pd.releases_json([{"name": name, "version": "2026.1105.120000", "type": "full",
                                  "size": 351000000, "sha1": "cd" * 20, "sha256": "ef" * 32,
                                  "content_sha256": "12" * 32}])

    def sign(body, ch="test", target="win32/x64", name="latest", build="2026.1105.120000", key_id=kid):
        return pd.sign_feed(key, key_id, ch, target, name, body, build, VECTOR_TS)

    def case(desc, expect, body, sig, name="latest", ch="test", target="win32/x64"):
        return {"desc": desc, "expect": expect, "ch": ch, "target": target, "name": name,
                "feed_b64": base64.b64encode(body).decode(), "sig_file": sig.decode()}

    good = latest_doc()
    good_sig = sign(good)
    flipped = json.loads(good_sig)
    raw = bytearray(base64.b64decode(flipped["sig"]))
    raw[0] ^= 1
    flipped["sig"] = base64.b64encode(bytes(raw)).decode()
    tampered = good.replace(b"352000000", b"352000001")
    rel = releases()
    off_host = latest_doc(url="https://evil.example/tetatet-setup.exe")
    slash = releases("v1.2.0/tetatet_desktop-2026.1105.120000-full.nupkg")
    unknown = json.loads(good_sig)
    unknown["key_id"] = "tk9"
    payload = json.loads(good_sig)["payload"]
    return {
        "comment": "Throwaway Ed25519 key, made from a fixed seed; it signs nothing real. Checks per tet-a-tet "
                   "tetatet/docs/updater.md 4.2. Each case: verify sig_file over feed bytes, expecting the channel, "
                   "target and name given; expect is ok or the first check that fails (signature, sha256, channel, "
                   "target, name, build, url, filename, key_id). Generated by scripts/publish-desktop-selftest.py "
                   "--write-vector in tetatet-deploy.",
        "key_id": kid,
        "public_key_b64": keys[kid],
        "seed_b64": base64.b64encode(VECTOR_SEED).decode(),
        "payload": payload,
        "payload_sha256_of_feed": hashlib.sha256(good).hexdigest(),
        "sig_b64": json.loads(good_sig)["sig"],
        "cases": [
            case("valid latest", "ok", good, good_sig),
            case("valid releases.win.json", "ok", rel, sign(rel, name="releases.win.json"), name="releases.win.json"),
            case("one bit of the signature flipped", "signature", good, (json.dumps(flipped, indent=2) + "\n").encode()),
            case("feed changed after signing", "sha256", tampered, good_sig),
            case("signed for test, client is stable", "channel", good, good_sig, ch="stable"),
            case("signed for win32/x64, client is linux/x64", "target", good, good_sig, target="linux/x64"),
            case("latest.sig served for releases.win.json", "name", good, good_sig, name="releases.win.json"),
            case("payload build differs from version", "build", good, sign(good, build="2026.1105.120001")),
            case("validly signed, setup URL off host", "url", off_host, sign(off_host)),
            case("validly signed, FileName with a slash", "filename", slash, sign(slash, name="releases.win.json"),
                 name="releases.win.json"),
            case("key_id not baked", "key_id", good, (json.dumps(unknown, indent=2) + "\n").encode()),
        ],
    }


def reference_lines(data: bytes) -> str:
    """The digest input written out plainly, as a check on pd.content_digest (which streams and refuses)."""
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        entries = {i.filename: hashlib.sha256(z.read(i)).hexdigest() for i in z.infolist() if not i.is_dir()}
    return "".join(f"{n}\t{entries[n]}\n" for n in sorted(entries, key=lambda n: n.encode("utf-8")))


def build_digest_vector() -> dict:
    """Stored (uncompressed) zips except one, so the bytes do not depend on the zlib version that made them."""
    files = [("lib/app/tetatet.exe", b"MZ fake exe\n"), ("[Content_Types].xml", b"<Types/>"),
             ("Beta.txt", b"upper case sorts before lower case"), ("alpha.txt", b""),
             ("lib/app/ａ.txt", b"U+FF41, three UTF-8 bytes"), ("lib/app/\U0001f600.txt", b"U+1F600, four bytes"),
             ("tetatet_desktop.nuspec", b"<package/>")]
    stored = make_zip([("lib/", b""), ("lib/app/", b"")] + files, zipfile.ZIP_STORED)
    deflated = make_zip(list(reversed(files)), zipfile.ZIP_DEFLATED)

    def ok(desc, data):
        return {"desc": desc, "expect": "ok", "zip_b64": base64.b64encode(data).decode(),
                "lines": reference_lines(data), "content_sha256": hashlib.sha256(reference_lines(data).encode()).hexdigest()}

    def refuse(desc, entries, compression=zipfile.ZIP_STORED, **kw):
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")  # zipfile warns about the duplicate name
            data = make_zip(entries, compression, **kw)
        return {"desc": desc, "expect": "refuse", "zip_b64": base64.b64encode(data).decode()}

    return {
        "comment": "Content digest of a nupkg (tetatet-deploy decisions.md D31). For every entry whose name does not end "
                   "in /, a line <name> TAB <lower-case hex sha256 of the uncompressed content> LF; lines sorted by "
                   "the UTF-8 bytes of the name (ordinal, not UTF-16 and not case-insensitive); the digest is the "
                   "lower-case hex sha256 of the UTF-8 bytes of all lines joined. Names are the raw bytes: UTF-8 "
                   "when flag bit 11 is set, otherwise ASCII only. Refuse a duplicate name (directories too), an "
                   "empty name, a name starting with / or a drive letter, a backslash, a .. segment, a control "
                   "character (below 0x20, or 0x7f), a non-ASCII name without the UTF-8 flag, invalid UTF-8, an "
                   "encrypted entry (flag bit 0 or 6, or method 99) and a file entry compressed with anything but "
                   "stored or deflate. "
                   "The two ok cases hold the same files, in another order and compression, and so have one digest. "
                   "lines is the digest input, for debugging. Generated by scripts/publish-desktop-selftest.py "
                   "--write-vector in tetatet-deploy.",
        "cases": [
            ok("stored, with directory entries", stored),
            ok("same files deflated, reverse order, no directory entries", deflated),
            refuse("duplicate entry name", [("a.txt", b"1"), ("a.txt", b"2")]),
            refuse("duplicate directory name", [("lib/", b""), ("lib/", b"")]),
            refuse("absolute name", [("/etc/a.txt", b"1")]),
            refuse("drive letter", [("C:/a.txt", b"1")]),
            refuse("dot-dot segment", [("lib/../a.txt", b"1")]),
            refuse("backslash in name", [("lib\\a.txt", b"1")]),
            refuse("encrypted entry", [("a.txt", b"1")], flags=0x1),
            refuse("strong encryption flag", [("a.txt", b"1")], flags=0x40),
            refuse("control character in name", [("a\x01.txt", b"1")]),
            refuse("NUL in name", [("a\x01.txt", b"1")], replace=[(b"a\x01.txt", b"a\x00.txt")]),
            refuse("DEL in name", [("a\x7f.txt", b"1")]),
            refuse("non-ASCII name without the UTF-8 flag", [("\u00e9.txt", b"1")], clear=0x800),
            refuse("invalid UTF-8 with the UTF-8 flag", [("\u00e9.txt", b"1")],
                   replace=[(b"\xc3\xa9.txt", b"\xc3\x28.txt")]),
            refuse("empty name", [("", b"1")]),
            refuse("compression method other than stored or deflate", [("a.txt", b"1")], zipfile.ZIP_BZIP2),
        ],
    }


def run_digest_case(c: dict) -> str:
    try:
        return pd.content_digest(io.BytesIO(base64.b64decode(c["zip_b64"])))
    except Died:
        return "refuse"


def run_vector_case(vector: dict, c: dict) -> str:
    try:
        pd.verify_feed(c["ch"], c["target"], c["name"], base64.b64decode(c["feed_b64"]), c["sig_file"].encode(),
                       keys={vector["key_id"]: vector["public_key_b64"]})
    except pd.FeedError as e:
        return e.code
    return "ok"


class Base(unittest.TestCase):
    def setUp(self):
        BUCKET.clear()
        META.clear()
        ORDER.clear()
        FAIL_SELECTOR["target"] = None
        if pd.INVENTORY.exists():
            pd.INVENTORY.unlink()
        pd.BUCKET_LIMIT = 4_000_000_000
        pd.set_channel("stable")
        use_key()

    def pub(self, version, build, force=False, size=1000, source=True, **kw):
        if source and pd.CHANNEL == "stable":
            pd.publish_source(version)
        pd.download = make_download(build, size, channel=pd.CHANNEL, **kw)
        pd.publish(version, force=force)

    def verified(self, target, name):
        body, sig = feed(target, name)
        self.assertIsNotNone(body, f"{target}/{name} missing")
        self.assertIsNotNone(sig, f"{target}/{name}.sig missing")
        return pd.verify_feed(pd.CHANNEL, target, name, body, sig), json.loads(body)


class PublishTests(Base):
    def test_refuses_without_source_offer(self):
        pd.SOURCE_OFFER = None
        try:
            with self.assertRaisesRegex(Died, "source offer"):
                self.pub("v1.0.0", "2026.1101.1", source=False)
        finally:
            pd.SOURCE_OFFER = "https://example.invalid/source"
        self.assertEqual(BUCKET, {})

    def test_publish_then_rerun(self):
        self.pub("v1.0.0", "2026.1101.1")
        self.assertEqual(latest(), "v1.0.0")
        self.assertEqual(latest("win32/x64"), "v1.0.0")
        self.assertIn("v1.0.0", inventory())
        self.pub("v1.0.0", "2026.1101.1")
        self.assertEqual(latest(), "v1.0.0")

    def test_size_limit(self):
        self.pub("v1.0.0", "2026.1101.1")
        pd.BUCKET_LIMIT = sum(len(v) for v in BUCKET.values()) + 1500
        with self.assertRaisesRegex(Died, f"over {pd.BUCKET_LIMIT}"):
            self.pub("v1.1.0", "2026.1102.1")
        self.assertEqual(latest(), "v1.0.0")
        self.assertNotIn("v1.1.0", inventory())

    def test_refuses_older_release_unless_forced(self):
        self.pub("v1.1.0", "2026.1102.1")
        with self.assertRaisesRegex(Died, "newer than v1.0.0"):
            self.pub("v1.0.0", "2026.1101.1")
        self.assertEqual(latest(), "v1.1.0")
        self.pub("v1.0.0", "2026.1101.1", force=True)
        self.assertEqual(latest(), "v1.0.0")
        # releases.win.json follows latest back: its Full is the forced build, not the newer one in the bucket
        fields, doc = self.verified("win32/x64", "releases.win.json")
        self.assertEqual(fields["build"], "2026.1101.1")
        self.assertEqual([a["Version"] for a in doc["Assets"] if a["Type"] == "Full"], ["2026.1101.1"])

    def test_build_versions_compare_as_numbers(self):
        self.pub("v1.0.0", "2026.929.5")
        self.pub("v1.1.0", "2026.1001.1")
        self.assertEqual(latest(), "v1.1.0")

    def test_inventory_saved_only_after_selectors(self):
        FAIL_SELECTOR["target"] = "win32"
        with self.assertRaisesRegex(Died, "simulated"):
            self.pub("v1.0.0", "2026.1101.1")
        self.assertNotIn("v1.0.0", inventory())
        FAIL_SELECTOR["target"] = None
        self.pub("v1.0.0", "2026.1101.1")
        self.assertEqual(latest("win32/x64"), "v1.0.0")
        self.assertIn("v1.0.0", inventory())

    def test_withdraw_skips_release_whose_files_are_gone(self):
        self.pub("v1.0.0", "2026.1101.1")
        self.pub("v1.1.0", "2026.1102.1")
        self.pub("v1.2.0", "2026.1103.1")
        for k in [k for k in BUCKET if "/v1.1.0/" in k]:
            del BUCKET[k]
        pd.withdraw("v1.2.0")
        self.assertEqual(latest(), "v1.0.0")
        self.assertEqual(latest("win32/x64"), "v1.0.0")
        inv = inventory()
        self.assertTrue(inv["v1.2.0"]["withdrawn"])
        self.assertIsNone(inv["v1.0.0"]["unreferenced"])
        fields, _ = self.verified("win32/x64", "releases.win.json")
        self.assertEqual(fields["build"], "2026.1101.1")
        self.verified("win32/x64", "latest")

    def test_withdraw_removes_releases_feed_without_full_nupkg(self):
        self.pub("v1.0.0", "2026.1101.1")
        self.pub("v1.1.0", "2026.1102.1")
        del BUCKET[f"{pd.PREFIX}/win32/x64/tetatet_desktop-2026.1101.1-full.nupkg"]
        pd.withdraw("v1.1.0")
        self.assertEqual(latest("win32/x64"), "v1.0.0")
        self.assertEqual(feed("win32/x64", "releases.win.json"), (None, None))
        self.verified("win32/x64", "latest")

    def test_withdraw_last_release_deletes_selector(self):
        self.pub("v1.0.0", "2026.1101.1")
        pd.withdraw("v1.0.0")
        self.assertIsNone(latest())
        self.assertEqual(feed("linux/x64", "latest"), (None, None))
        self.assertEqual(feed("win32/x64", "releases.win.json"), (None, None))

    def test_publish_marks_replaced_release(self):
        self.pub("v1.0.0", "2026.1101.1")
        self.pub("v1.1.0", "2026.1102.1")
        inv = inventory()
        self.assertTrue(inv["v1.0.0"]["unreferenced"])
        self.assertIsNone(inv["v1.1.0"]["unreferenced"])

    def test_refuses_without_source_archive(self):
        with self.assertRaisesRegex(Died, "no source archive"):
            self.pub("v1.0.0", "2026.1101.1", source=False)
        self.assertEqual(BUCKET, {})

    def test_refuses_when_source_archive_not_served(self):
        pd.publish_source("v1.0.0")
        del BUCKET[f"{pd.SOURCE_PREFIX}/v1.0.0/tetatet-source-v1.0.0.tar.gz"]
        with self.assertRaisesRegex(Died, "must be served"):
            self.pub("v1.0.0", "2026.1101.1", source=False)
        self.assertIsNone(latest())

    def test_selector_names_source_archive(self):
        self.pub("v1.0.0", "2026.1101.1")
        sel = json.loads(BUCKET[f"{pd.PREFIX}/linux/x64/latest"])
        self.assertEqual(sel["source"]["url"], pd.SOURCE_OFFER)
        self.assertEqual(sel["source"]["archive"], f"{pd.BASE}/{pd.SOURCE_PREFIX}/v1.0.0/tetatet-source-v1.0.0.tar.gz")


class SourceTests(Base):
    def test_source_publish_then_rerun(self):
        pd.publish_source("v1.0.0")
        key = f"{pd.SOURCE_PREFIX}/v1.0.0/tetatet-source-v1.0.0.tar.gz"
        self.assertIn(key, BUCKET)
        self.assertTrue(BUCKET[key + ".sha256"].decode().startswith(hashlib.sha256(BUCKET[key]).hexdigest() + "  "))
        doc = json.loads(BUCKET[pd.SOURCE_INDEX])
        self.assertEqual(doc["offer"], pd.SOURCE_OFFER)
        self.assertEqual(doc["releases"][0]["url"], f"{pd.BASE}/{key}")
        first = doc["releases"][0]["pub_date"]
        pd.publish_source("v1.0.0")
        doc = json.loads(BUCKET[pd.SOURCE_INDEX])
        self.assertEqual(len(doc["releases"]), 1)
        self.assertEqual(doc["releases"][0]["pub_date"], first)
        self.assertIn("v1.0.0", json.loads(pd.INVENTORY.read_text())["sources"])

    def test_source_list_newest_first(self):
        for v in ("v1.2.0", "v1.10.0", "v1.9.1", "v1.10.0-rc.1"):
            pd.publish_source(v)
        self.assertEqual(source_list(), ["v1.10.0", "v1.10.0-rc.1", "v1.9.1", "v1.2.0"])

    def test_source_refuses_different_archive(self):
        pd.publish_source("v1.0.0")
        pd.download_source = make_download_source(b"another build")
        try:
            with self.assertRaisesRegex(Died, "refusing to overwrite"):
                pd.publish_source("v1.0.0")
        finally:
            pd.download_source = make_download_source()

    def test_source_size_limit(self):
        pd.BUCKET_LIMIT = 400
        with self.assertRaisesRegex(Died, "over 400"):
            pd.publish_source("v1.0.0")
        self.assertEqual(BUCKET, {})

    def test_source_refused_on_test_channel(self):
        with self.assertRaisesRegex(Died, "stable releases only"):
            pd.main(["--channel", "test", "--source", "v1.2.0-test.1"])


class FeedTests(Base):
    def test_payload_format_is_exact(self):
        self.assertEqual(pd.feed_payload("stable", "win32/x64", "releases.win.json", "2026.1105.120000", 1762344000,
                                         "ab" * 32),
                         "tetatet-feed v1\nch=stable\ntarget=win32/x64\nname=releases.win.json\n"
                         "build=2026.1105.120000\nts=1762344000\nsha256=" + "ab" * 32)

    def test_sign_verify_round_trip(self):
        body = pd.selector_bytes({"version": "2026.1101.1", "files": {}})
        sig = pd.sign_feed(KEYS["tk1"], "tk1", "stable", "linux/x64", "latest", body, "2026.1101.1", 1762344000)
        doc = json.loads(sig)
        self.assertEqual(sorted(doc), ["key_id", "payload", "sig", "v"])
        self.assertEqual(doc["v"], 1)
        self.assertEqual(doc["payload"], pd.feed_payload("stable", "linux/x64", "latest", "2026.1101.1", 1762344000,
                                                         hashlib.sha256(body).hexdigest()))
        fields = pd.verify_feed("stable", "linux/x64", "latest", body, sig)
        self.assertEqual(fields["ts"], "1762344000")
        # tk2 is baked, so a feed it signs verifies too (rotation)
        sig2 = pd.sign_feed(KEYS["tk2"], "tk2", "stable", "linux/x64", "latest", body, "2026.1101.1", 1762344000)
        pd.verify_feed("stable", "linux/x64", "latest", body, sig2)
        # a key not baked under that id fails the signature
        other = Ed25519PrivateKey.generate()
        bad = pd.sign_feed(other, "tk1", "stable", "linux/x64", "latest", body, "2026.1101.1", 1762344000)
        with self.assertRaises(pd.FeedError) as e:
            pd.verify_feed("stable", "linux/x64", "latest", body, bad)
        self.assertEqual(e.exception.code, "signature")
        for kw, code in ((dict(ch="test"), "channel"), (dict(target="win32/x64"), "target"),
                         (dict(name="releases.win.json"), "name")):
            args = dict(ch="stable", target="linux/x64", name="latest") | kw
            with self.assertRaises(pd.FeedError) as e:
                pd.verify_feed(args["ch"], args["target"], args["name"], body, sig)
            self.assertEqual(e.exception.code, code)
        with self.assertRaises(pd.FeedError) as e:
            pd.verify_feed("stable", "linux/x64", "latest", body + b" ", sig)
        self.assertEqual(e.exception.code, "sha256")

    def test_publish_writes_signed_feeds(self):
        self.pub("v1.1.0", "2026.1101.1", delta=False)
        self.pub("v1.2.0", "2026.1105.120000")
        win_fields, win = self.verified("win32/x64", "latest")
        self.assertEqual(win_fields, {"ch": "stable", "target": "win32/x64", "name": "latest",
                                      "build": "2026.1105.120000", "ts": win_fields["ts"],
                                      "sha256": hashlib.sha256(feed("win32/x64", "latest")[0]).hexdigest()})
        self.assertEqual(json.loads(feed("win32/x64", "latest")[1])["key_id"], "tk1")
        self.assertEqual(sorted(win["files"]), ["setup", "stub", "zip"])
        self.assertEqual(win["files"]["stub"]["url"], f"{pd.BASE}/desktop/stable/win32/x64/v1.2.0/tetatet-setup.exe")
        linux_fields, linux = self.verified("linux/x64", "latest")
        self.assertEqual(sorted(linux["files"]), ["appimage", "deb"])
        rel_fields, rel = self.verified("win32/x64", "releases.win.json")
        self.assertEqual(rel_fields["build"], "2026.1105.120000")
        assets = {a["FileName"]: a for a in rel["Assets"]}
        self.assertEqual(sorted(assets), ["tetatet_desktop-2026.1105.120000-delta.nupkg",
                                          "tetatet_desktop-2026.1105.120000-full.nupkg"])
        for name, a in assets.items():
            data = BUCKET[f"desktop/stable/win32/x64/{name}"]
            self.assertEqual(a["SHA256"], hashlib.sha256(data).hexdigest().upper())
            self.assertEqual(a["SHA1"], hashlib.sha1(data).hexdigest().upper())
            self.assertEqual(a["Size"], len(data))
            self.assertEqual(a["PackageId"], "tetatet_desktop")
            self.assertEqual(a["Version"], "2026.1105.120000")
            self.assertEqual(META[f"desktop/stable/win32/x64/{name}"]["cache-control"], pd.IMMUTABLE)
        self.assertEqual({a["Type"] for a in rel["Assets"]}, {"Full", "Delta"})
        self.assertEqual(inventory_nupkgs()["2026.1105.120000"]["delta"]["base"], "2026.1101.1")
        # the stable portable zip sits next to Setup.exe; cache classes as in updater.md 4.1
        self.assertIn("desktop/stable/win32/x64/v1.2.0/tetatet-1.2.0-win-x64-portable.zip", BUCKET)
        self.assertEqual(META["desktop/stable/win32/x64/v1.2.0/tetatet-1.2.0-win-x64-portable.zip"]["cache-control"], pd.IMMUTABLE)
        self.assertEqual(META["desktop/stable/win32/x64/tetatet-setup.exe"]["cache-control"], pd.STUB_CACHE)
        self.assertEqual(META["desktop/stable/win32/x64/v1.2.0/tetatet-setup.exe"]["cache-control"], pd.IMMUTABLE)
        for k in [k for k in BUCKET if k.endswith(("/latest", ".json", ".sig")) and k.startswith("desktop/")]:
            self.assertEqual(META[k]["cache-control"], "no-store", k)

    def test_delta_without_known_base_is_not_listed(self):
        self.pub("v1.0.0", "2026.1101.1")
        _, rel = self.verified("win32/x64", "releases.win.json")
        self.assertEqual([a["Type"] for a in rel["Assets"]], ["Full"])
        self.assertIsNone(inventory_nupkgs()["2026.1101.1"]["delta"]["base"])
        # a rerun keeps the recorded base, though the live feed now names this build
        self.pub("v1.0.0", "2026.1101.1")
        self.assertIsNone(inventory_nupkgs()["2026.1101.1"]["delta"]["base"])

    def test_feed_comes_from_inventory_not_bucket(self):
        self.pub("v1.0.0", "2026.1101.1", delta=False)
        # a delta planted in the bucket with good-looking metadata is never listed
        name = "tetatet_desktop-2026.1101.5-delta.nupkg"
        plant(f"{pd.PREFIX}/win32/x64/{name}")
        self.pub("v1.1.0", "2026.1102.1")
        _, rel = self.verified("win32/x64", "releases.win.json")
        self.assertEqual(sorted(a["FileName"] for a in rel["Assets"]),
                         ["tetatet_desktop-2026.1102.1-delta.nupkg", "tetatet_desktop-2026.1102.1-full.nupkg"])

    def test_upload_order(self):
        self.pub("v1.2.0", "2026.1105.120000")
        puts = [k for op, k in ORDER if op == "put" and k.startswith("desktop/")]
        feeds = [k for k in puts if k.endswith(("/latest", "/releases.win.json"))]
        sigs = [k for k in puts if k.endswith(".sig")]
        files = [k for k in puts if k not in feeds and k not in sigs]
        self.assertTrue(max(puts.index(k) for k in files) < min(puts.index(k) for k in sigs + feeds))
        for f in feeds:
            self.assertEqual(puts.index(f + ".sig") + 1, puts.index(f), f)
        self.assertLess(puts.index("desktop/stable/win32/x64/releases.win.json"),
                        puts.index("desktop/stable/win32/x64/latest"))

    def test_rejects_non_bare_filenames(self):
        a = {"name": "tetatet_desktop-2026.1101.1-full.nupkg", "version": "2026.1101.1", "type": "full", "size": 1,
             "sha1": "a" * 40, "sha256": "b" * 64}
        pd.releases_doc([a])
        for bad in ("v1.0.0/x.nupkg", "https://evil.example/x.nupkg", "..\\x.nupkg", "c:x.nupkg", ""):
            with self.assertRaisesRegex(Died, "refusing FileName"):
                pd.releases_doc([a | {"name": bad}])
        # and a signed feed naming one fails verification
        body = pd.releases_json([a | {"name": "https://evil.example/x.nupkg"}])
        sig = pd.sign_feed(KEYS["tk1"], "tk1", "stable", "win32/x64", "releases.win.json", body, "2026.1101.1", 1)
        with self.assertRaises(pd.FeedError) as e:
            pd.verify_feed("stable", "win32/x64", "releases.win.json", body, sig)
        self.assertEqual(e.exception.code, "filename")
        # and desktop.json may not name a path
        with self.assertRaisesRegex(Died, "not a bare file name"):
            self.pub("v1.0.0", "2026.1101.1", extra=[("win32", "../tetatet-1.0.0-win-x64-setup.exe")])

    def test_refuses_win32_without_full_nupkg(self):
        pd.publish_source("v1.0.0")
        dl = make_download("2026.1101.1")

        def no_full(version):
            d, m = dl(version)
            m["files"] = [f for f in m["files"] if not f["name"].endswith("-full.nupkg")]
            return d, m
        pd.download = no_full
        with self.assertRaisesRegex(Died, "no nupkg-full"):
            pd.publish("v1.0.0")
        self.assertIsNone(latest("win32/x64"))

    def test_refuses_nupkg_of_another_build(self):
        with self.assertRaisesRegex(Died, "not for build"):
            self.pub("v1.0.0", "2026.1101.1", extra=[("win32", "tetatet_desktop-2026.1031.1-delta.nupkg")])

    def test_stub_is_optional(self):
        self.pub("v1.0.0", "2026.1101.1", stub=False)
        _, win = self.verified("win32/x64", "latest")
        self.assertEqual(sorted(win["files"]), ["setup", "zip"])

    def test_signing_key_checks(self):
        use_key(seed=raw_seed(Ed25519PrivateKey.generate()))
        with self.assertRaisesRegex(Died, "does not match the baked public key tk1"):
            self.pub("v1.0.0", "2026.1101.1")
        self.assertEqual([k for k in BUCKET if k.startswith("desktop/")], [])
        use_key("tk7")
        with self.assertRaisesRegex(Died, "not one of the baked keys"):
            pd.check_key()
        use_key(seed="not base64!")
        with self.assertRaisesRegex(Died, "not a base64 32-byte"):
            pd.check_key()
        os.environ.pop("FEED_SIGNING_KEY_ID", None)
        os.environ.pop("FEED_SIGNING_KEY", None)
        pd.take_signing_key()
        with self.assertRaisesRegex(Died, "are not set"):
            pd.check_key()

    def test_key_leaves_environment_and_output(self):
        use_key()
        self.assertNotIn("FEED_SIGNING_KEY", os.environ)
        self.assertNotIn("FEED_SIGNING_KEY_ID", os.environ)
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            self.pub("v1.0.0", "2026.1101.1")
            pd.check_key()
            pd.status()
        text = out.getvalue() + err.getvalue() + pd.INVENTORY.read_text()
        self.assertIn("signing key tk1 matches", text)
        self.assertNotIn(SEED, text)
        self.assertFalse(any(SEED.encode() in v for v in BUCKET.values()))

    def test_status_reports_signatures(self):
        self.pub("v1.0.0", "2026.1101.1")
        BUCKET["desktop/stable/linux/x64/latest"] += b" "
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            pd.status()
        self.assertIn("signature FAILED (sha256)", out.getvalue())
        self.assertIn("releases.win.json: signed by tk1, build 2026.1101.1", out.getvalue())


class LineageTests(Base):
    """releases.win.json lists only recorded packages, along the lineage, matching the bucket (review of PR 238)."""
    WIN = "desktop/stable/win32/x64"

    def assets(self):
        _, rel = self.verified("win32/x64", "releases.win.json")
        return [(a["Type"], a["Version"]) for a in rel["Assets"]]

    def test_withdraw_refuses_swapped_full_nupkg(self):
        self.pub("v1.0.0", "2026.1101.1", delta=False)
        self.pub("v1.1.0", "2026.1102.1")
        signed = feed("win32/x64", "releases.win.json")
        plant(f"{self.WIN}/tetatet_desktop-2026.1101.1-full.nupkg")
        with self.assertRaisesRegex(Died, "does not match the size and hashes"):
            pd.withdraw("v1.1.0")
        self.assertEqual(feed("win32/x64", "releases.win.json"), signed)
        self.assertEqual(latest("win32/x64"), "v1.1.0")
        self.assertEqual(latest("linux/x64"), "v1.1.0")

    def test_withdraw_refuses_swapped_bytes_with_old_metadata(self):
        self.pub("v1.0.0", "2026.1101.1", delta=False)
        self.pub("v1.1.0", "2026.1102.1")
        key = f"{self.WIN}/tetatet_desktop-2026.1101.1-full.nupkg"
        plant(key, EVIL[:4].ljust(len(BUCKET[key]), b"!"), meta=False)
        with self.assertRaisesRegex(Died, "served bytes do not match"):
            pd.withdraw("v1.1.0")
        self.assertEqual(latest("win32/x64"), "v1.1.0")

    def test_publish_refuses_swapped_old_delta(self):
        self.pub("v1.0.0", "2026.1101.1", delta=False)
        self.pub("v1.1.0", "2026.1102.1")
        signed = feed("win32/x64", "releases.win.json")
        plant(f"{self.WIN}/tetatet_desktop-2026.1102.1-delta.nupkg")
        with self.assertRaisesRegex(Died, "does not match the size and hashes"):
            self.pub("v1.2.0", "2026.1103.1")
        self.assertEqual(feed("win32/x64", "releases.win.json"), signed)
        self.assertEqual(latest("win32/x64"), "v1.1.0")

    def test_publish_after_withdraw(self):
        self.pub("v1.0.0", "2026.1101.1", delta=False)
        self.pub("v1.1.0", "2026.1102.1")
        self.assertEqual(self.assets(), [("Delta", "2026.1102.1"), ("Full", "2026.1102.1")])
        pd.withdraw("v1.1.0")
        self.assertEqual(self.assets(), [("Full", "2026.1101.1")])
        # CI built v1.2.0's delta against the feed's Full, 1101.1
        self.pub("v1.2.0", "2026.1103.1")
        self.assertEqual(inventory_nupkgs()["2026.1103.1"]["delta"]["base"], "2026.1101.1")
        self.assertEqual(self.assets(), [("Delta", "2026.1103.1"), ("Full", "2026.1103.1")])
        self.assertTrue(inventory_nupkgs()["2026.1102.1"]["withdrawn"])

    def test_chain_follows_bases(self):
        for i, b in enumerate(["2026.1101.1", "2026.1102.1", "2026.1103.1"]):
            self.pub(f"v1.{i}.0", b, delta=i > 0)
        self.assertEqual(self.assets(), [("Delta", "2026.1102.1"), ("Delta", "2026.1103.1"), ("Full", "2026.1103.1")])
        # rolled back with --force, then a new build: its delta's base is the rolled-back-to build, so 1103's
        # delta (base 1102) is not in its chain
        self.pub("v1.1.0", "2026.1102.1", force=True)
        self.assertEqual(self.assets(), [("Delta", "2026.1102.1"), ("Full", "2026.1102.1")])
        self.pub("v1.3.0", "2026.1104.1")
        self.assertEqual(self.assets(), [("Delta", "2026.1102.1"), ("Delta", "2026.1104.1"), ("Full", "2026.1104.1")])

    def test_withdraw_of_older_release_rewrites_current_feed(self):
        for i, b in enumerate(["2026.1101.1", "2026.1102.1", "2026.1103.1"]):
            self.pub(f"v1.{i}.0", b, delta=i > 0)
        pd.withdraw("v1.1.0")
        self.assertEqual(latest("win32/x64"), "v1.2.0")
        # 1103's delta was built on 1102, which is withdrawn; the chain stops there
        self.assertEqual(self.assets(), [("Full", "2026.1103.1")])
        ORDER.clear()
        pd.withdraw("v1.1.0")
        self.assertEqual([k for op, k in ORDER if op == "put"], [])

    def test_prune_keeps_base_records(self):
        builds = [f"2026.110{i}.1" for i in range(1, 6)]
        for i, b in enumerate(builds):
            self.pub(f"v1.{i}.0", b, delta=i > 0)
        with contextlib.redirect_stdout(io.StringIO()):
            pd.prune(apply=True)
        recs = inventory_nupkgs()
        self.assertEqual(sorted(recs), builds)
        self.assertIsNone(recs[builds[0]]["full"])
        self.assertEqual(sorted(inventory()), ["v1.3.0", "v1.4.0"])
        # releases v1.1.0 and v1.2.0 are gone, their deltas stay in the chain
        self.pub("v1.5.0", "2026.1106.1")
        self.assertEqual([v for t, v in self.assets() if t == "Delta"], builds[1:] + ["2026.1106.1"])


class ChannelTests(Base):
    def test_release_label_must_match_channel(self):
        with self.assertRaisesRegex(Died, "is a test release label; this is --channel stable"):
            self.pub("v1.2.0-test.1", "2026.1105.1", source=False)
        pd.set_channel("test")
        with self.assertRaisesRegex(Died, "is not a test release label; this is --channel test"):
            self.pub("v1.2.0", "2026.1105.1")
        self.assertEqual([k for k in BUCKET if k.startswith("desktop/")], [])

    def test_channel_field_required_with_updater_files(self):
        pd.publish_source("v1.2.0")
        dl = make_download("2026.1105.1")

        def no_channel(version, keep=lambda f: True):
            d, m = dl(version)
            m.pop("channel")
            m["files"] = [f for f in m["files"] if keep(f)]
            return d, m
        pd.download = no_channel
        with self.assertRaisesRegex(Died, "no channel field"):
            pd.publish("v1.2.0")
        self.assertEqual([k for k in BUCKET if k.startswith("desktop/")], [])
        # a manifest with no nupkg and no stub (here linux only) is still read as stable
        pd.download = lambda v: no_channel(v, lambda f: f["platform"] == "linux")
        pd.publish("v1.2.0")
        self.assertEqual(latest("linux/x64"), "v1.2.0")
    def test_test_channel(self):
        self.pub("v1.1.0", "2026.1030.1")
        pd.set_channel("test")
        self.pub("v1.2.0-test.1", "2026.1105.1")
        self.assertEqual(keys_under("desktop/test/linux/x64/v1.2.0-test.1/"),
                         ["desktop/test/linux/x64/v1.2.0-test.1/tetatet-1.2.0-test.1-linux-x64.AppImage"])
        self.assertIn("desktop/test/win32/x64/tetatet-test-setup.exe", BUCKET)
        self.assertIn("desktop/test/win32/x64/v1.2.0-test.1/tetatet-test-setup.exe", BUCKET)
        self.assertNotIn("desktop/test/win32/x64/tetatet-setup.exe", BUCKET)
        fields, win = self.verified("win32/x64", "latest")
        self.assertEqual(fields["ch"], "test")
        self.assertIsNone(win["source"]["archive"])
        self.verified("win32/x64", "releases.win.json")
        # a stable client refuses the test feed
        body, sig = feed("win32/x64", "latest")
        with self.assertRaises(pd.FeedError) as e:
            pd.verify_feed("stable", "win32/x64", "latest", body, sig)
        self.assertEqual(e.exception.code, "channel")
        self.assertNotIn("v1.2.0-test.1", source_list())
        pd.set_channel("stable")
        self.assertEqual(latest("win32/x64"), "v1.1.0")
        self.assertEqual(sorted(inventory()), ["v1.1.0"])

    def test_channel_mismatch_refused(self):
        pd.set_channel("test")
        pd.download = make_download("2026.1105.1", channel="stable")
        with self.assertRaisesRegex(Died, "stable build; this is --channel test"):
            pd.publish("v1.2.0-test.1")
        dl = make_download("2026.1105.1", channel="stable")

        def stable_stub(version):
            d, m = dl(version)
            return d, m | {"channel": "test"}
        pd.download = stable_stub
        with self.assertRaisesRegex(Died, "another channel's stub"):
            pd.publish("v1.2.0-test.1")
        self.assertEqual([k for k in BUCKET if k.startswith("desktop/")], [])

    def test_main_parses_channel(self):
        with self.assertRaises(SystemExit):
            with contextlib.redirect_stderr(io.StringIO()):
                pd.main(["--channel"])
        with self.assertRaisesRegex(Died, "must be one of"):
            pd.main(["--channel", "beta", "--status"])
        pd.set_channel("stable")
        with self.assertRaisesRegex(Died, "only ever deletes desktop/test"):
            pd.main(["--channel", "stable", "--wipe-test"])

    def test_wipe_test(self):
        self.pub("v1.1.0", "2026.1030.1")
        pd.set_channel("test")
        self.pub("v1.2.0-test.1", "2026.1105.1")
        stable = {k: v for k, v in BUCKET.items() if not k.startswith("desktop/test/")}
        before = dict(BUCKET)
        with contextlib.redirect_stdout(io.StringIO()):
            pd.main(["--wipe-test"])
        self.assertEqual(BUCKET, before)
        ORDER.clear()
        with contextlib.redirect_stdout(io.StringIO()):
            pd.main(["--wipe-test", "--apply"])
        self.assertEqual(BUCKET, stable)
        deleted = [k for op, k in ORDER if op == "del"]
        self.assertTrue(deleted[0].endswith(("/latest", "/releases.win.json")))
        self.assertNotIn("channels", json.loads(pd.INVENTORY.read_text()))
        self.assertIn("desktop/test/win32/x64/tetatet-test-setup.exe",
                      (pd.CACHE / "purge-test-wipe.txt").read_text())
        pd.set_channel("stable")
        self.assertEqual(sorted(inventory()), ["v1.1.0"])


class RetentionTests(Base):
    def prune(self, apply):
        with contextlib.redirect_stdout(io.StringIO()):
            pd.prune(apply=apply)

    def nupkgs(self):
        return sorted(k.rsplit("/", 1)[1] for k in BUCKET if k.startswith(pd.PREFIX) and k.endswith(".nupkg"))

    def releases_in_bucket(self):
        return sorted({k.split("/")[4] for k in BUCKET if k.startswith(pd.PREFIX) and k.count("/") == 5})

    def test_stable_retention(self):
        builds = [f"2026.11{i:02d}.1" for i in range(1, 14)]
        for i, b in enumerate(builds):
            self.pub(f"v1.{i}.0", b)
        before = dict(BUCKET)
        self.prune(apply=False)
        self.assertEqual(BUCKET, before)
        _, rel = self.verified("win32/x64", "releases.win.json")
        self.assertEqual(sorted(a["Version"] for a in rel["Assets"] if a["Type"] == "Delta"), builds[-10:])
        self.prune(apply=True)
        self.assertEqual(self.releases_in_bucket(), ["v1.11.0", "v1.12.0"])
        self.assertEqual(self.nupkgs(), sorted([f"tetatet_desktop-{builds[-1]}-full.nupkg"]
                                               + [f"tetatet_desktop-{b}-delta.nupkg" for b in builds[-10:]]))
        self.assertEqual(sorted(inventory()), ["v1.11.0", "v1.12.0"])
        # every file a live feed names is still there
        for target in ("win32/x64", "linux/x64"):
            _, sel = self.verified(target, "latest")
            for f in sel["files"].values():
                self.assertIn(f["url"][len(pd.BASE) + 1:], BUCKET)
        for a in rel["Assets"]:
            self.assertIn(f"{pd.PREFIX}/win32/x64/{a['FileName']}", BUCKET)
        self.assertIn("desktop/stable/win32/x64/tetatet-setup.exe", BUCKET)
        self.assertIn(f"{pd.SOURCE_PREFIX}/v1.0.0/tetatet-source-v1.0.0.tar.gz", BUCKET)
        purge = (pd.CACHE / "purge-stable-prune.txt").read_text()
        self.assertIn(f"tetatet_desktop-{builds[0]}-full.nupkg", purge)
        self.assertTrue((pd.CACHE / "purge-stable-v1.0.0.txt").read_text().strip())
        self.prune(apply=True)
        self.assertEqual(self.releases_in_bucket(), ["v1.11.0", "v1.12.0"])

    def test_test_retention(self):
        pd.set_channel("test")
        builds = [f"2026.110{i}.1" for i in range(1, 5)]
        for i, b in enumerate(builds):
            self.pub(f"v1.2.0-test.{i + 1}", b)
        self.prune(apply=True)
        self.assertEqual(self.releases_in_bucket(), ["v1.2.0-test.3", "v1.2.0-test.4"])
        self.assertEqual(self.nupkgs(), sorted([f"tetatet_desktop-{builds[-1]}-full.nupkg"]
                                               + [f"tetatet_desktop-{b}-delta.nupkg" for b in builds[-2:]]))

    def test_prune_never_deletes_what_feeds_name(self):
        builds = [f"2026.110{i}.1" for i in range(1, 4)]
        for i, b in enumerate(builds):
            self.pub(f"v1.{i}.0", b)
        # retention now wants 1 delta, but the live releases.win.json still names 3
        pd.RETENTION["stable"]["deltas"] = 1
        try:
            self.prune(apply=True)
        finally:
            pd.RETENTION["stable"]["deltas"] = 10
        # the first build's delta has no known base, so no feed lists it and it goes
        self.assertEqual(self.nupkgs(), sorted([f"tetatet_desktop-{builds[-1]}-full.nupkg"]
                                               + [f"tetatet_desktop-{b}-delta.nupkg" for b in builds[1:]]))

    def test_prune_after_withdraw(self):
        builds = [f"2026.110{i}.1" for i in range(1, 4)]
        for i, b in enumerate(builds):
            self.pub(f"v1.{i}.0", b, delta=i > 0)
        pd.withdraw("v1.2.0")
        self.prune(apply=True)
        # current is v1.1.0 again, previous v1.0.0; the withdrawn build's nupkgs go
        self.assertEqual(self.releases_in_bucket(), ["v1.0.0", "v1.1.0"])
        self.assertEqual(self.nupkgs(), [f"tetatet_desktop-{builds[1]}-delta.nupkg",
                                         f"tetatet_desktop-{builds[1]}-full.nupkg"])
        self.verified("win32/x64", "releases.win.json")

    def test_portable_zip_of_previous_release_is_pruned(self):
        # v1.1.0 as published before the updater: its latest names a zip on R2
        self.pub("v1.1.0", "2026.1030.1")
        zip_key = "desktop/stable/win32/x64/v1.1.0/tetatet-1.1.0-win-x64-portable.zip"
        BUCKET[zip_key] = b"z" * 300
        META[zip_key] = {"sha256": hashlib.sha256(b"z" * 300).hexdigest(), "cache-control": pd.IMMUTABLE}
        inv = json.loads(pd.INVENTORY.read_text())
        sel = inv["versions"]["v1.1.0"]["selectors"]["win32/x64"]
        sel["files"]["zip"] = {"name": zip_key.rsplit("/", 1)[1], "url": f"{pd.BASE}/{zip_key}", "size": 300,
                               "sha256": META[zip_key]["sha256"]}
        pd.INVENTORY.write_text(json.dumps(inv))
        pd.write_selector("win32/x64", sel)
        self.prune(apply=True)
        self.assertIn(zip_key, BUCKET)  # latest still names it
        self.pub("v1.2.0", "2026.1105.1")
        self.prune(apply=True)
        self.assertNotIn(zip_key, BUCKET)
        self.assertIn("desktop/stable/win32/x64/v1.1.0/tetatet-1.1.0-win-x64-setup.exe", BUCKET)
        self.assertNotIn("zip", inventory()["v1.1.0"]["selectors"]["win32/x64"]["files"])
        pd.withdraw("v1.2.0")
        _, win = self.verified("win32/x64", "latest")
        self.assertEqual(win["release"], "v1.1.0")
        self.assertNotIn("zip", win["files"])


class DigestTests(Base):
    """The content digest of full nupkgs in releases.win.json (D31)."""
    WIN = "desktop/stable/win32/x64"
    FULL0 = "tetatet_desktop-2026.1101.1-full.nupkg"

    def digests(self):
        _, rel = self.verified("win32/x64", "releases.win.json")
        return rel["TetatetContentSha256"]

    def strip_digests(self):
        inv = json.loads(pd.INVENTORY.read_text())
        for rec in pd.nupkg_records(inv).values():
            (rec.get("full") or {}).pop("content_sha256", None)
        pd.INVENTORY.write_text(json.dumps(inv))

    def test_digest_ignores_order_compression_and_directories(self):
        files = nupkg_entries("x")
        one = make_zip(files, zipfile.ZIP_DEFLATED)
        two = make_zip([("lib/app/", b"")] + list(reversed(files)), zipfile.ZIP_STORED)
        self.assertNotEqual(one, two)
        self.assertEqual(pd.content_digest(io.BytesIO(one)), pd.content_digest(io.BytesIO(two)))
        self.assertEqual(pd.content_digest(io.BytesIO(one)), hashlib.sha256(reference_lines(one).encode()).hexdigest())
        changed = make_zip(nupkg_entries("y"))
        self.assertNotEqual(pd.content_digest(io.BytesIO(one)), pd.content_digest(io.BytesIO(changed)))
        renamed = make_zip([(n.replace("tetatet.exe", "tetatet2.exe"), d) for n, d in files])
        self.assertNotEqual(pd.content_digest(io.BytesIO(one)), pd.content_digest(io.BytesIO(renamed)))

    def test_digest_refusals(self):
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            cases = [("appears twice", make_zip([("a", b"1"), ("a", b"1")])),
                     ("appears twice", make_zip([("d/", b""), ("d/", b"")])),
                     ("is encrypted", make_zip([("a", b"1")], flags=0x1)),
                     ("is encrypted", make_zip([("a", b"1")], flags=0x40)),
                     ("not marked UTF-8", make_zip([("\u00e9", b"1")], clear=0x800)),
                     ("not a readable zip", make_zip([("\u00e9", b"1")], replace=[(b"\xc3\xa9", b"\xc3\x28")])),
                     ("control character", make_zip([("a\x01", b"1")], replace=[(b"a\x01", b"a\x00")])),
                     ("control character", make_zip([("lib/a\tb", b"1")])),
                     ("control character", make_zip([("a\x7f", b"1")])),
                     ("empty name", make_zip([("", b"1")])),
                     ("compression method 12", make_zip([("a", b"1")], zipfile.ZIP_BZIP2)),
                     ("not a readable zip", b"PK not a zip"),
                     ("not a readable zip", make_zip([("a.txt", b"x" * 4000)])[:-30])]
        for bad, msg in (("../a", "has a .. segment"), ("lib/../a", "has a .. segment"), ("lib/..", "has a .. segment"),
                         ("lib\\a", "has a backslash"), ("/a", "is absolute"), ("C:/a", "is absolute"),
                         ("c:a", "is absolute")):
            self.assertRaisesRegex(Died, msg, pd.content_digest, io.BytesIO(make_zip([(bad, b"1")])))
        for msg, data in cases:
            self.assertRaisesRegex(Died, msg, pd.content_digest, io.BytesIO(data))
        # a name that only contains dots is fine
        pd.content_digest(io.BytesIO(make_zip([("lib/..a/b..", b"1")])))
        # damaged deflate streams die with the same message, not a zlib.error traceback
        good = make_zip([("a.txt", b"hello " * 500)])
        data_at = good.find(b"a.txt") + len("a.txt")
        size = zipfile.ZipFile(io.BytesIO(good)).infolist()[0].compress_size
        early = zlib.compressobj(9, zlib.DEFLATED, -15)
        early = early.compress(b"hello") + early.flush(zlib.Z_SYNC_FLUSH)  # no final block
        for stream in (b"\xff" * size, early.ljust(size, b"\x00")[:size]):
            data = good[:data_at] + stream + good[data_at + size:]
            self.assertRaisesRegex(Died, "not a readable zip", pd.content_digest, io.BytesIO(data))

    def test_feed_carries_signed_digest(self):
        self.pub("v1.0.0", "2026.1101.1", delta=False)
        self.pub("v1.1.0", "2026.1102.1")
        full = "tetatet_desktop-2026.1102.1-full.nupkg"
        want = pd.content_digest(io.BytesIO(BUCKET[f"{self.WIN}/{full}"]))
        self.assertEqual(self.digests(), {full: want})
        _, rel = self.verified("win32/x64", "releases.win.json")
        self.assertEqual(sorted(a["FileName"] for a in rel["Assets"] if a["Type"] == "Full"), [full])
        self.assertEqual(sorted(rel), ["Assets", "TetatetContentSha256"])
        self.assertEqual(inventory_nupkgs()["2026.1102.1"]["full"]["content_sha256"], want)
        self.assertNotIn("content_sha256", inventory_nupkgs()["2026.1102.1"]["delta"])
        # the map is inside the signed bytes
        body, sig = feed("win32/x64", "releases.win.json")
        with self.assertRaises(pd.FeedError) as e:
            pd.verify_feed("stable", "win32/x64", "releases.win.json", body.replace(want.encode(), b"0" * 64), sig)
        self.assertEqual(e.exception.code, "sha256")

    def test_rewrite_after_withdraw_uses_inventory(self):
        self.pub("v1.0.0", "2026.1101.1", delta=False)
        want = inventory_nupkgs()["2026.1101.1"]["full"]["content_sha256"]
        self.pub("v1.1.0", "2026.1102.1")
        real = pd.content_digest
        pd.content_digest = lambda *a: self.fail("digest recomputed")
        try:
            pd.withdraw("v1.1.0")
        finally:
            pd.content_digest = real
        self.assertEqual(self.digests(), {self.FULL0: want})

    def test_old_record_from_cache(self):
        self.pub("v1.0.0", "2026.1101.1", delta=False)
        want = inventory_nupkgs()["2026.1101.1"]["full"]["content_sha256"]
        self.pub("v1.1.0", "2026.1102.1")
        self.strip_digests()
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            pd.withdraw("v1.1.0")
        self.assertIn(f"content digest of {self.FULL0} from {pd.CACHE / 'v1.0.0' / self.FULL0}", out.getvalue())
        self.assertEqual(self.digests(), {self.FULL0: want})
        self.assertEqual(inventory_nupkgs()["2026.1101.1"]["full"]["content_sha256"], want)

    def test_old_record_from_bucket(self):
        self.pub("v1.0.0", "2026.1101.1", delta=False)
        want = inventory_nupkgs()["2026.1101.1"]["full"]["content_sha256"]
        self.pub("v1.1.0", "2026.1102.1")
        self.strip_digests()
        # a cached copy that is not the recorded one is not used
        (pd.CACHE / "v1.0.0" / self.FULL0).write_bytes(make_zip(nupkg_entries("other")))
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            pd.withdraw("v1.1.0")
        self.assertIn(f"from {pd.BASE}/{self.WIN}/{self.FULL0}", out.getvalue())
        self.assertEqual(self.digests(), {self.FULL0: want})

    def test_old_record_unreadable_is_left_out(self):
        self.pub("v1.0.0", "2026.1101.1", delta=False)
        self.strip_digests()
        (pd.CACHE / "v1.0.0" / self.FULL0).unlink()
        real = pd.fetch

        def refused(url):
            raise urllib.error.URLError(ConnectionRefusedError(111, "refused"))
        for broken, why in ((lambda url: (503, {}, b""), "gives HTTP 503"), (refused, "failed (URLError)"),
                            (lambda url: (_ for _ in ()).throw(TimeoutError()), "failed (TimeoutError)")):
            pd.fetch = lambda url, broken=broken: broken(url) if url.endswith(self.FULL0) else real(url)
            err = io.StringIO()
            try:
                with contextlib.redirect_stderr(err):
                    body = pd.win_feed(json.loads(pd.INVENTORY.read_text()), "2026.1101.1")
            finally:
                pd.fetch = real
            self.assertEqual(json.loads(body)["TetatetContentSha256"], {})
            self.assertEqual([a["FileName"] for a in json.loads(body)["Assets"]], [self.FULL0])
            self.assertIn(f"warning {self.FULL0}: no content digest recorded", err.getvalue())
            self.assertIn(why, err.getvalue())
            self.assertNotIn("content_sha256", inventory_nupkgs()["2026.1101.1"]["full"])

    def test_withdraw_with_pkgs_unreachable_for_digest(self):
        self.pub("v1.0.0", "2026.1101.1", delta=False)
        self.pub("v1.1.0", "2026.1102.1")
        self.strip_digests()
        (pd.CACHE / "v1.0.0" / self.FULL0).unlink()
        real, calls = pd.fetch, {"n": 0}

        def flaky(url):
            # verify_served gets the file; the digest fetch after it times out
            if url.endswith(self.FULL0):
                calls["n"] += 1
                if calls["n"] > 1:
                    raise TimeoutError()
            return real(url)
        pd.fetch = flaky
        try:
            with contextlib.redirect_stderr(io.StringIO()):
                pd.withdraw("v1.1.0")
        finally:
            pd.fetch = real
        self.assertEqual(latest("win32/x64"), "v1.0.0")
        self.assertEqual(self.digests(), {})
        self.assertNotIn("content_sha256", inventory_nupkgs()["2026.1101.1"]["full"])
        self.assertTrue(inventory()["v1.1.0"]["withdrawn"])
        # the next feed write fills it in
        pd.withdraw("v1.1.0")
        self.assertEqual(self.digests(), {self.FULL0: pd.content_digest(io.BytesIO(BUCKET[f"{self.WIN}/{self.FULL0}"]))})

    def test_old_record_with_swapped_bucket_bytes_stops(self):
        self.pub("v1.0.0", "2026.1101.1", delta=False)
        self.strip_digests()
        (pd.CACHE / "v1.0.0" / self.FULL0).unlink()
        key = f"{self.WIN}/{self.FULL0}"
        plant(key, make_zip(nupkg_entries("evil")).ljust(len(BUCKET[key]), b"\0"), meta=False)
        with self.assertRaisesRegex(Died, "served bytes do not match"):
            pd.win_feed(json.loads(pd.INVENTORY.read_text()), "2026.1101.1")

    def test_rerun_adds_digest_to_old_record(self):
        self.pub("v1.0.0", "2026.1101.1", delta=False)
        want = inventory_nupkgs()["2026.1101.1"]["full"]["content_sha256"]
        self.strip_digests()
        self.pub("v1.0.0", "2026.1101.1", delta=False)
        self.assertEqual(inventory_nupkgs()["2026.1101.1"]["full"]["content_sha256"], want)
        self.assertEqual(self.digests(), {self.FULL0: want})

    def test_rerun_refuses_other_digest(self):
        self.pub("v1.0.0", "2026.1101.1", delta=False)
        inv = json.loads(pd.INVENTORY.read_text())
        pd.nupkg_records(inv)["2026.1101.1"]["full"]["content_sha256"] = "0" * 64
        pd.INVENTORY.write_text(json.dumps(inv))
        with self.assertRaisesRegex(Died, "with another size or hash"):
            self.pub("v1.0.0", "2026.1101.1", delta=False)
        # only content_sha256 may be missing from an old record
        for field in ("name", "size", "sha256", "sha1"):
            inv = json.loads(pd.INVENTORY.read_text())
            full = pd.nupkg_records(inv)["2026.1101.1"]["full"]
            full.pop("content_sha256", None)
            saved = full.pop(field)
            pd.INVENTORY.write_text(json.dumps(inv))
            with self.assertRaisesRegex(Died, "with another size or hash", msg=field):
                self.pub("v1.0.0", "2026.1101.1", delta=False)
            full[field] = saved
            pd.INVENTORY.write_text(json.dumps(inv))


class VectorTests(unittest.TestCase):
    def test_vector_file_is_current(self):
        self.assertEqual(json.loads(VECTOR.read_text()), build_vector(), f"rerun with --write-vector to update {VECTOR}")

    def test_digest_vector(self):
        vector = json.loads(DIGEST_VECTOR.read_text())
        self.assertEqual([c["expect"] for c in vector["cases"]], [c["expect"] for c in build_digest_vector()["cases"]])
        digests = set()
        for c in vector["cases"]:
            got = run_digest_case(c)
            if c["expect"] == "ok":
                self.assertEqual(got, c["content_sha256"], c["desc"])
                self.assertEqual(hashlib.sha256(c["lines"].encode()).hexdigest(), got, c["desc"])
                self.assertEqual(reference_lines(base64.b64decode(c["zip_b64"])), c["lines"], c["desc"])
                digests.add(got)
            else:
                self.assertEqual(got, "refuse", c["desc"])
        self.assertEqual(len(digests), 1)
        # names sort by UTF-8 bytes: U+FF41 before U+1F600, which UTF-16 order would swap; B before a
        names = [line.split("\t")[0] for line in vector["cases"][0]["lines"].splitlines()]
        self.assertLess(names.index("lib/app/\uff41.txt"), names.index("lib/app/\U0001f600.txt"))
        self.assertLess(names.index("Beta.txt"), names.index("alpha.txt"))

    def test_vector_cases(self):
        vector = json.loads(VECTOR.read_text())
        self.assertGreaterEqual(len(vector["cases"]), 10)
        for c in vector["cases"]:
            self.assertEqual(run_vector_case(vector, c), c["expect"], c["desc"])
        first = json.loads(vector["cases"][0]["sig_file"])
        self.assertEqual(first["payload"], vector["payload"])
        self.assertEqual(first["sig"], vector["sig_b64"])
        self.assertTrue(vector["payload"].endswith("sha256=" + vector["payload_sha256_of_feed"]))


if __name__ == "__main__":
    if ARGS == ["--write-vector"]:
        VECTOR.parent.mkdir(exist_ok=True)
        VECTOR.write_text(json.dumps(build_vector(), indent=2) + "\n")
        print(f"wrote {VECTOR}")
        DIGEST_VECTOR.write_text(json.dumps(build_digest_vector(), indent=2) + "\n")
        print(f"wrote {DIGEST_VECTOR}")
        sys.exit(0)
    unittest.main(argv=["test_publish"], verbosity=1, buffer=True)
