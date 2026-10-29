#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Render the desktop app icons from the tetatet brand SVGs in tetatet/branding/.

Writes the files electron-builder and the tray read from fluxer_desktop/build_resources/icons-stable/
(PNG set, icon.ico, tray templates, _compiled/AppIcon.icns) and the splash mark. Needs rsvg-convert
(Debian/Ubuntu package librsvg2-bin). Run from anywhere: python3 tetatet/scripts/desktop-icons.py
"""
import pathlib
import shutil
import struct
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
BRAND = ROOT / "tetatet" / "branding"
OUT = ROOT / "fluxer_desktop" / "build_resources" / "icons-stable"
SPLASH = ROOT / "fluxer_desktop" / "src" / "splash" / "symbol.svg"

# favicon.svg is drawn on a 16-unit grid for small sizes; icon.svg is the 64-unit app icon.
SMALL = {16, 24}
PNG_SIZES = [16, 24, 32, 48, 64, 128, 256, 512, 1024]
ICO_SIZES = [16, 24, 32, 48, 64, 128, 256]
# ICNS chunk types that hold PNG data, by pixel size.
ICNS_TYPES = [(b"icp4", 16), (b"icp5", 32), (b"icp6", 64), (b"ic07", 128), (b"ic08", 256),
              (b"ic09", 512), (b"ic10", 1024), (b"ic11", 32), (b"ic12", 64), (b"ic13", 256), (b"ic14", 512)]


def render(svg: pathlib.Path, size: int) -> bytes:
    return subprocess.run(
        ["rsvg-convert", "--width", str(size), "--height", str(size), "--keep-aspect-ratio", "--format", "png", str(svg)],
        check=True, capture_output=True,
    ).stdout


def app_icon(size: int) -> bytes:
    return render(BRAND / ("favicon.svg" if size in SMALL else "icon.svg"), size)


def write_ico(path: pathlib.Path, images: list[tuple[int, bytes]]) -> None:
    header = struct.pack("<HHH", 0, 1, len(images))
    offset = 6 + 16 * len(images)
    entries, blobs = b"", b""
    for size, png in images:
        dim = 0 if size >= 256 else size
        entries += struct.pack("<BBBBHHII", dim, dim, 0, 0, 1, 32, len(png), offset + len(blobs))
        blobs += png
    path.write_bytes(header + entries + blobs)


def write_icns(path: pathlib.Path, pngs: dict[int, bytes]) -> None:
    body = b"".join(kind + struct.pack(">I", 8 + len(pngs[size])) + pngs[size] for kind, size in ICNS_TYPES)
    path.write_bytes(b"icns" + struct.pack(">I", 8 + len(body)) + body)


def main() -> int:
    if shutil.which("rsvg-convert") is None:
        print("rsvg-convert not found (install librsvg2-bin)", file=sys.stderr)
        return 1
    pngs = {size: app_icon(size) for size in PNG_SIZES}
    for size, png in pngs.items():
        (OUT / f"{size}x{size}.png").write_bytes(png)
    (OUT / "icon.png").write_bytes(pngs[512])
    write_ico(OUT / "icon.ico", [(size, pngs[size]) for size in ICO_SIZES])
    write_icns(OUT / "_compiled" / "AppIcon.icns", pngs)
    tray = BRAND / "tray-template.svg"
    (OUT / "FluxerTrayTemplate.png").write_bytes(render(tray, 16))
    (OUT / "FluxerTrayTemplate@2x.png").write_bytes(render(tray, 32))
    shutil.copyfile(BRAND / "symbol.svg", SPLASH)
    print(f"wrote {len(pngs) + 5} files under {OUT.relative_to(ROOT)} and {SPLASH.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
