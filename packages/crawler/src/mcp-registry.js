import {
  QUERY_SECRET_RE,
  isBlockedProprietarySource,
  isParentOfBlockedProprietarySource,
  isSafeRelativePath,
  namespaceMatchesHostname,
  normalizeGitHubRepo,
  parseSafeHttpsUrl,
} from '@skilltome/schema';
import { SOURCE_TIER_RANKS } from './dedup.js';
import { classifyTrustTier } from './trust-tier.js';

const GITHUB_REPO_URL_RE =
  /^https:\/\/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/(?!\.{1,2}(?:[/?#.]|$))([A-Za-z0-9._-]+?)(?:\.git)?(?:\/(?:tree|blob)\/([^/]+)\/([^?#]+))?\/?(?:[?#].*)?$/i;
const PERCENT_ENC_RE = /%[0-9a-f]{2}/i;

function sanitizeSubpath(raw) {
  if (raw === null || raw === undefined || raw === '') return '';
  if (typeof raw !== 'string') return null;
  if (PERCENT_ENC_RE.test(raw)) return null;
  const trimmed = raw
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/^\/+|\/+$/g, '');
  if (!trimmed || trimmed === '.') return '';
  if (!isSafeRelativePath(trimmed)) return null;
  return trimmed;
}

function toSlug(raw, maxLen = 60) {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, maxLen)
    .replace(/-+$/, '');
}

function toMcpSlug(raw) {
  const base = toSlug(raw, 56);
  if (!base) return '';
  return base.endsWith('-mcp') ? base : toSlug(`${base}-mcp`, 60);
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
 * fail-closed `_meta['io.modelcontextprotocol.registry/official'].status === 'active'`
 * filtering (rejecting missing metadata, deprecated/deleted rows, and `isLatest: false`).
 *
 * Emits:
 *  - `sourceKind: 'git'` candidates when a verifiable public GitHub repo exists.
 *  - `sourceKind: 'remote-mcp'` candidates (`sourceTier: 2`) when a first-party
 *    `streamable-http` HTTPS remote matches the server's reverse-DNS namespace.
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
  const parsedBase = parseSafeHttpsUrl(baseUrl);
  if (!parsedBase) {
    throw new Error(`Invalid Official MCP Registry baseUrl: "${String(baseUrl)}"`);
  }
  const cleanBase = parsedBase.toString().replace(/\/$/, '');
  const clampedLimit = Math.max(1, Math.min(100, Number(limit) || 100));
  const seenKeys = new Set();
  const seenCursors = new Set();
  const candidates = [];
  const skipped = [];

  let cursor = null;
  let pagesFetched = 0;
  let truncated = false;
  const initialUpdatedMs = updatedSince ? Date.parse(String(updatedSince)) : NaN;
  let maxUpdatedMs = Number.isFinite(initialUpdatedMs) ? initialUpdatedMs : null;
  let maxUpdatedAt = updatedSince || null;

  while (pagesFetched < maxPages && candidates.length < maxCandidates) {
    const params = new URLSearchParams();
    params.set('limit', String(clampedLimit));
    if (version) params.set('version', String(version));
    if (updatedSince) params.set('updated_since', String(updatedSince));
    if (cursor) params.set('cursor', cursor);

    const url = `${cleanBase}?${params.toString()}`;
    const res = await fetchImpl(url, {
      redirect: 'error',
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
    for (let i = 0; i < rows.length; i += 1) {
      if (candidates.length >= maxCandidates) {
        truncated = true;
        break;
      }
      const row = rows[i];
      const server = row?.server;
      const serverName = String(server?.name || '').trim();
      const meta = row?._meta?.['io.modelcontextprotocol.registry/official'];
      if (!meta || typeof meta !== 'object') {
        skipped.push({
          id: serverName || 'unknown',
          reason: 'Missing official registry _meta (fail-closed)',
        });
        continue;
      }

      if (meta.updatedAt) {
        const parsedMs = Date.parse(String(meta.updatedAt));
        if (Number.isFinite(parsedMs) && (maxUpdatedMs === null || parsedMs > maxUpdatedMs)) {
          maxUpdatedMs = parsedMs;
          maxUpdatedAt = String(meta.updatedAt);
        }
      }

      if (meta.status !== 'active' || meta.isLatest === false) {
        skipped.push({
          id: serverName || 'unknown',
          reason: `Skipped status="${meta.status}" isLatest=${String(meta.isLatest)}`,
        });
        continue;
      }

      const rawId = serverName ? serverName.split('/').pop() : '';
      const rawDesc = String(server?.description ?? '').trim().replace(/\s+/g, ' ');

      const repoUrl = server?.repository?.url;
      const ghMatch = typeof repoUrl === 'string' ? repoUrl.trim().match(GITHUB_REPO_URL_RE) : null;
      if (ghMatch) {
        const owner = ghMatch[1];
        const name = ghMatch[2];
        const repo = normalizeGitHubRepo(`${owner}/${name}`);
        if (!repo) {
          skipped.push({ id: serverName || name, reason: 'Invalid GitHub repository slug' });
          continue;
        }
        const rawSubpath = server?.repository?.subfolder ?? ghMatch[4] ?? '';
        const relPath = sanitizeSubpath(rawSubpath);
        if (relPath === null) {
          skipped.push({ id: serverName || repo, reason: 'Unsafe repository subfolder path' });
          continue;
        }
        if (
          isBlockedProprietarySource(repo, relPath) ||
          isParentOfBlockedProprietarySource(repo, relPath)
        ) {
          skipped.push({ id: serverName || repo, reason: 'Blocked proprietary source path' });
          continue;
        }

        const key = `git:${repo.toLowerCase()}:${relPath}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);

        const id = toMcpSlug(name.toLowerCase().includes('mcp') ? name : rawId || name);
        if (!id || id.length < 3) continue;

        candidates.push({
          id,
          type: 'mcp',
          sourceKind: 'git',
          repo,
          path: relPath,
          sourceTier: SOURCE_TIER_RANKS.OFFICIAL_MARKETPLACE_REPOINTER,
          trustTier: classifyTrustTier({ repo, sourceKind: 'git', isExternalMarketplaceRef: true }),
          requiresSpdxVerification: true,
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

      // Verified first-party streamable-http remote MCP endpoints matching reverse-DNS namespace
      const remotes = Array.isArray(server?.remotes) ? server.remotes : [];
      const firstPartyRemote = remotes.find((r) => {
        if (!r || typeof r.url !== 'string') return false;
        if (r.type !== 'streamable-http') return false;
        if (QUERY_SECRET_RE.test(r.url)) return false;
        const parsed = parseSafeHttpsUrl(r.url);
        if (!parsed) return false;
        if (!serverName) return false;
        return namespaceMatchesHostname(serverName, parsed.hostname);
      });

      if (firstPartyRemote) {
        const remoteUrl = parseSafeHttpsUrl(firstPartyRemote.url).toString();
        const key = `remote:${remoteUrl.replace(/\/+$/, '').toLowerCase()}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);

        const id = toMcpSlug(rawId || serverName.replace(/[./]/g, '-'));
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
        reason: 'Neither GitHub repository nor first-party streamable-http namespace-matched HTTPS remote',
      });
    }

    const rawNextCursor =
      payload?.metadata?.nextCursor ??
      payload?.metadata?.next_cursor ??
      payload?.nextCursor ??
      null;
    const nextCursor =
      rawNextCursor !== null && rawNextCursor !== undefined ? String(rawNextCursor).trim() : '';

    if (!nextCursor || rows.length === 0) break;
    if (seenCursors.has(nextCursor) || nextCursor === cursor) {
      truncated = true;
      break;
    }
    if (pagesFetched >= maxPages || candidates.length >= maxCandidates) {
      truncated = true;
      break;
    }
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }

  return {
    candidates,
    nextUpdatedSince: truncated ? updatedSince || null : maxUpdatedAt,
    pagesFetched,
    truncated,
    skipped,
  };
}

/**
 * Backward-compatible helper returning only the candidate array.
 */
export async function fetchOfficialMcpRegistryCandidates({
  fetchImpl = globalThis.fetch,
  limit = 40,
  baseUrl = 'https://registry.modelcontextprotocol.io/v0.1/servers',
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
