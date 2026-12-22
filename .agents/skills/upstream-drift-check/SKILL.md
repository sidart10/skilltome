---
name: upstream-drift-check
description: Check pinned 40-char commit SHAs across registry manifests against upstream GitHub default-branch HEADs and plan safe, inspected SHA-bump PRs.
---

# Upstream Drift Check

Use this workflow to spot upstream updates for pinned Skilltome abilities without letting unreviewed code reach users.

## Steps

1. **Run the drift checker (read-only):**
   - `npm run check:outdated` (prints Markdown report with compare links).
   - For machine-readable output: `node packages/catalog/src/check-outdated.js --json`.
   - Set `GITHUB_TOKEN` or authenticate `gh` to avoid anonymous GitHub API rate limits (60 req/hr).
2. **Triage outdated manifests:**
   - Open the `https://github.com/<repo>/compare/<pinned>...<head>` URL for each drifted ability.
   - Confirm whether changes actually affect `source.path` (monorepo commits often touch unrelated folders).
   - Verify license files have not changed to copyleft or restricted terms.
3. **Bump safely in a PR:**
   - Update only `source.commit` (40-char lowercase hex SHA) in `registry/<type>/<id>.json` for abilities that merit an update.
   - Run `node packages/catalog/src/pr-inspect.js --files <updated-manifests>` (or let `inspect-pr.yml` run SkillSpector `v2.12.0` + Stage 2 on the PR).
   - Keep manifest bumps in their own PR separate from `packages/{schema,inspector,catalog}/**` code edits.
4. **Never auto-bump or auto-merge:** Every upstream SHA bump goes through inspection before reaching `main`.
