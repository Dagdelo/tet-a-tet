#!/usr/bin/env python3
"""Offline self-test of bin/publish-desktop.py: R2 (rclone), pkgs.tetatet.app.br and gh are replaced by an in-memory
bucket, so it needs no secrets or network. Covers the size limit, the source-offer and older-release refusals, the
inventory being saved only after the selectors, withdraw skipping a release whose files are gone, and --prune.
Usage: python3 -I scripts/publish-desktop-selftest.py"""
import datetime as dt
import hashlib
import importlib.util
import json
import pathlib
import sys
import tempfile
import unittest

SCRIPT = pathlib.Path(__file__).resolve().parent.parent / "bin" / "publish-desktop.py"
DEPLOY = pathlib.Path(tempfile.mkdtemp())
(DEPLOY / "release" / "x").mkdir(parents=True)
(DEPLOY / "release" / "x" / "images.lock").write_text("aux:rclone\trclone@sha256:test\n")
sys.argv = ["publish-desktop.py", str(DEPLOY)]
spec = importlib.util.spec_from_file_location("pd", SCRIPT)
pd = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pd)
pd.CACHE = DEPLOY / "cache"

BUCKET: dict[str, bytes] = {}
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
        return json.dumps([{"Name": k[len(prefix) + 1:], "Size": len(v), "Metadata": {"sha256": hashlib.sha256(v).hexdigest()}}
                           for k, v in BUCKET.items() if k.startswith(prefix + "/") and "/" not in k[len(prefix) + 1:]])
    if cmd == "copyto":
        key = args[2].split(":", 1)[1][len(pd.BUCKET) + 1:]
        if key.endswith("/latest") and FAIL_SELECTOR["target"] and FAIL_SELECTOR["target"] in key:
            die("simulated selector failure")
        BUCKET[key] = (mount / args[1][len("/data/"):]).read_bytes()
        return ""
    if cmd == "deletefile":
        BUCKET.pop(args[1].split(":", 1)[1][len(pd.BUCKET) + 1:], None)
        return ""
    raise AssertionError(args)


def key_of(url):
    return url[len(pd.BASE) + 1:]


def fetch(url):
    body = BUCKET.get(key_of(url))
    if body is None:
        return 404, {}, b""
    headers = {"cache-control": "no-store" if url.endswith("/latest") else pd.IMMUTABLE}
    return 200, headers, body


def head(url):
    body = BUCKET.get(key_of(url))
    return (200, len(body)) if body is not None else (404, None)


def make_download(build, size=1000):
    def download(version):
        d = pd.CACHE / version
        d.mkdir(parents=True, exist_ok=True)
        files = []
        for platform, fmt, name in (("linux", "appimage", "linux-x64.AppImage"), ("win32", "setup", "win-x64-setup.exe")):
            fname = f"tetatet-{version[1:]}-{name}"
            data = (version + fname).encode().ljust(size, b".")
            (d / fname).write_bytes(data)
            files.append({"name": fname, "platform": platform, "arch": "x64", "format": fmt, "size": size,
                          "sha256": hashlib.sha256(data).hexdigest()})
        return d, {"release": version, "build_version": build, "source_sha": "abc", "files": files}
    return download


pd.die, pd.rclone, pd.fetch, pd.head = die, rclone, fetch, head
pd.SOURCE_OFFER = "https://example.invalid/source"


def latest(target="linux/x64"):
    raw = BUCKET.get(f"{pd.PREFIX}/{target}/latest")
    return json.loads(raw)["release"] if raw else None


def inventory():
    return json.loads(pd.INVENTORY.read_text())["versions"] if pd.INVENTORY.exists() else {}


class PublishTests(unittest.TestCase):
    def setUp(self):
        BUCKET.clear()
        FAIL_SELECTOR["target"] = None
        if pd.INVENTORY.exists():
            pd.INVENTORY.unlink()
        pd.BUCKET_LIMIT = 4_000_000_000

    def pub(self, version, build, force=False, size=1000):
        pd.download = make_download(build, size)
        pd.publish(version, force=force)

    def test_refuses_without_source_offer(self):
        pd.SOURCE_OFFER = None
        try:
            with self.assertRaisesRegex(Died, "source offer"):
                self.pub("v1.0.0", "2026.1101.1")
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
        pd.BUCKET_LIMIT = 2500
        self.pub("v1.0.0", "2026.1101.1")  # 2000 bytes
        with self.assertRaisesRegex(Died, "over 2500"):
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

    def test_withdraw_last_release_deletes_selector(self):
        self.pub("v1.0.0", "2026.1101.1")
        pd.withdraw("v1.0.0")
        self.assertIsNone(latest())

    def test_prune(self):
        for i in range(4):
            self.pub(f"v1.{i}.0", f"2026.110{i + 1}.1")
        inv = json.loads(pd.INVENTORY.read_text())
        old = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=40)).strftime("%Y-%m-%dT%H:%M:%SZ")
        recent = (dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=3)).strftime("%Y-%m-%dT%H:%M:%SZ")
        inv["versions"]["v1.0.0"]["unreferenced"] = old
        inv["versions"]["v1.1.0"]["unreferenced"] = recent
        pd.INVENTORY.write_text(json.dumps(inv))
        pd.prune(apply=False)
        self.assertTrue(any("/v1.0.0/" in k for k in BUCKET))
        pd.prune(apply=True)
        self.assertFalse(any("/v1.0.0/" in k for k in BUCKET))
        self.assertTrue(any("/v1.1.0/" in k for k in BUCKET))
        self.assertEqual(sorted(inventory()), ["v1.1.0", "v1.2.0", "v1.3.0"])
        self.assertTrue((pd.CACHE / "purge-v1.0.0.txt").read_text().strip())

    def test_publish_marks_replaced_release(self):
        self.pub("v1.0.0", "2026.1101.1")
        self.pub("v1.1.0", "2026.1102.1")
        inv = inventory()
        self.assertTrue(inv["v1.0.0"]["unreferenced"])
        self.assertIsNone(inv["v1.1.0"]["unreferenced"])


if __name__ == "__main__":
    unittest.main(argv=["test_publish"], verbosity=1)
