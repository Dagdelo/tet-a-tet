---
paths:
  - "fluxer_*/**"
  - "packages/**"
  - "tools/**"
  - "config/**"
---

# Editing upstream Fluxer files

These directories come from upstream Fluxer. Every line we change here can conflict on the next upstream sync.

- Look for a runtime option first: the admin panel, instance config or env. Change code only when no option exists.
- Prefer adding a new file under `fluxer_app/src/features/tetatet/` and calling it from one small hook in the upstream file over rewriting upstream code.
- Match the surrounding code's style and keep the `// SPDX-License-Identifier: AGPL-3.0-or-later` header on new files.
- Record each edited upstream file in `tetatet/PATCHES.md` in the same PR: the path, why, and what a sync should do with it.
- Don't reformat or reorder code you aren't changing.
