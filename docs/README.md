# Skilltome Documentation Index

Central map for navigating Skilltome's documentation, architecture, contracts, operations, and AI agent harness.

## Start Here

- [Day-1 Onboarding Guide](onboarding.md) — Prerequisites, local setup, running the site & Worker, agent harness overview, and common pitfalls.
- [Contributing & Tickets](../CONTRIBUTING.md) — Where tickets live (GitHub Issues), label taxonomy, branching, PR split rules, and merge checks.
- [System Architecture](architecture.md) — Product & feature map, monorepo packages, verification pipeline, runtime boundaries, live vs. gated status, and CI/CD workflows.
- [Conflict and Compatibility Inspector](conflict-inspector-spec.md) — Peer discovery, registry extensions, review budget and CLI contract.
- [Load-Bearing Flows](flows.md) — Step-by-step security and operational journeys across site, Worker, D1, and external providers.
- [Permissions & Data Isolation](permissions.md) — Actor/credential matrix, `allowOAuth` boundary, and 25-table D1 ownership model.
- [Configuration & Secrets](variables.md) — Every Worker var/binding/secret, GitHub Actions secret/var, feature flag, and rotation note.
- [Scheduled Work & Cron](cron.md) — All 4 Cloudflare Cron triggers, 2 GitHub Actions schedules, idempotency, and run monitoring.
- [SEO, Previews & Agent Feeds](seo.md) — Static prerender strategy, route matrix, security headers, and `/llms*.txt` / `/s/<id>` feeds.
- [Email & Alert Paths](emails.md) — Transactional status (none sent), GitHub-first critical alerts, optional AgentMail hook, and `hello@skilltome.xyz`.

## Domain & Architecture Decisions (ADRs)

- [CONTEXT.md](../CONTEXT.md) — Ubiquitous language (`Ability`, `Pointer Manifest`, `Canonical Key`, `Harness`, `Stage 1/2`, `Starter Kit`, `My Kit`) and locked invariants.
- [ADR 0001: Dual MCP Source Model](adr/0001-dual-mcp-source-model.md) — `git` vs. `remote-mcp` source provenance.
- [ADR 0002: Hybrid Cloud Orchestration & Spend Breakers](adr/0002-hybrid-cloud-orchestration-and-spend-breakers.md) — Cloudflare Workers/Cron + GitHub Actions + capped `claude-haiku-5-5` grading.
- [ADR 0003: Hosted Marketplace Listings](adr/0003-hosted-marketplace-listings.md) — Pointer-only `marketplace-listing` entries for first-party hosted agents/plugins/teams.

## Contracts & Live State

- [MCP & API Contract](mcp-contract.md) — Dual `/mcp` and `/mcp/personal` endpoints, 8 MCP tools, OAuth 2.1 rotation/grace windows, error layers, and REST API routes.
- [MCP Distribution & Client Verification](mcp-distribution.md) — Live verification matrix across AI clients, npm CLI, and Official MCP Registry.
- [Flight Deck](flight-deck.md) — Release history, milestone logs, and production baseline status.

## Operations & Releases

- [Production Deployment & Release Runbook](../DEPLOY.md) — Cloudflare D1/Worker/Pages deploys, secrets/OIDC setup, `<60 s` rollback, and Phase B scaling gates.

## Package & Directory READMEs

- [MCP Worker & Backend (`apps/mcp-worker`)](../apps/mcp-worker/README.md) — Hosting, 15-file module map, 9 D1 migrations, local dev, and `curl` smoke tests.
- [Storefront (`apps/web`)](../apps/web/README.md) — Astro 5 + React 19 storefront dev/build/test reference.
- [Design Kit (`packages/design-kit`)](../packages/design-kit/README.md) — OKLCH Liquid Glass design tokens, dark-mode parity, and WCAG contrast rules.
- [Registry (`registry`)](../registry/README.md) — Pointer-only manifest layout, allowed source kinds, and licensing rules.

## AI Agent Harness

- [AGENTS.md](../AGENTS.md) — Repo-wide rules and task router loaded automatically by coding agents (`.claude/rules` and `.claude/skills` symlink to `.agents/`).
- **Scoped Rules (`.agents/rules/`):**
  - [`cli.md`](../.agents/rules/cli.md) — `packages/cli/**`
  - [`mcp-worker.md`](../.agents/rules/mcp-worker.md) — `apps/mcp-worker/**`
  - [`registry.md`](../.agents/rules/registry.md) — `registry/**`, `packages/{schema,inspector,catalog,crawler}/**`
  - [`web.md`](../.agents/rules/web.md) — `apps/web/**`, `packages/design-kit/**`
  - [`workflows.md`](../.agents/rules/workflows.md) — `.github/workflows/**`
- **Repo Skills (`.agents/skills/`):**
  - [`repo-onboarding`](../.agents/skills/repo-onboarding/SKILL.md) — Verify local setup, tools, signing, tests, and open tickets.
  - [`ticket-and-pr-workflow`](../.agents/skills/ticket-and-pr-workflow/SKILL.md) — File/triage GitHub Issues, follow area rules, and ship PRs cleanly.
  - [`ability-importer`](../.agents/skills/ability-importer/SKILL.md) — Import a new SHA-pinned pointer manifest.
  - [`ability-reviewer`](../.agents/skills/ability-reviewer/SKILL.md) — Review a manifest PR for schema, SPDX, security, and copy.
  - [`catalog-builder`](../.agents/skills/catalog-builder/SKILL.md) — Compile catalog artifacts, verify CSP, and build the storefront.
  - [`mcp-doctor`](../.agents/skills/mcp-doctor/SKILL.md) — Diagnose `/mcp`, `/mcp/personal`, OAuth 2.1, and D1 migrations.
  - [`release-checker`](../.agents/skills/release-checker/SKILL.md) — Run pre-release verification and post-deploy smoke checks.
  - [`upstream-drift-check`](../.agents/skills/upstream-drift-check/SKILL.md) — Check pinned SHAs against upstream HEADs and plan safe bumps.

## Plans & Tickets

- **Plans:** [`docs/plans/`](plans/) (`v1.1-trust-and-catalog-expansion.md`, `v2.0-autonomous-brand-and-growth.md`)
- **Active Tickets:** [GitHub Issues](https://github.com/sidart10/skilltome/issues) (use `.github/ISSUE_TEMPLATE/` forms)
