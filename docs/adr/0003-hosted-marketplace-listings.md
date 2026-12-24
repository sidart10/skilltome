# ADR 0003: Hosted First-Party Marketplace Listings (`marketplace-listing`)

- **Status:** accepted
- **Date:** 2026-12-22

## Context & Decision

Several major AI platforms host first-party cloud agents, Bots, and curated directory connectors (for example, `grok.com/marketplace` Bots opened via `https://x.ai/bot/<id>`) that do **not** publish open-source code or prompts in a GitHub repository. Forcing every catalog entry through a Git SHA + source-scan model either hides the platform's flagship native items or implies source inspection that never happened.

Extending [ADR 0001](./0001-dual-mcp-source-model.md), Skilltome adds a third manifest source kind in `@skilltome/schema`:

- `source.kind: "marketplace-listing"` (allowed for `agent`, `plugin`, and `team`):
  - Pointer-only outbound listing referencing an HTTPS `listingUrl` strictly on allowlisted first-party marketplace hosts (`x.ai`, `grok.com`, `chatgpt.com`).
  - Declares `vendor` (2–64 chars) and optional `marketplace` slug (e.g., `"grok-marketplace"`).
  - Carries **original Skilltome plain-English copy only** (`displayName`, `tagline`, `plainSummary`, `highlights`) — zero copied vendor prompts, code, or proprietary logos.
  - **Must never** claim `audit.sourceScanned: true`. Displayed honestly as `"Hosted on <Vendor> Marketplace"`.
  - Emits **zero** `.zip`, `.skill`, or `.mcpb` bundles and skips GitHub cloning/materialization.

## Considered Options

1. **Exclude hosted-only Bots from Skilltome:** Rejected — leaves Cloud Grok Bot users without the platform's official one-click `https://x.ai/bot/<id>` Bots.
2. **Mirror vendor prompt text or scrape marketplace descriptions verbatim:** Rejected — creates copyright/ToS exposure and goes stale silently.
3. **Pointer-only `marketplace-listing` with allowlisted hosts (chosen):** Legal, transparent, zero-bundle, and lets users jump straight to the vendor's native Add UI while keeping strict provenance boundaries between inspected open-source code and hosted vendor listings.

## Consequences

- `canonicalKey()` emits `marketplace:<origin><normPath>` for deterministic deduplication.
- `audit.harnessCompat` marks `native` **only** on harnesses matching verified `install.marketplaceIds` (`grok-bot-template`/`grok-bot` → `grok-bot`, `chatgpt` → `chatgpt`, `grok-marketplace` → `grok-build`/`cursor`, `codex` → `codex`, `antigravity` → `antigravity`, `claude-official` → `claude-code`).
- Cloud Grok Bot `plugin` entries require a verified numeric `install.marketplaceIds['grok-bot']` so every Cloud Grok Bot plugin card opens xAI's native `https://x.ai/bot/plugin/<id>` Add dialog (`HTTP 200`).
- Stage 2 always scores `marketplace-listing` and `remote-mcp` items with the deterministic hosted rubric (`HOSTED_RUBRIC_VERSION`), never the LLM judge: they ship no source, so the craftsmanship rubric has nothing to grade. Scores depend on pointer and copy quality, cap at `82` (`tier: "listed"`, never auto-featured), and can fall below the `70` bar.
