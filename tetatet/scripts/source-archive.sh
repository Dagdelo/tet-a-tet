#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-or-later
# source-archive.sh vX.Y.Z <commit> <outdir>
# Writes <outdir>/tetatet-source-vX.Y.Z.tar.gz (git archive of every tracked file at <commit>, under
# tetatet-source-vX.Y.Z/) and its .sha256 in sha256sum format. This is the Corresponding Source of the
# release (D19). release.yaml runs it for each release; run it by hand for a release made before it existed.
set -euo pipefail
version=$1 commit=$2 out=$3
[[ "$version" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]] || { echo "bad version $version" >&2; exit 1; }
name="tetatet-source-$version.tar.gz"
git archive --format=tar --prefix="tetatet-source-$version/" "$commit" | gzip -n -9 > "$out/$name"
(cd "$out" && sha256sum "$name" > "$name.sha256")
size=$(stat -c %s "$out/$name")
# Far above today's ~170 MB; a jump past this means something large was committed by mistake.
if [ "$size" -gt 300000000 ]; then echo "$name is $size bytes, over 300 MB; check for large committed files" >&2; exit 1; fi
echo "$name $size bytes $(cut -d' ' -f1 "$out/$name.sha256")"
