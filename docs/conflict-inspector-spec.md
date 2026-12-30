# Cross-plugin conflict and compatibility inspector

Step 1 checks how the plugins and standalone skills in one checkout interact. All peers use the same discovery, checks and comparison rubric. A constitution is optional policy context. It grants no plugin precedence.

## One CLI for local use, Capy and CI

Run from the monorepo root after `npm ci`. The target defaults to the current directory. Output and option paths are relative to the caller's working directory.

```sh
npm run inspect:conflicts -- <target> --registry <json> --constitution <path> \
  --ledger conflict-ledger.json --markdown summary.md
```

All flags are optional. Use `--stage1-only` for an offline run even with credentials present. A completed inspection exits 1 for a Stage 1 block and 0 otherwise. Read `conflict-report.json` (override with `--report <path>`) for the peer inventory, enabled references, description totals, Stage 1 findings, blocking decision and Stage 2 coverage and findings. Markdown goes to stdout unless redirected with `--markdown`.

Git targets use regular files from HEAD below the target, ignoring local edits, untracked files and symlinks. A plain directory uses regular files on disk. An empty Git snapshot falls back to regular files on disk with an untracked-scan warning. A missing target exits 2. Explicit registry and constitution inputs are read separately. The inspector parses enabled entries in `.claude/settings*.json` and `.codex/config.toml` plugin tables. A unique local manifest name or directory match attaches an enabled reference to that peer. Unresolved references remain visible with name-only evidence.

Local settings override shared settings. Disabled peers are excluded from collision checks, the description budget and Stage 2 pairs. Identical skills at parallel harness paths count once. The nearest plugin root owns its skills. Multiple manifests at one root describe one peer. Unowned `SKILL.md` directories, including those under `.agents/skills/`, become standalone peers. Missing policy files and malformed configs produce warnings.

## Stage 1

The [check registry](../packages/inspector/src/conflicts.js) runs locally at zero API cost. High-risk script patterns, credential file reads and secret access with network sends block, as do exact case-sensitive skill names shared between peers. Hardcoded host or install paths, missing optional manifests and a combined skill description length above 16,000 UTF-16 units warn. Plain secret references and example credential reads without network sends warn. The scanner checks raw scripts in documentation, tests and fixtures. Automated test and fixture findings warn. High-risk scripts in documentation still block. Manifest coverage applies to local plugin roots.

The [default harness registry](../packages/inspector/src/conflict-discovery.js) looks for `plugin.json` under each configured directory. A trusted JSON overlay can add or replace a directory entry, disable one with `enabled: false`, add case-insensitive regular expression checks, change the description limit and suggest categories. Custom checks default to warnings and can specify `"severity": "block"`.

```json
{
  "descriptionBudget": 12000,
  "builtins": { "paths": { "enabled": false }, "budget": { "severity": "block" } },
  "harnesses": [{ "directory": ".example", "manifest": "extension.json" }],
  "checks": [{ "category": "stale-command", "path": "SKILL[.]md$", "pattern": "old-command" }],
  "conflictSignals": ["quorum"],
  "categories": ["incompatible handoff"]
}
```

## Stage 2 and the living ledger

Without `ANTHROPIC_API_KEY`, deterministic findings stand and no request is made. With a key, the inspector sends bounded document excerpts, peer identifiers, skill names, rule context and any supplied constitution excerpt to `claude-haiku-5-5`. Use only inputs approved for that service. Review skips peers without skills or nonblank documentation. Constitution comparisons run first, followed by comparisons across top-level directories and finally comparisons within each directory. The rubric invites unforeseen contradictions, shadowing, competing gates and methodology drift. Category strings are open-ended. All model findings warn.

Use `--concurrency <n>` (1–16, default 4) to limit simultaneous requests. Review starts with one probe, backs off to one on transport or fatal HTTP failures, reserves spend before dispatch and reports results in pair order. Each response has a 4,096-token allowance for up to eight findings of 240 characters each. Failed comparisons appear in `stage2.errors` with subjects and a safe reason code, and as warnings outside the conflict ledger. Three consecutive transport failures or HTTP 401, 403, 404, 429 or 5xx responses stop further calls. Cached results remain available.

The content cache defaults to `.cache/conflict-pairs.json` and accepts `--cache <path>`. Keys cover full input digests, prompt, model and hints. Each peer contributes a compact index of all skill names and short descriptions plus up to ten excerpts. Two slots each are reserved for rules and manifests when present. Skill excerpts matching conflict signals take priority. The registry’s `conflictSignals` extends the defaults with case-insensitive substrings. Coverage warnings identify omissions and shortened excerpts. Each uncached request reserves input bytes plus framing and maximum output at the inspector's configured rates against a $0.50 run cap (override with `--max-usd`). The shared budget breaker also applies daily and monthly limits per spend ledger (default `.cache/conflict-spend.json`, override with `--spend-ledger`). CI restores and saves the ledger with the pair cache even on blocked runs. Independent cache scopes do not share a global spend limit. Reported usage replaces the reservation when available. Failed requests without usage retain their reservation. Failures and over-budget pairs count as skipped and generate a coverage warning.

With `--ledger`, the CLI merges successful findings into a [versioned ledger](../packages/inspector/conflict-ledger.schema.json). An unordered subject pair, category and evidence hash identify a record. Older records without hashes use their message digest. Repeated runs retain prior records and annotations. Review the ledger before sharing it. CI exports a per-run ledger and never commits it.

## Automation and finish line

Every PR runs Stage 1. Skill, rule and plugin configuration changes and manual dispatches enable cached review. PRs use the base branch inspector for keyed calls. The introducing PR bootstraps without credentials. Runs upload the report and summary even on blocks. Writable PRs get one updated bot comment. A weekly deterministic failure on main opens, updates or reopens one issue.

Step 1 is verifiable when the same fixture gives the same offline decision in each caller, registry additions need no code changes, only hard defects fail inspection, and repeated mocked reviews reuse cached results and preserve ledger history within budget.

## Non-goals

No installation, execution of discovered scripts, remote plugin fetching, automatic remediation, catalog ranking changes or model-driven merge vetoes. Static patterns and bounded excerpts can miss conflicts. A passing result cannot certify compatibility.
