<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/skilltome-github-readme-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/skilltome-github-readme-light.png" />
    <img alt="Skilltome — Open, scanned AI abilities" src="docs/assets/skilltome-github-readme-light.png" width="100%" />
  </picture>
</p>

# Skilltome

Free, MIT-licensed registry of security-scanned AI agent abilities (Skills, Plugins, MCP Servers, Subagents, Agent Teams, and Starter Kits) for **Claude**, **ChatGPT**, **Antigravity**, **Codex**, and **Grokbot**, backed by a pointer-first Git registry, a 2-stage static security & quality inspection pipeline, and multi-harness install adapters.

- **Explore:** [skilltome.xyz](https://skilltome.xyz)
- **Starter Kits:** [skilltome.xyz/kits](https://skilltome.xyz/kits)
- **Security & Trust:** [skilltome.xyz/trust](https://skilltome.xyz/trust)
- **Setup & Hosted MCP:** [skilltome.xyz/setup](https://skilltome.xyz/setup)
- **Submit a Repo:** [skilltome.xyz/submit](https://skilltome.xyz/submit)
- **CLI (npm):** `npx skilltome`

## Workspace Layout

| Path | Package | Purpose |
|---|---|---|
| `packages/schema` | `@skilltome/schema` | Canonical pointer-manifest contract, permissive SPDX rules, and strict validator |
| `packages/design-kit` | `@skilltome/design-kit` | Canonical 3-file OKLCH Liquid Glass design system (`tokens.css`, `kit.css`, `README.md`) |
| `packages/inspector` | `@skilltome/inspector` | Stage 1 (SkillSpector + SkillEvaluator + SPDX) & Stage 2 (Agentic Security + Anti-Slop) runner |
| `packages/cli` | `skilltome` | Multi-agent CLI package manager & lockfile (`skilltome.lock.json`) |
| `apps/web` | `@skilltome/web` | Astro 5 + React 19 + Tailwind v4 storefront on Cloudflare Pages |
| `apps/mcp-worker` | `@skilltome/mcp-worker` | Stateless Cloudflare Worker MCP server for agent-native discovery |
| `registry/` | — | Pointer-first `source.json` catalog manifests (zero vendored third-party code) |

## Quick Commands

```bash
npm install
npm test
```
