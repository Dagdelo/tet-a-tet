#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Write SHA256SUMS and desktop.json for the desktop files in a directory.

Usage: desktop-manifest.py <dir> <release vX.Y.Z> <build version> <source sha> <channel stable|test>
desktop.json tells bin/publish-desktop (deploy repo) where each file goes on pkgs.tetatet.app.br:
platform as Node's process.platform, arch, and the format key the app reads from the feed.
Formats: appimage, deb (stable only), setup, zip (GitHub Release only), full and delta (Velopack
packages, delta only when there was a previous full package), stub (the small Windows installer,
once its job is wired in).
"""
import hashlib
import json
import pathlib
import re
import sys

SUFFIXES = {
    "-linux-x64.AppImage": ("linux", "x64", "appimage"),
    "-linux-x64.deb": ("linux", "x64", "deb"),
    "-win-x64-setup.exe": ("win32", "x64", "setup"),
    "-win-x64-portable.zip": ("win32", "x64", "zip"),
}
STUB_NAMES = {"stable": "tetatet-setup.exe", "test": "tetatet-test-setup.exe"}
NUPKG = re.compile(r"^tetatet_desktop-(?P<build>[0-9]+\.[0-9]+\.[0-9]+)-(?P<kind>full|delta)\.nupkg$")
OPTIONAL = {"delta", "stub"}


def classify(name: str, channel: str, build_version: str) -> tuple[str, str, str] | str:
    if name in STUB_NAMES.values():
        if name != STUB_NAMES[channel]:
            return f"{name} is the stub of another channel"
        return ("win32", "x64", "stub")
    nupkg = NUPKG.match(name)
    if nupkg:
        if nupkg["build"] != build_version:
            return f"{name} is not build {build_version}"
        return ("win32", "x64", nupkg["kind"])
    match = [v for k, v in SUFFIXES.items() if name.endswith(k)]
    if len(match) != 1:
        return f"unexpected file {name}"
    return match[0]


def main(argv: list[str]) -> int:
    if len(argv) != 5 or argv[4] not in STUB_NAMES:
        print(__doc__, file=sys.stderr)
        return 2
    root, release, build_version, source_sha, channel = pathlib.Path(argv[0]), *argv[1:]
    required = {"appimage", "setup", "zip", "full"} | ({"deb"} if channel == "stable" else set())
    allowed = required | OPTIONAL
    files, sums = [], []
    paths = sorted(p for p in root.iterdir() if p.name.startswith(("tetatet-", "tetatet_desktop-")))
    for path in paths:
        kind = classify(path.name, channel, build_version)
        if isinstance(kind, str):
            print(kind, file=sys.stderr)
            return 1
        platform, arch, fmt = kind
        if fmt not in allowed:
            print(f"{path.name}: a {channel} build has no {fmt}", file=sys.stderr)
            return 1
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        sums.append(f"{digest}  {path.name}\n")
        files.append({"name": path.name, "platform": platform, "arch": arch, "format": fmt,
                      "size": path.stat().st_size, "sha256": digest})
    formats = [f["format"] for f in files]
    if len(formats) != len(set(formats)) or not required <= set(formats):
        print(f"expected one file per format {sorted(required)} (optional {sorted(OPTIONAL)}), "
              f"found {[f['name'] for f in files]}", file=sys.stderr)
        return 1
    (root / "SHA256SUMS").write_text("".join(sums))
    doc = {"release": release, "build_version": build_version, "source_sha": source_sha, "channel": channel,
           "files": files}
    (root / "desktop.json").write_text(json.dumps(doc, indent=2) + "\n")
    print("".join(sums), end="")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
