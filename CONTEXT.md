# CONTEXT.md — Skilltome Domain & Architecture

## Core Ubiquitous Language

- **Ability:** The everyday storefront term for any installable AI extension listed in Skilltome (covering Skills, Plugins/Packs, MCP Servers, and Subagents/Workflows).
- **Pointer Manifest:** A lightweight JSON entry in `registry/` referencing an upstream GitHub repository, relative path, pinned 40-character commit SHA, permissive SPDX license, everyday storefront copy, and cached audit results. Third-party code is never committed to this repo.
- **Harness / AI App:** Any AI assistant or coding agent that consumes Skilltome abilities. Tier-1 CLI adapters target Claude Code, Codex, Cursor, OpenCode, and Gemini CLI; everyday storefront flows also support Claude Desktop/web, ChatGPT, and Gemini web.
- **Stage 1 Gate:** Deterministic, zero-cost verification (NVIDIA SkillSpector static risk rules, NVIDIA SkillEvaluator 6-agent compatibility matrix, SPDX license allowlist, 40-char SHA & blob verification, manifest schema).
- **Stage 2 Gate:** Content-hash-cached agentic inspection comprising an Agentic Security Auditor (intent vs. declared capability for scripts/hooks/MCPs/elevated risk) and a 5-axis 0–100 Anti-Slop Quality Judge (`>= 70` Listed, `>= 85` Featured) plus plain-English storefront copy translation.
- **My Kit:** Zero-login collection of abilities assembled by a visitor in the storefront (persisted via `localStorage` and shareable via URL hash).

## Locked Invariants

1. **Everyday-first surface:** Never expose terminal syntax, raw JSON, risk scores, or SHA hashes on primary storefront cards. Keep technical inspection behind quiet verification badges and collapsed developer disclosures.
2. **Permissive license boundary:** Only verified permissive licenses (`MIT`, `Apache-2.0`, `BSD-2-Clause`, `BSD-3-Clause`, `ISC`, `CC0-1.0`, `CC-BY-4.0`) may enter the catalog. Never vendor or redistribute Anthropic's 13 proprietary document-skills (`docx`, `pdf`, `pptx`, `xlsx` variants).
3. **Single design kit:** All visual values live in `packages/design-kit/tokens.css` using OKLCH only. `packages/design-kit/kit.css` and all UI surfaces compose from tokens with zero raw color literals.
4. **Zero-cost static-first hosting:** Cloudflare Pages + Workers + D1 free tier (`~$0/mo` fixed); Stage 2 LLM grading is strictly cached by `(contentHash, rubricVersion)`.
