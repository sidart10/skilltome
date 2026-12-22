# ADR 0002: Hybrid Cloud Orchestration & Spend Circuit Breakers

- **Status:** accepted
- **Date:** 2026-12-22

## Context & Decision

Scaling Skilltome from ~212 abilities to `500–2,000+` requires continuous discovery, drift detection, `remote-mcp` health probes, and calibrated Stage 2 quality grading without running up unconstrained LLM or compute bills.

We supersede the original zero-spend-only assumption (`CONTEXT.md` Invariant #5) with a **capped `$5–$25/mo` hybrid orchestration model**:

- **Cloudflare Workers + Cron + D1 (`$0` Free; `$5/mo` Paid at ~1,000 items):** Owns reliable off-minute UTC scheduling, discovery dedup/velocity/lifecycle state, `remote-mcp` health probes, and GitHub `workflow_dispatch`.
- **Public-repo GitHub Actions (`$0`):** Runs Python 3.12, pinned NVIDIA SkillSpector + SkillEvaluator, dry-run CLI checks, split-job PR/auto-merge isolation, Astro builds, and Cloudflare deploys.
- **Direct Anthropic Messages API (`claude-haiku-5-5`, cached + Batch API):** Runs Stage 2 grading on new or changed items only (`~$0.20–$0.80/mo` typical steady state), protected by a **`$15/mo` soft alert**, a **`$25/mo` hard stop** mirrored in Anthropic Console, daily Stage 2 call caps, and the global `AUTO_MERGE_ENABLED` kill switch. Zero paid spend is enabled until explicitly approved by the owner.

## Considered Options

1. **Pure deterministic regex grading forever (`$0`):** Rejected — heuristic rubric `1.0` inflated ~87% of the catalog into `Featured` and mislabeled unreviewed executable tools as `"reviewed"`.
2. **Always-on Claude Managed Agents for every crawl/scan:** Rejected for Wave 1 — higher recurring token/runtime cost and weaker deterministic isolation than Workers + GHA; reserved as an optional capped Wave 2 scout only if free scouts miss web-only launches.
3. **Hybrid Workers/Cron + free GHA + capped direct `claude-haiku-5-5` (chosen):** Combines lowest steady-state cost, strong privilege separation, and verifiable quality gates.

## Consequences

- `AUTO_MERGE_ENABLED` remains off until Ticket 19 verification fixes and the Ticket 25 one-time audited remediation PR pass cleanly.
- Alerting stays GitHub-first (`$0`); optional AgentMail notifications are restricted to critical quarantine, rollback, or spend-cap events.
