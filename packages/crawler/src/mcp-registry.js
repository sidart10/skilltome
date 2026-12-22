import { namespaceMatchesHostname, parseSafeHttpsUrl } from '@skilltome/schema';
import { SOURCE_TIER_RANKS } from './dedup.js';

const GITHUB_REPO_URL_RE =
  /^https:\/\/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/(?!\.{1,2}(?:[/?#.]|$))([A-Za-z0-9._-]+?)(?:\.git)?(?:\/.*)?$/i;

function toSlug(raw) {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
}

function toDisplayName(raw) {
  const cleaned = String(raw ?? '')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length >= 2) return cleaned.slice(0, 48);
  return 'MCP Server';
}

function deriveVendorFromNamespace(namespace) {
  const rev = String(namespace || '').split('/')[0] || '';
  const parts = rev.split('.').filter(Boolean);
  if (parts.length >= 2) {
    const label = parts[1];
    return label.charAt(0).toUpperCase() + label.slice(1);
  }
  return rev || 'Provider';
}

/**
 * Full cursor-paginated Official MCP Registry `v0.1/servers` fetcher.
 * Enforces `limit <= 100`, `version=latest`, optional `updated_since`, and strict
 * `_meta['io.modelcontextprotocol.registry/official'].status === 'active'` filtering
 * (explicitly rejecting deprecated/deleted rows even when `isLatest: true`).
 *
 * Emits:
 *  - `sourceKind: 'git'` candidates when a verifiable public GitHub repo exists.
 *  - `sourceKind: 'remote-mcp'` candidates (`sourceTier: 2`) when a first-party HTTPS
 *    remote matches the server's reverse-DNS namespace.
 */
export async function fetchOfficialMcpRegistryPaginated({
  fetchImpl = globalThis.fetch,
  limit = 100,
  updatedSince = null,
  version = 'latest',
  baseUrl = 'https://registry.modelcontextprotocol.io/v0.1/servers',
  maxCandidates = 100,
  maxPages = 20,
} = {}) {
  const clampedLimit = Math.max(1, Math.min(100, Number(limit) || 100));
  const seenKeys = new Set();
  const candidates = [];
  const skipped = [];

  let cursor = null;
  let pagesFetched = 0;
  let maxUpdatedAt = updatedSince || null;

  while (pagesFetched < maxPages && candidates.length < maxCandidates) {
    const params = new URLSearchParams();
    params.set('limit', String(clampedLimit));
    if (version) params.set('version', String(version));
    if (updatedSince) params.set('updated_since', String(updatedSince));
    if (cursor) params.set('cursor', cursor);

    const url = `${baseUrl.replace(/\/$/, '')}?${params.toString()}`;
    const res = await fetchImpl(url, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'skilltome-discovery-crawler/1.0',
      },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      throw new Error(`Official MCP Registry returned HTTP ${res.status}`);
    }
    const payload = await res.json();
    pagesFetched += 1;

    const rows = Array.isArray(payload?.servers) ? payload.servers : [];
    for (const row of rows) {
      if (candidates.length >= maxCandidates) break;
      const meta = row?._meta?.['io.modelcontextprotocol.registry/official'];
      if (meta) {
        if (meta.updatedAt && (!maxUpdatedAt || meta.updatedAt > maxUpdatedAt)) {
          maxUpdatedAt = meta.updatedAt;
        }
        if (meta.status !== 'active' || meta.isLatest === false) {
          skipped.push({
            id: row?.server?.name || 'unknown',
            reason: `Skipped status="${meta.status}" isLatest=${String(meta.isLatest)}`,
          });
          continue;
        }
      }

      const server = row?.server;
      const serverName = String(server?.name || '').trim();
      const rawId = serverName ? serverName.split('/').pop() : '';
      const rawDesc = String(server?.description ?? '').trim().replace(/\s+/g, ' ');

      const repoUrl = server?.repository?.url;
      const ghMatch = typeof repoUrl === 'string' ? repoUrl.trim().match(GITHUB_REPO_URL_RE) : null;
      if (ghMatch) {
        const owner = ghMatch[1];
        const name = ghMatch[2];
        const repo = `${owner}/${name}`;
        const key = `git:${repo.toLowerCase()}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);

        const baseSlug = toSlug(name.toLowerCase().includes('mcp') ? name : rawId);
        const id = baseSlug.endsWith('-mcp') ? baseSlug : toSlug(`${baseSlug}-mcp`);
        if (!id || id.length < 3) continue;

        candidates.push({
          id,
          type: 'mcp',
          sourceKind: 'git',
          repo,
          path: '',
          sourceTier: SOURCE_TIER_RANKS.OFFICIAL_MARKETPLACE_REPOINTER,
          mcpNamespace: serverName || undefined,
          discoverySource: 'official-mcp-registry',
          displayName: toDisplayName(server?.title || rawId || name),
          tagline:
            rawDesc.length >= 10
              ? rawDesc.slice(0, 120)
              : `Verified MCP server from ${owner} for everyday AI workflows.`,
          category: 'automation',
          tags: ['mcp-server', 'official-registry', 'integration'],
        });
        continue;
      }

      // Check for verified first-party remote HTTPS MCP endpoints matching reverse-DNS namespace
      const remotes = Array.isArray(server?.remotes) ? server.remotes : [];
      const firstPartyRemote = remotes.find((r) => {
        if (!r || typeof r.url !== 'string') return false;
        const parsed = parseSafeHttpsUrl(r.url);
        if (!parsed) return false;
        if (!serverName) return false;
        return namespaceMatchesHostname(serverName, parsed.hostname);
      });

      if (firstPartyRemote) {
        const remoteUrl = parseSafeHttpsUrl(firstPartyRemote.url).toString();
        const key = `remote:${remoteUrl.toLowerCase()}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);

        const baseSlug = toSlug(rawId || serverName.replace(/[./]/g, '-'));
        const id = baseSlug.endsWith('-mcp') ? baseSlug : toSlug(`${baseSlug}-mcp`);
        if (!id || id.length < 3) continue;

        candidates.push({
          id,
          type: 'mcp',
          sourceKind: 'remote-mcp',
          remoteUrl,
          vendor: deriveVendorFromNamespace(serverName),
          mcpNamespace: serverName,
          sourceTier: SOURCE_TIER_RANKS.VERIFIED_FIRST_PARTY_REMOTE,
          trustTier: 'B',
          discoverySource: 'official-mcp-registry',
          displayName: toDisplayName(server?.title || rawId || serverName),
          tagline:
            rawDesc.length >= 10
              ? rawDesc.slice(0, 120)
              : `Hosted remote MCP endpoint for ${deriveVendorFromNamespace(serverName)}.`,
          category: 'automation',
          tags: ['mcp-server', 'remote-mcp', 'official-registry'],
        });
        continue;
      }

      skipped.push({
        id: serverName || 'unknown',
        reason: 'Neither GitHub repository nor first-party namespace-matched HTTPS remote',
      });
    }

    const nextCursor =
      payload?.metadata?.nextCursor ??
      payload?.metadata?.next_cursor ??
      payload?.nextCursor ??
      null;
    if (!nextCursor || nextCursor === cursor || rows.length === 0) break;
    cursor = String(nextCursor);
  }

  return {
    candidates,
    nextUpdatedSince: maxUpdatedAt,
    pagesFetched,
    skipped,
  };
}

/**
 * Backward-compatible helper returning only the candidate array.
 */
export async function fetchOfficialMcpRegistryCandidates({
  fetchImpl = globalThis.fetch,
  limit = 40,
  baseUrl = 'https://registry.modelcontextprotocol.io/v0/servers',
  maxCandidates = 20,
} = {}) {
  const { candidates } = await fetchOfficialMcpRegistryPaginated({
    fetchImpl,
    limit,
    baseUrl,
    maxCandidates,
    maxPages: 1,
  });
  return candidates;
}
