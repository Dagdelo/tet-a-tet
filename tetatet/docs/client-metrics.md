# Client tests and coverage

The CI badge follows the [pull request workflow](https://github.com/Dagdelo/tet-a-tet/actions/workflows/ci.yaml). The website badge checks [tetatet.app.br](https://tetatet.app.br/). The three client badges report a snapshot of [v1.4.3 at 24d3e28](https://github.com/Dagdelo/tet-a-tet/commit/24d3e289a2bd3fcc6cc87967ec6e00fffe9b8c1c) measured on 15 December 2026.

| Vitest suite | Tests passed | Files measured | Lines covered | Line coverage |
| --- | ---: | ---: | ---: | ---: |
| Web app | 1,020 | 122 | 3,651 of 5,518 | 66.16% |
| Desktop | 104 | 13 | 836 of 1,040 | 80.38% |

The test count includes both complete client suites. The coverage percentages measure tetatet's TypeScript and TSX files under each client's `src/**/tetatet/` directories, plus the app's bundled theme code. Files with no tests count toward the denominator. The figures exclude test files, type declarations, other Fluxer modules and backend services.

## Reproduce the snapshot

From the repository root, use the project's pnpm version and Rust 1.98.1 with the `wasm32-unknown-unknown` target. The type checks also generate the client files the tests need.

```sh
pnpm install --frozen-lockfile
pnpm -C fluxer_app typecheck
pnpm -C fluxer_desktop typecheck

pnpm -C fluxer_app exec vitest run --maxWorkers=3 \
  --coverage.enabled --coverage.provider=v8 \
  --coverage.include='src/**/tetatet/**/*.{ts,tsx}' \
  --coverage.include='src/features/theme/bundled/**/*.{ts,tsx}' \
  --coverage.exclude='**/*.test.ts' --coverage.exclude='**/*.d.ts' \
  --coverage.reporter=text-summary

pnpm -C fluxer_desktop exec vitest run --maxWorkers=3 \
  --coverage.enabled --coverage.provider=v8 \
  --coverage.include='src/**/tetatet/**/*.{ts,tsx}' \
  --coverage.exclude='**/*.test.ts' --coverage.exclude='**/*.d.ts' \
  --coverage.reporter=text-summary
```

To refresh the snapshot, run both suites on the same revision. Update the revision, date and counts here along with the badge labels and URLs in the [README](../../README.md).
