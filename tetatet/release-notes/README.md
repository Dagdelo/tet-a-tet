# Release notes for the site

`changelog.yaml` posts `<version>.md` (for example `v1.1.0.md`) to https://tetatet.app.br/changelog after that version is deployed to prod. It reads the file from `main`, not from the tag, so the notes can be written or fixed after the release.

Write them in pt-BR, as plain text (the site renders links as text and `code`, nothing else) for people who use the app, not for developers: what changed for them, in a sentence or two per item. Use the same shape as a `CHANGELOG.md` section, because the site renders it the same way:

```
## v1.1.0 (2026-10-30)

### Novidades

- ...
```

Without a file, the site gets the `CHANGELOG.md` section, which is built from English PR titles.
