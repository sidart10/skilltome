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

/**
 * Queries the Official MCP Registry API for active, latest servers backed by a
 * verifiable public GitHub repository so they can enter Skilltome's Stage 1 + Stage 2 gate.
 */
export async function fetchOfficialMcpRegistryCandidates({
  fetchImpl = globalThis.fetch,
  limit = 40,
  baseUrl = 'https://registry.modelcontextprotocol.io/v0/servers',
  maxCandidates = 20,
} = {}) {
  const url = `${baseUrl.replace(/\/$/, '')}?limit=${encodeURIComponent(String(limit))}`;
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
  const rows = Array.isArray(payload?.servers) ? payload.servers : [];

  const seenRepos = new Set();
  const candidates = [];

  for (const row of rows) {
    if (candidates.length >= maxCandidates) break;
    const meta = row?._meta?.['io.modelcontextprotocol.registry/official'];
    if (meta && (meta.status !== 'active' || meta.isLatest === false)) continue;

    const server = row?.server;
    const repoUrl = server?.repository?.url;
    if (typeof repoUrl !== 'string') continue;

    const match = repoUrl.trim().match(GITHUB_REPO_URL_RE);
    if (!match) continue;

    const owner = match[1];
    const name = match[2];
    const repo = `${owner}/${name}`;
    const repoKey = repo.toLowerCase();
    if (seenRepos.has(repoKey)) continue;
    seenRepos.add(repoKey);

    const rawId = server?.name ? String(server.name).split('/').pop() : name;
    const baseSlug = toSlug(name.toLowerCase().includes('mcp') ? name : rawId);
    const id = baseSlug.endsWith('-mcp') ? baseSlug : toSlug(`${baseSlug}-mcp`);
    if (!id || id.length < 3) continue;

    const rawDesc = String(server?.description ?? '').trim().replace(/\s+/g, ' ');
    const tagline =
      rawDesc.length >= 10
        ? rawDesc.slice(0, 120)
        : `Verified MCP server from ${owner} for everyday AI workflows.`;

    candidates.push({
      id,
      type: 'mcp',
      repo,
      path: '',
      displayName: toDisplayName(server?.title || rawId || name),
      tagline,
      category: 'automation',
      tags: ['mcp-server', 'official-registry', 'integration'],
    });
  }

  return candidates;
}
