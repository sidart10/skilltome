<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/skilltome-github-readme-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/skilltome-github-readme-light.png" />
    <img alt="Skilltome — AI agent news, tools, repos &amp; skills" src="docs/assets/skilltome-github-readme-light.png" width="100%" />
  </picture>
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
| `packages/cli` | `skilltome` | Multi-agent CLI package manager & lockfile (`skilltome.lock.json`) |
| `apps/web` | `@skilltome/web` | Astro 5 + React 19 + Tailwind v4 storefront on Cloudflare Pages |
| `apps/mcp-worker` | `@skilltome/mcp-worker` | Stateless Cloudflare Worker MCP server for agent-native discovery |
| `registry/` | — | Pointer-first `source.json` catalog manifests (zero vendored third-party code) |

## Quick Commands

```bash
npm install
npm test
```
