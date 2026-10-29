---
name: tetatet-change
description: Make a code or config change in the Tetatet fork the standard way, from branch through checks to an open PR with a conventional title. Use for any edit to this repo.
---

# Making a change

1. Start from an up-to-date `main`:
   ```bash
   git fetch origin && git switch -c <type>/<topic> origin/main
   ```
   `<type>` is one of `feat`, `fix`, `perf`, `refactor`, `docs`, `chore`, `ci`, `test`, `build`.
2. Make the change. Keep upstream files as close to upstream as possible. Put new Tetatet code in `fluxer_app/src/features/tetatet/` or `tetatet/`. When you edit an upstream file, add a line to `tetatet/PATCHES.md`: the file, why we changed it, and what an upstream sync should do with it.
3. Commit with conventional messages. Small, focused commits are fine, because the PR is squashed.
4. Run the checks in `AGENTS.md` under Verify for the parts you touched, and fix what fails. If you can't run one locally, say so in the PR.
5. Push and open the PR:
   ```bash
   git push -u origin HEAD
   gh pr create --base main --title "<type>(<scope>): <summary>" --body-file <file>
   ```
   The title is what lands on `main` and in the changelog, so write it for a user reading release notes: "keep the chosen theme after reload", not "update ThemeLibrary.ts". Fill in the template sections.
6. Watch CI (`gh pr checks --watch`). Every required check must pass (the list is in `AGENTS.md` rule 8).
7. Stop there. Merge only when the operator asks: `gh pr merge <n> --squash --delete-branch`.

Breaking changes (settings users lose, a migration, a removed feature): add `!` after the type and a `BREAKING CHANGE: <what users must do>` footer in the PR body.
