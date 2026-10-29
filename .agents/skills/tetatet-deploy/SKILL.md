---
name: tetatet-deploy
description: Deploy a Tetatet release to UAT or prod, check it, or roll it back. Use when asked to deploy, promote, roll back, or find out which version runs where.
---

# Deploying

UAT gets every release automatically. Prod only gets a version the operator names. Agents never start a prod deploy on their own initiative.

## Which version runs where

```bash
gh api repos/Dagdelo/tet-a-tet/deployments -X GET -f task=tetatet-vps -f environment=prod --jq '.[0] | {ref, created_at, payload}'
gh api repos/Dagdelo/tet-a-tet/deployments -X GET -f task=tetatet-vps -f environment=uat --jq '.[0] | {ref, created_at, payload}'
curl -s https://chat.tetatet.app.br/version.json
```

## Promote to prod (only when the operator asks for that version)

1. Check UAT first: https://uat.tetatet.app.br loads, you can sign in, send a message, upload a file and join voice, and `https://uat.tetatet.app.br/_health` returns 200.
2. Start it:
   ```bash
   gh workflow run deploy.yaml -f environment=prod -f version=vX.Y.Z
   ```
3. The job records a GitHub deployment with the image digest.
   - If the environment variable `DEPLOY_AGENT` is `on`, the VPS agent applies it and the job waits for the result.
   - Otherwise the job ends with "waiting for manual apply", and the operator applies it from WSL in the deploy repo with `bin/fx deploy prod <deployment id>`.
4. After success, `changelog.yaml` publishes the notes to https://tetatet.app.br/changelog. Check that the page shows the version.

## Roll back

Deploy the previous release the same way: `gh workflow run deploy.yaml -f environment=prod -f version=<previous vX.Y.Z>`. Images are kept, so this is quick. Never rebuild an old tag. If a release ran a database migration, read its notes before rolling back. A rollback across a migration needs the operator.
