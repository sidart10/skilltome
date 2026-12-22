---
name: ability-reviewer
description: Review a Skilltome pointer manifest (local file or PR) for schema validity, permissive SPDX license compliance, blocked proprietary paths, SkillSpector findings, and everyday-first storefront copy.
---

# Ability Reviewer

Use this workflow when reviewing a new or updated manifest under `registry/{skills,plugins,mcps,agents,teams,routines}/<id>.json`.

## Steps

1. **Confirm path & scope:**
   - Ensure the filename matches `registry/<type-subdir>/<id>.json` (`skills`, `plugins`, `mcps`, `agents`, `teams`, or `routines`).
   - Confirm the PR does not mix `registry/**` edits with `packages/{schema,inspector,catalog}/**` code changes.
2. **Validate schema & license:**
   - Run `node --input-type=module -e 'import fs from "node:fs"; import { validateManifest } from "./packages/schema/src/index.js"; const m = JSON.parse(fs.readFileSync(process.argv[1],"utf8")); const r = validateManifest(m); console.log(JSON.stringify(r, null, 2)); if (!r.valid) process.exit(1);' <manifest-path>`.
   - Verify `source.commit` is a real 40-char lowercase hex SHA (never `0000...` or a branch/tag).
   - Verify `source.license` is allowlisted in `packages/schema/src/licenses.js` and no path touches blocked proprietary document-skills (`docx`, `pdf`, `pptx`, `xlsx` variants).
3. **Run inspection gate:**
   - If `skillspector` and `skillevaluator` are installed: `node packages/catalog/src/pr-inspect.js --files <manifest-path> --require-external-cli`.
   - Otherwise inspect upstream findings carefully and run without `--require-external-cli`, noting that external CLI verification still needs to run in CI (`inspect-pr.yml`).
4. **Check everyday-first storefront copy:**
   - `displayName` (2–48 chars), `tagline` (10–120 chars), `plainSummary` (20–360 chars), and 2–4 `highlights` (2–32 chars) read naturally for non-developers.
   - No raw CLI flags, SHA hashes, or risk scores leaked into headline copy.
5. **Report:** Summarize pass/fail per gate, any upstream license/security risks, and whether the manifest is ready to merge.
