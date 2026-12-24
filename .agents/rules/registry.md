---
trigger: model_decision
description: Apply when changing files under registry/ or packages/schema/, packages/inspector/, packages/catalog/ or packages/crawler/
paths:
  - "registry/**"
  - "packages/schema/**"
  - "packages/inspector/**"
  - "packages/catalog/**"
  - "packages/crawler/**"
---

# Registry, Schema & Inspection Rules

- **Pointer-only manifests:** Store lightweight JSON manifests under `registry/{skills,plugins,mcps,agents,teams,routines}/<id>.json` referencing upstream GitHub repos at pinned 40-char lowercase hex commit SHAs, verified first-party `source.kind: "remote-mcp"` endpoints (`mcp` only, ADR 0001), or pointer-only `source.kind: "marketplace-listing"` entries on allowlisted hosts (`x.ai`, `grok.com`, `chatgpt.com`, ADR 0003). Never vendor third-party code into this repository.
- **License & proprietary guardrails:** Allow only SPDX licenses listed in `packages/schema/src/licenses.js` (`MIT`, `Apache-2.0`, `BSD-2-Clause`, `BSD-3-Clause`, `ISC`, `Zlib`, `CC0-1.0`, `CC-BY-4.0`). Never index or redistribute Anthropic's 13 proprietary document-skills (`docx`, `pdf`, `pptx`, `xlsx`, `doc-coauthoring` variants) or blocked copyleft/restricted licenses.
- **Inspection gates:** All catalog additions pass Stage 1 and cached Stage 2 (craft score `>= 70` Listed, `>= 85` Featured). For Git sources Stage 1 runs NVIDIA SkillSpector `v2.12.0`, SkillEvaluator `1.5.0`, SPDX, SHA & Git blob verification; `remote-mcp` and `marketplace-listing` sources have no code to scan, so metadata checks replace the two scanners. Do not mix `registry/**` manifest changes with `packages/{schema,inspector,catalog}/**` code changes in the same PR (`inspect-pr.yml` blocks that by design).
- **Removed listings:** When you delete a manifest for quality or security, add its repo and path to `removedListings` in `packages/crawler/src/sources.json`, or discovery can add it back. Delete that entry to allow it again.
- **Generated files:** Never commit `apps/web/public/bundles/`. Fork PRs must not commit generated `apps/web/src/data/catalog.json` or `apps/web/src/data/security-reports.json` (`generated-files-guard.yml`).
- **Verification:** Run `npm test -w @skilltome/schema -w @skilltome/inspector -w @skilltome/catalog -w @skilltome/crawler` (or `npm test`).
