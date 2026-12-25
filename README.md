<p align="center">
  <img alt="Skilltome: the AI tools worth your time" src="docs/assets/skilltome-github-readme.png" width="100%" />
</p>

# Skilltome

The open-source resource hub &amp; directory for AI agents — curated skills, plugins, MCP servers, subagents, Agent Teams, and Starter Kits for **Claude**, **ChatGPT**, **Antigravity**, **Codex**, and **Grokbot**. *(Part of the Skilltome ecosystem alongside our weekly AI agent briefing and creator channels; automated quality &amp; safety checks run quietly under the hood in `/trust`.)*

- **Directory &amp; Hub:** [skilltome.xyz](https://skilltome.xyz)
- **Starter Kits:** [skilltome.xyz/kits](https://skilltome.xyz/kits)
- **Weekly Briefing:** [skilltome.substack.com](https://skilltome.substack.com)
- **YouTube:** [@skilltome](https://www.youtube.com/@skilltome) · **Bluesky:** [@skilltome.bsky.social](https://bsky.app/profile/skilltome.bsky.social)
- **Setup &amp; Hosted MCP:** [skilltome.xyz/setup](https://skilltome.xyz/setup)
- **Official MCP Registry:** [io.github.sidart10/skilltome](https://registry.modelcontextprotocol.io/v0.1/servers?search=skilltome)
- **Share a Repo:** [skilltome.xyz/submit](https://skilltome.xyz/submit)
- **Add a skill, no terminal needed:** open its page on [skilltome.xyz](https://skilltome.xyz), click Download, and upload the file in your AI app

## Workspace Layout

| Path | Package | Purpose |
|---|---|---|
| `packages/schema` | `@skilltome/schema` | Canonical pointer-manifest contract, permissive SPDX rules, and strict validator |
| `packages/design-kit` | `@skilltome/design-kit` | Canonical 3-file OKLCH Liquid Glass design system (`tokens.css`, `kit.css`, `README.md`) |
| `packages/inspector` | `@skilltome/inspector` | Stage 1 (SkillSpector + SkillEvaluator + SPDX) & Stage 2 (Agentic Security + Anti-Slop) runner |
| `packages/catalog` | `@skilltome/catalog` | Materializer, catalog compiler, PR inspector, issue ingester, and upstream drift checker |
| `packages/crawler` | `@skilltome/crawler` | Scheduled discovery crawler, trust-tier classifier, and canonical deduplication |
| `packages/cli` | `skilltome` | Multi-agent CLI package manager & lockfile (`skilltome.lock.json`) |
| `apps/web` | `@skilltome/web` | Astro 5 + React 19 + Tailwind v4 storefront on Cloudflare Pages |
| `apps/mcp-worker` | `@skilltome/mcp-worker` | Stateless Cloudflare Worker MCP server for agent-native discovery |
| `scripts/` | — | Smoke tests, Anthropic OIDC helper, rollback dry-run, and scaling benchmarks |
| `registry/` | — | Pointer-first JSON catalog manifests (zero vendored third-party code) |

## Documentation & Contributing

- **Documentation Index:** [docs/README.md](docs/README.md)
- **Day-1 Onboarding:** [docs/onboarding.md](docs/onboarding.md)
- **Architecture & Data Flows:** [docs/architecture.md](docs/architecture.md)
- **Contributing & Tickets:** [CONTRIBUTING.md](CONTRIBUTING.md) · [GitHub Issues](https://github.com/sidart10/skilltome/issues)
- **AI Agent Harness:** [AGENTS.md](AGENTS.md) (rules in `.agents/rules/`, skills in `.agents/skills/`)

## Developer Quick Commands

```bash
npm install
npm run build -w @skilltome/web   # build storefront and check CSP hashes
npm test                           # run tests across all 8 workspaces
npm run dev -w @skilltome/web      # local storefront at http://127.0.0.1:4321
```
