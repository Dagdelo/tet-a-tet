#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Fail unless every ELF or PE binary under the given paths targets the expected architecture.

Usage: check-desktop-arch.py <x64|arm64> <file or directory>...
Checks executables, shared libraries and .node modules. Other files are skipped. It also fails when
no binary or no .node module is found, so an empty or mispackaged tree can't pass.
"""
import pathlib
import struct
import sys

ELF_MACHINES = {"x64": 62, "arm64": 183}
PE_MACHINES = {"x64": 0x8664, "arm64": 0xAA64}


def machine(path: pathlib.Path) -> tuple[str, int] | None:
    with path.open("rb") as f:
        head = f.read(64)
        if head[:4] == b"\x7fELF" and len(head) >= 20:
            endian = "<" if head[5] == 1 else ">"
            return "ELF", struct.unpack_from(endian + "H", head, 18)[0]
        if head[:2] == b"MZ" and len(head) >= 64:
            f.seek(struct.unpack_from("<I", head, 0x3C)[0])
            pe = f.read(6)
            if pe[:4] == b"PE\0\0":
                return "PE", struct.unpack_from("<H", pe, 4)[0]
    return None


def main(argv: list[str]) -> int:
    if len(argv) < 2 or argv[0] not in ELF_MACHINES:
        print(__doc__, file=sys.stderr)
        return 2
    arch, roots = argv[0], [pathlib.Path(p) for p in argv[1:]]
    files = [p for r in roots for p in ([r] if r.is_file() else sorted(r.rglob("*"))) if p.is_file() and not p.is_symlink()]
    checked, nodes, bad = 0, 0, []
    for path in files:
        found = machine(path)
        if found is None:
            continue
        kind, value = found
        want = ELF_MACHINES[arch] if kind == "ELF" else PE_MACHINES[arch]
        checked += 1
        nodes += path.suffix == ".node"
        if value != want:
            bad.append(f"{path}: {kind} machine {value:#x}, expected {want:#x} ({arch})")
    print(f"checked {checked} binaries ({nodes} .node modules) for {arch}")
    for line in bad:
        print(f"::error::{line}")
    if checked == 0 or nodes == 0:
        print("::error::no binaries or no .node modules found")
        return 1
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
