# SPDX-License-Identifier: AGPL-3.0-or-later
"""Tests for desktop-manifest.py."""

import hashlib
import json
import pathlib
import subprocess
import sys
import tempfile
import unittest

SCRIPT = pathlib.Path(__file__).resolve().with_name("desktop-manifest.py")
BUILD = "2026.1031.2"
STABLE = [
    "tetatet-1.2.0-linux-x64.AppImage",
    "tetatet-1.2.0-linux-x64.deb",
    "tetatet-1.2.0-win-x64-setup.exe",
    "tetatet-1.2.0-win-x64-portable.zip",
    f"tetatet_desktop-{BUILD}-full.nupkg",
]


class DesktopManifestTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = pathlib.Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def run_manifest(self, names, channel="stable"):
        for name in names:
            (self.dir / name).write_bytes(name.encode())
        return subprocess.run([sys.executable, str(SCRIPT), str(self.dir), "v1.2.0", BUILD, "a" * 40, channel],
                              capture_output=True, text=True)

    def manifest(self):
        return json.loads((self.dir / "desktop.json").read_text())

    def test_stable_release_with_delta_and_stub(self):
        names = STABLE + [f"tetatet_desktop-{BUILD}-delta.nupkg", "tetatet-setup.exe"]
        result = self.run_manifest(names)
        self.assertEqual(result.returncode, 0, result.stderr)
        doc = self.manifest()
        self.assertEqual(doc["channel"], "stable")
        formats = {f["name"]: f["format"] for f in doc["files"]}
        self.assertEqual(formats[f"tetatet_desktop-{BUILD}-full.nupkg"], "full")
        self.assertEqual(formats[f"tetatet_desktop-{BUILD}-delta.nupkg"], "delta")
        self.assertEqual(formats["tetatet-setup.exe"], "stub")
        stub = next(f for f in doc["files"] if f["format"] == "stub")
        self.assertEqual((stub["platform"], stub["arch"]), ("win32", "x64"))
        self.assertEqual(stub["sha256"], hashlib.sha256(b"tetatet-setup.exe").hexdigest())
        sums = (self.dir / "SHA256SUMS").read_text().splitlines()
        self.assertEqual(sorted(line.split("  ")[1] for line in sums), sorted(names))

    def test_first_release_has_no_delta(self):
        result = self.run_manifest(STABLE)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn("delta", [f["format"] for f in self.manifest()["files"]])

    def test_test_channel_has_no_deb_and_its_own_stub(self):
        names = [n for n in STABLE if not n.endswith(".deb")] + ["tetatet-test-setup.exe"]
        result = self.run_manifest(names, "test")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.manifest()["channel"], "test")

    def test_test_channel_refuses_a_deb(self):
        result = self.run_manifest(STABLE, "test")
        self.assertEqual(result.returncode, 1)
        self.assertIn("no deb", result.stderr)

    def test_stable_needs_the_deb(self):
        result = self.run_manifest([n for n in STABLE if not n.endswith(".deb")])
        self.assertEqual(result.returncode, 1)

    def test_full_package_is_required(self):
        result = self.run_manifest([n for n in STABLE if not n.endswith(".nupkg")])
        self.assertEqual(result.returncode, 1)

    def test_stub_of_the_other_channel_is_refused(self):
        result = self.run_manifest(STABLE + ["tetatet-test-setup.exe"])
        self.assertEqual(result.returncode, 1)
        self.assertIn("another channel", result.stderr)

    def test_package_of_another_build_is_refused(self):
        result = self.run_manifest(STABLE + ["tetatet_desktop-2026.1031.1-full.nupkg"])
        self.assertEqual(result.returncode, 1)
        self.assertIn("is not build", result.stderr)

    def test_unknown_channel(self):
        self.assertEqual(self.run_manifest(STABLE, "canary").returncode, 2)


if __name__ == "__main__":
    unittest.main()
