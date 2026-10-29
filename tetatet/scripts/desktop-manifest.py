#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Write SHA256SUMS and desktop.json for the desktop files in a directory.

Usage: desktop-manifest.py <dir> <release vX.Y.Z> <build version> <source sha>
desktop.json tells bin/publish-desktop (deploy repo) where each file goes on pkgs.tetatet.app.br:
platform as Node's process.platform, arch, and the format key the app reads from the feed.
"""
import hashlib
import json
import pathlib
import sys

FORMATS = {
    "-linux-x64.AppImage": ("linux", "x64", "appimage"),
    "-linux-x64.deb": ("linux", "x64", "deb"),
    "-win-x64-setup.exe": ("win32", "x64", "setup"),
    "-win-x64-portable.zip": ("win32", "x64", "zip"),
}


def main(argv: list[str]) -> int:
    if len(argv) != 4:
        print(__doc__, file=sys.stderr)
        return 2
    root, release, build_version, source_sha = pathlib.Path(argv[0]), argv[1], argv[2], argv[3]
    files, sums = [], []
    for path in sorted(root.glob("tetatet-*")):
        match = [v for k, v in FORMATS.items() if path.name.endswith(k)]
        if len(match) != 1:
            print(f"unexpected file {path.name}", file=sys.stderr)
            return 1
        platform, arch, fmt = match[0]
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        sums.append(f"{digest}  {path.name}\n")
        files.append({"name": path.name, "platform": platform, "arch": arch, "format": fmt,
                      "size": path.stat().st_size, "sha256": digest})
    if sorted(f["format"] for f in files) != sorted(v[2] for v in FORMATS.values()):
        print(f"expected one file per format {sorted(FORMATS)}, found {[f['name'] for f in files]}", file=sys.stderr)
        return 1
    (root / "SHA256SUMS").write_text("".join(sums))
    doc = {"release": release, "build_version": build_version, "source_sha": source_sha, "channel": "stable",
           "files": files}
    (root / "desktop.json").write_text(json.dumps(doc, indent=2) + "\n")
    print("".join(sums), end="")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
