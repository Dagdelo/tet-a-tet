#!/usr/bin/env python3
"""Check that every upstream file this fork edits has a row in tetatet/PATCHES.md (AGENTS.md rule 5).

Fork-only paths are exempt: tetatet/, fluxer_app/src/features/tetatet/, fluxer_app/src/features/theme/bundled/, and
any directory named `tetatet` (fluxer_desktop/src/main/tetatet/ and its siblings). A file the fork added is fork-only
by definition; only files that exist upstream and were modified, deleted or retyped need a row.

A row covers a file when a backticked token in the row is the file's full path, or a glob in which `*` matches
across `/`.

    check_patches.py [--base REF]

compares the checkout with the merge-base of REF (default: origin/main, then tet-a-tet/main, then main). It exits 0
without checking when no merge-base is available, as in a shallow clone. test_check_patches.py keeps a list of the
files by hand, so CI checks them without any history.

Only the Python standard library is used.
"""

import argparse
import fnmatch
import os
import re
import subprocess
import sys

FORK_ONLY_PREFIXES = (
    "tetatet/",
    "fluxer_app/src/features/tetatet/",
    "fluxer_app/src/features/theme/bundled/",
)
BASE_CANDIDATES = ("origin/main", "tet-a-tet/main", "main")


def repo_root():
    return os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))


def is_fork_only(path):
    return path.startswith(FORK_ONLY_PREFIXES) or "tetatet" in path.split("/")[:-1]


def patch_tokens(text):
    """The backticked tokens of the table rows of PATCHES.md."""
    tokens = set()
    for line in text.splitlines():
        if line.startswith("|"):
            tokens.update(re.findall(r"`([^`]+)`", line))
    return tokens


def is_covered(path, tokens):
    return any(path == token or ("*" in token and fnmatch.fnmatchcase(path, token)) for token in tokens)


def missing_rows(paths, patches_text):
    tokens = patch_tokens(patches_text)
    return sorted(path for path in set(paths) if not is_fork_only(path) and not is_covered(path, tokens))


def git(root, *args):
    return subprocess.run(["git", "-C", root, *args], capture_output=True, text=True, check=False)


def merge_base(root, base=None):
    """The merge-base with the upstream trunk, or None when the clone is too shallow or has no such ref."""
    for ref in [base] if base else BASE_CANDIDATES:
        found = git(root, "merge-base", ref, "HEAD")
        if found.returncode == 0 and found.stdout.strip():
            return found.stdout.strip()
    return None


def upstream_files_touched(root, base_commit):
    """Paths that existed at `base_commit` and were modified, deleted or retyped since."""
    result = git(root, "diff", "--name-status", "--no-renames", "--diff-filter=MDT", base_commit, "HEAD")
    if result.returncode != 0:
        raise RuntimeError(result.stderr.strip())
    return sorted({line.split("\t", 1)[1] for line in result.stdout.splitlines() if "\t" in line})


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--base", help="ref of the upstream trunk to compare with")
    args = parser.parse_args(argv)
    root = repo_root()
    base_commit = merge_base(root, args.base)
    if base_commit is None:
        print("check_patches: no merge-base available (shallow clone?); nothing checked")
        return 0
    with open(os.path.join(root, "tetatet", "PATCHES.md"), encoding="utf-8") as handle:
        patches = handle.read()
    touched = upstream_files_touched(root, base_commit)
    missing = missing_rows(touched, patches)
    for path in missing:
        print(f"missing PATCHES.md row: {path}")
    print(f"check_patches: {len(touched)} upstream files touched, {len(missing)} without a row")
    return 1 if missing else 0


if __name__ == "__main__":
    sys.exit(main())
