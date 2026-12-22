# ADR 0001: Dual MCP Source Model (`git` vs. `remote-mcp`)

- **Status:** accepted
- **Date:** 2026-12-22

## Context & Decision

Many major SaaS and cloud vendors ship managed, first-party hosted Streamable HTTP MCP endpoints without publishing open-source server code on GitHub. Forcing every MCP listing through a Git SHA + source-scan model either blocks valuable official tools or encourages misleading "docs-only" scans of `README.md` wrappers.

Skilltome adopts a **dual MCP source model** in `@skilltome/schema`:

- `source.kind: "git"` (default for all non-MCP types and open-source MCPs): pinned 40-char GitHub commit SHA, permissive SPDX license, and full source-code scan.
- `source.kind: "remote-mcp"` (`mcp` only): verified public HTTPS Streamable HTTP endpoint (`remoteUrl`), declared `vendor`, and reverse-DNS `namespace` matching the endpoint's hostname (e.g., `com.acme/mcp` → `mcp.acme.com`). These manifests **must never** claim `audit.sourceScanned: true` and are labeled honestly as `"Hosted by <Vendor> (Remote)"`.

## Considered Options

1. **Require open-source Git repos for all MCPs:** Rejected — excludes first-party managed endpoints users actually connect to and pushed earlier listings into scanning `README.md` only.
2. **Allow arbitrary remote URLs without namespace binding:** Rejected — risks impersonation, redirects, and unverifiable vendor claims.
3. **Dual `git` + verified `remote-mcp` contract (chosen):** Gives honest provenance and lets open-source servers and managed first-party endpoints coexist cleanly under one schema.

## Consequences

- Downstream Stage 1/2 verification (Ticket 19) validates `remote-mcp` via TLS, namespace/domain ownership, auth metadata, and live `initialize`/`tools/list` probes rather than pretending to scan absent source code.
- `canonicalKey()` emits `git:<owner>/<repo>:<normPath>[?include=...]` for Git sources and `remote:<origin><normPath>` for `remote-mcp`, keeping deduplication deterministic across both models.
