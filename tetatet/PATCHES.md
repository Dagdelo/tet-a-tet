# Patches to upstream files

Every upstream file we change, why, and what to do with it on an upstream sync. New Tetatet-only files are not listed.

| File | Why | On sync |
|---|---|---|
| `fluxer_app/rspack.config.mjs` | `?raw` rule (`asset/source`) so the bundled theme CSS imports as text; the normal CSS rule excludes `?raw` | Re-apply if upstream rewrites the CSS rules |
| `fluxer_app/scripts/GenerateThemeVariables.ts` | Skip `src/features/theme/bundled/` so theme-only variables stay out of the app manifest | Keep the extra prefix in `IGNORED_SOURCE_PREFIXES` |
| `fluxer_app/src/features/theme/state/ThemeLibrary.ts` | Merge the built-in themes into the library, sort them first, block saving or deleting them, keep them on reset, leave them out of full exports | Re-apply; check the `load()`, `saveTheme`, `deleteTheme`, `resetLibrary` and `buildExportPayload` signatures |
| `fluxer_app/src/features/theme_settings/utils/LinkedThemeFile.ts` | Built-in themes count as read-only | Re-apply the one condition |
| `fluxer_app/src/features/theme_settings/components/YourThemesSection.tsx` | Hide delete and file linking for built-in themes, show their description | Re-apply |
| `.github/workflows/*` | Upstream workflows removed; ours added. `ci.yaml` carries copies of upstream's `lint`, `rust` (without clippy, on a GitHub runner, without `fluxer-ci`'s tests) and `gateway` jobs | Keep upstream's deleted; port changes to those three jobs from upstream's `tests.yaml` |
| `fluxer_app/package.json` | `test` script (`vitest run`) and a `vitest` devDependency, so the workspace `test` step runs the built-in theme tests | Re-apply if upstream drops them; if upstream adds its own app tests, merge the scripts |
| `Cargo.lock` | `crypto-bigint` 0.7.6 → 0.7.10 (and `ctutils` 0.4.5 → 0.4.7, which it needs), because 0.7.6 was yanked and `cargo deny` in the `rust` job fails on yanked crates | Take upstream's lockfile; drop this line once upstream no longer pins 0.7.6 |
| `pnpm-lock.yaml` | The `vitest` entry for the `fluxer_app` importer | Regenerate with `pnpm install` after the sync |
| `fluxer_app/vitest.config.ts` (new) | Runs `src/**/*.test.ts`; lets the bundled theme CSS through, which vitest otherwise blanks | If upstream adds a vitest config for the app, merge ours into it |
| `.gitignore` | Upstream ignores `AGENTS.md`, `CLAUDE.md` and `.claude/`; we track them, plus `.claude/rules/` and the `.claude/skills` link, for agents working in this repo | Keep our lines; take any new upstream ignores |
| `.github/pull_request_template.md` | Replaced with our template (checks, upstream files touched, migrations and config) | Keep ours |
