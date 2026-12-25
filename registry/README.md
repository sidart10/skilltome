# Registry

Pointer-first catalog entries live here, organized across all 6 component subdirectories:

- `skills/`
- `plugins/`
- `mcps/`
- `agents/`
- `teams/` (experimental Agent Teams)
- `routines/`

## Rules

- Store **manifests only** — never copy or vendor third-party code into this directory.
- Supported `source.kind` values:
  - `git` (default): pinned 40-char lowercase hex commit SHA and allowlisted permissive SPDX license.
  - `remote-mcp` (`mcp` only): verified first-party hosted HTTPS endpoint (see [ADR 0001](../docs/adr/0001-dual-mcp-source-model.md)).
  - `marketplace-listing` (`agent`, `plugin`, `team`): pointer-only allowlisted first-party marketplace link (see [ADR 0003](../docs/adr/0003-hosted-marketplace-listings.md)).
- Every manifest must validate cleanly with `@skilltome/schema` and pass the Stage 1 + Stage 2 inspection gate before listing.
- Never mix `registry/**` edits with `packages/{schema,inspector,catalog}/**` code changes in the same PR.

## Guides & Workflows

- Scoped rules: [`.agents/rules/registry.md`](../.agents/rules/registry.md)
- Importing a new ability: [`.agents/skills/ability-importer/SKILL.md`](../.agents/skills/ability-importer/SKILL.md)
- Reviewing a manifest PR: [`.agents/skills/ability-reviewer/SKILL.md`](../.agents/skills/ability-reviewer/SKILL.md)
