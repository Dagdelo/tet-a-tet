# SPDX-License-Identifier: AGPL-3.0-or-later
"""Tests for release.py. Each test builds a throwaway git repo with a copy of the script."""

import json
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile
import unittest

SCRIPT = pathlib.Path(__file__).resolve().with_name("release.py")
GIT_ENV = {
    **os.environ,
    "GIT_CONFIG_GLOBAL": os.devnull,
    "GIT_CONFIG_NOSYSTEM": "1",
    "GIT_AUTHOR_NAME": "Test",
    "GIT_AUTHOR_EMAIL": "test@example.invalid",
    "GIT_COMMITTER_NAME": "Test",
    "GIT_COMMITTER_EMAIL": "test@example.invalid",
}


class ReleaseRepo:
    def __init__(self, path: pathlib.Path):
        self.path = path
        self.git("init", "-q", "-b", "main")
        (path / "tetatet/scripts").mkdir(parents=True)
        shutil.copy(SCRIPT, path / "tetatet/scripts/release.py")
        self.write("README", "upstream\n")
        self.commit("chore: upstream history before the fork")
        self.commit("feat: upstream feature before the fork")
        self.base = self.head()
        self.write("tetatet/UPSTREAM", f"fluxer-release@2026.1027.212650 {self.base}\n")
        self.write("tetatet/VERSION", "0.0.0\n")

    def git(self, *args: str) -> str:
        return subprocess.run(["git", *args], cwd=self.path, env=GIT_ENV, check=True, capture_output=True,
                              text=True).stdout

    def write(self, name: str, text: str) -> None:
        file = self.path / name
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text)

    def commit(self, message: str) -> str:
        self.git("add", "-A")
        self.git("commit", "-q", "--allow-empty", "-m", message)
        return self.head()

    def head(self) -> str:
        return self.git("rev-parse", "HEAD").strip()

    def release(self, version: str) -> None:
        self.write("tetatet/VERSION", version + "\n")
        self.commit(f"chore(release): v{version}")
        self.git("tag", f"v{version}")

    def run(self, *args: str) -> str:
        return subprocess.run([sys.executable, "tetatet/scripts/release.py", *args], cwd=self.path, env=GIT_ENV,
                              check=True, capture_output=True, text=True).stdout

    def plan(self) -> dict:
        return json.loads(self.run("plan"))


class ReleaseTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.repo = ReleaseRepo(pathlib.Path(tmp.name))

    def test_first_release_is_1_0_0_counting_from_upstream_base(self):
        self.repo.commit("fix(app): keep the theme after reload (#4)")
        result = self.repo.plan()
        self.assertTrue(result["release"])
        self.assertEqual(result["version"], "1.0.0")
        self.assertIn("keep the theme after reload", result["notes"])
        self.assertNotIn("upstream feature before the fork", result["notes"])

    def test_public_import_starts_after_the_untagged_release(self):
        self.repo.commit("feat: already shipped")
        self.repo.write("tetatet/VERSION", "1.4.3\n")
        self.repo.commit("chore(release): v1.4.3 (#327)")
        self.repo.commit("docs(readme): describe the app")
        self.assertEqual(self.repo.plan(), {"release": False, "current": "1.4.3"})
        self.repo.commit("fix: new correction")
        result = self.repo.plan()
        self.assertEqual(result["version"], "1.4.4")
        self.assertIn("new correction", result["notes"])
        self.assertNotIn("already shipped", result["notes"])

    def test_only_the_imported_release_can_stand_in_for_a_tag(self):
        self.repo.commit("feat: pending change")
        self.repo.write("tetatet/VERSION", "1.4.3\n")
        self.repo.commit("chore(release): v1.4.30 (#327)")
        self.assertIn("pending change", self.repo.plan()["notes"])
        self.repo.write("tetatet/VERSION", "1.5.0\n")
        self.repo.commit("chore(release): v1.5.0")
        self.assertIn("pending change", self.repo.plan()["notes"])

    def test_bumps(self):
        cases = [
            (["fix: a"], "1.2.4"),
            (["perf: a"], "1.2.4"),
            (["revert: a"], "1.2.4"),
            (["fix: a", "feat(app): b"], "1.3.0"),
            (["feat: a", "feat!: b"], "2.0.0"),
            (["refactor!: a"], "2.0.0"),
            (["fix: a\n\nBREAKING CHANGE: settings are reset"], "2.0.0"),
        ]
        self.repo.release("1.2.3")
        start = self.repo.head()
        for messages, expected in cases:
            with self.subTest(messages=messages):
                self.repo.git("reset", "-q", "--hard", start)
                for message in messages:
                    self.repo.commit(message)
                self.assertEqual(self.repo.plan()["version"], expected)

    def test_breaking_changes_get_their_own_section(self):
        self.repo.release("1.2.3")
        self.repo.commit("feat(api)!: drop the old login (#9)")
        notes = self.repo.plan()["notes"]
        self.assertIn("### Breaking changes\n\n- drop the old login", notes)
        self.assertNotIn("### Features", notes)

    def test_non_release_types_do_not_release(self):
        self.repo.release("1.2.3")
        for message in ["chore: a", "docs: b", "ci: c", "refactor: d", "test: e", "build: f",
                        "chore(release): v1.2.4", "not a conventional commit"]:
            self.repo.commit(message)
        self.assertEqual(self.repo.plan(), {"release": False, "current": "1.2.3"})

    def test_upstream_merge_counts_but_second_parent_commits_do_not(self):
        self.repo.release("1.2.3")
        self.repo.git("switch", "-q", "-c", "upstream", self.repo.base)
        self.repo.commit("feat: upstream-only feature")
        self.repo.commit("feat!: upstream-only breaking change")
        self.repo.git("switch", "-q", "main")
        self.repo.commit("fix(app): ours (#7)")
        self.repo.git("merge", "-q", "--no-ff", "upstream", "-m", "feat(upstream): sync fluxer-release@2026.1101.1")
        result = self.repo.plan()
        self.assertEqual(result["version"], "1.3.0")
        self.assertIn("### Upstream\n\n- sync fluxer-release@2026.1101.1", result["notes"])
        self.assertIn("### Fixes\n\n- ours", result["notes"])
        self.assertNotIn("upstream-only", result["notes"])

    def test_pr_number_becomes_link_and_sha_is_used_without_one(self):
        self.repo.release("1.2.3")
        self.repo.commit("feat(app): ship themes (#12)")
        sha = self.repo.commit("fix: direct commit")
        notes = self.repo.plan()["notes"]
        self.assertIn("- ship themes ([#12](https://github.com/Dagdelo/tet-a-tet/pull/12))", notes)
        self.assertIn(f"- direct commit ({sha[:9]})", notes)

    def test_write_updates_version_and_notes_extracts_the_right_section(self):
        self.repo.commit("feat: first (#1)")
        self.assertEqual(json.loads(self.repo.run("write"))["version"], "1.0.0")
        self.repo.commit("chore(release): v1.0.0")
        self.repo.git("tag", "v1.0.0")
        self.repo.commit("fix: second (#2)")
        self.assertEqual(json.loads(self.repo.run("write"))["version"], "1.0.1")

        self.assertEqual((self.repo.path / "tetatet/VERSION").read_text(), "1.0.1\n")
        changelog = (self.repo.path / "CHANGELOG.md").read_text()
        self.assertTrue(changelog.startswith("# Changelog\n"))
        self.assertLess(changelog.index("## v1.0.1 "), changelog.index("## v1.0.0 "))

        old = self.repo.run("notes", "v1.0.0")
        self.assertTrue(old.startswith("## v1.0.0 ("))
        self.assertIn("- first", old)
        self.assertNotIn("second", old)
        new = self.repo.run("notes", "1.0.1")
        self.assertIn("- second", new)
        self.assertNotIn("first", new)

    def test_notes_for_missing_version_fails(self):
        self.repo.write("CHANGELOG.md", "# Changelog\n")
        with self.assertRaises(subprocess.CalledProcessError):
            self.repo.run("notes", "v9.9.9")


if __name__ == "__main__":
    unittest.main()
