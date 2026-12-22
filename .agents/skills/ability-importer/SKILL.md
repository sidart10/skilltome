---
name: ability-importer
description: Import a new open-source AI ability into Skilltome's registry as a SHA-pinned pointer manifest, verifying SPDX license, safe paths, and inspection gates.
---

# Ability Importer

Use this workflow to add an MIT/Apache-2.0/BSD/ISC/CC0/CC-BY-4.0 ability from GitHub into `registry/`.

## Steps

1. **Verify upstream repo & license (read-only):**
   - Fetch repo metadata and default branch HEAD SHA:
     `gh api repos/<owner>/<repo> --jq '{license: .license.spdx_id, default_branch: .default_branch}'`
     `gh api repos/<owner>/<repo>/commits/<default_branch> --jq '.sha'`
   - Inspect the exact subdirectory and root `LICENSE` / `NOTICE` files. Reject copyleft (`GPL`, `AGPL`, `LGPL`, `MPL`), `Commons Clause`, `PolyForm`, `CC-BY-NC`, `ShareAlike`, or blocked proprietary paths (`docx`, `pdf`, `pptx`, `xlsx` variants).
2. **Check for duplicates:**
   - Search `registry/` by `id` and `source.repo` + `source.path`.
3. **Draft the pointer manifest:**
   - Create `registry/<subdir>/<id>.json` (`skills`, `plugins`, `mcps`, `agents`, `teams`, or `routines`) with `id`, `type`, `source` (`repo`, `path`, pinned 40-char `commit`, `license`, optional `include`/`requires`; or `kind: "remote-mcp"` for verified first-party `mcp` endpoints), and `storefront` (`displayName`, `category`, `tags`, `tagline`, `plainSummary`, 2–4 `highlights`, `artifactSeed`).
   - Do NOT commit any third-party source files.
4. **Validate & inspect:**
   - Run `node packages/catalog/src/pr-inspect.js --files registry/<subdir>/<id>.json --require-external-cli` (omit `--require-external-cli` only if local Python tools are absent, and flag CI follow-up).
   - Check `packages/schema/src/starter-kits.js` only if intentionally adding the item to a Starter Kit.
5. **Recompile locally only when requested:**
   - Follow the `catalog-builder` skill if updating `catalog.json` / `security-reports.json`.
   - Confirm `npm test -w @skilltome/schema -w @skilltome/catalog` passes.
