---
trigger: model_decision
description: Apply when changing files under packages/cli/
paths:
  - "packages/cli/**"
---

# CLI Package Rules

- **Distribution:** `@skilltome/cli` is staged as the standalone, unscoped `skilltome` npm package with zero workspace dependencies via `packages/cli/scripts/stage-npm-package.mjs` (`npm run stage:npm -w @skilltome/cli`).
- **Canonical install paths:** Install skills canonically into `.agents/skills/` and create harness symlinks (including `.agent/skills/` for Antigravity without colliding with `.agents/skills/`).
- **Security invariants:** Verify Git blob SHA-1 and guard against path traversal on every fetched file (`assertSafeTargetPath`). Perform mode-preserving atomic MCP config writes (`0600`), keep `npx`/`uvx` commands version-pinned, and refuse redirects when sending bearer tokens during `sync --kit`.
- **Verification & publishing:** Run `npm test -w @skilltome/cli`, stage into a temp directory (`node packages/cli/scripts/stage-npm-package.mjs --out /tmp/skilltome-stage`), and inspect `npm pack --dry-run`. Check `npm view skilltome version` before bumping versions. Never run `npm publish` without explicit maintainer confirmation.
