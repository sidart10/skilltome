# Forma

Everyday-first, liquid-glass multi-agent marketplace for verified AI abilities (Skills, Plugins/Packs, MCP Servers, Subagents/Workflows), backed by a pointer-first Git registry, a 2-stage security and anti-slop inspection pipeline, and multi-harness install adapters.

## Workspace Layout

| Path | Package | Purpose |
|---|---|---|
| `packages/schema` | `@forma/schema` | Canonical pointer-manifest contract, permissive SPDX rules, and strict validator |
| `packages/design-kit` | `@forma/design-kit` | Canonical 3-file OKLCH Liquid Glass design system (`tokens.css`, `kit.css`, `README.md`) |
| `packages/inspector` | `@forma/inspector` | Stage 1 (SkillSpector + SkillEvaluator + SPDX) & Stage 2 (Agentic Security + Anti-Slop) runner |
| `packages/cli` | `forma` | Multi-agent CLI package manager & lockfile (`forma.lock.json`) |
| `apps/web` | `@forma/web` | Astro 5 + React 19 + Tailwind v4 storefront on Cloudflare Pages |
| `apps/mcp-worker` | `@forma/mcp-worker` | Stateless Cloudflare Worker MCP server for agent-native discovery |
| `registry/` | — | Pointer-first `source.json` catalog manifests (zero vendored third-party code) |

## Quick Commands

```bash
npm install
npm test
```
