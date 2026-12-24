---
trigger: model_decision
description: Apply when changing files under .github/workflows/
paths:
  - ".github/workflows/**"
---

# GitHub Workflow Rules

- **Workflow contract:** Every workflow file in `.github/workflows/` (`.yml` or `.yaml`) declares top-level `permissions: {}`, pins every `uses:` to a 40-char commit SHA, sets `persist-credentials: false` on every checkout, never puts `${{` inside `run:`, and passes no `env:` to a step that runs `npm test`. Enforced by `packages/catalog/test/catalog.test.js`, which also holds the per-workflow checks.
- **Verification:** Run `npm test -w @skilltome/catalog`.
