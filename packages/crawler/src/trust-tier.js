import { EXEC_FILE_RE } from '@skilltome/schema';

export const TIER_A_ALLOWLISTED_ORGS = Object.freeze(
  new Set([
    'anthropics',
    'openai',
    'google',
    'googlecloudplatform',
    'google-labs-code',
    'microsoft',
    'cloudflare',
    'vercel-labs',
    'stripe',
    'huggingface',
    'supabase',
    'upstash',
    'modelcontextprotocol',
    'xai-org',
  ])
);

export const TIER_A_ALLOWLISTED_REPOS = Object.freeze(
  new Set(['sidart10/skilltome-originals'])
);

/**
 * Returns true iff the given `owner/repo` string is directly owned by an
 * allowlisted Tier A official organization or maintainer originals repository.
 */
export function isTierAOrgOwned(repo) {
  if (typeof repo !== 'string') return false;
  const clean = repo.trim().toLowerCase();
  if (!clean || !clean.includes('/')) return false;
  if (TIER_A_ALLOWLISTED_REPOS.has(clean)) return true;
  const owner = clean.split('/')[0];
  return TIER_A_ALLOWLISTED_ORGS.has(owner);
}

/**
 * Classifies a candidate or update into Tier A (auto-merge eligible once gates pass)
 * or Tier B (batched human PR review).
 *
 * External third-party repositories referenced inside official marketplaces
 * strictly route to Tier B unless the target repo itself is owned by a Tier A org.
 */
export function classifyTrustTier({
  repo = '',
  sourceKind = 'git',
  isExternalMarketplaceRef = false,
  isCleanUpdate = false,
} = {}) {
  if (isCleanUpdate) return 'A';
  if (sourceKind === 'remote-mcp' && !isTierAOrgOwned(repo)) {
    return 'B';
  }
  if (isTierAOrgOwned(repo)) {
    return 'A';
  }
  if (isExternalMarketplaceRef) {
    return 'B';
  }
  return 'B';
}

const DIFF_GUARD_RULES = Object.freeze([
  {
    reason: 'executable-or-script',
    test: (file) =>
      EXEC_FILE_RE.test(file) ||
      /(?:^|\/)(?:scripts|bin|hooks)\//i.test(file),
  },
  {
    reason: 'hooks-or-plugin-config',
    test: (file) =>
      /(?:^|\/)(?:hooks\.json|plugin\.json|\.claude\/settings\.json|\.grok-plugin\/marketplace\.json)$/i.test(
        file
      ),
  },
  {
    reason: 'dependency-or-build-spec',
    test: (file) =>
      /(?:^|\/)(?:package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|pyproject\.toml|requirements[^/]*\.txt|uv\.lock|poetry\.lock|Cargo\.toml|Cargo\.lock|go\.mod|go\.sum|Dockerfile|Makefile)$/i.test(
        file
      ),
  },
  {
    reason: 'license-or-legal',
    test: (file) =>
      /(?:^|\/)(?:licen[cs]e|copying|notice)(?:\.[A-Za-z0-9._-]+)?$/i.test(file),
  },
  {
    reason: 'mcp-server-spec',
    test: (file) =>
      /(?:^|\/)(?:server\.json|mcp\.json|\.mcp\.json)$/i.test(file),
  },
]);

/**
 * Evaluates changed file paths in a Tier A upstream SHA bump.
 * Any bump touching executables, hooks, dependencies, license files, or
 * MCP server specs automatically demotes to Tier B human PR review.
 */
export function evaluateTierADiffGuard(changedFiles = []) {
  const reasons = new Set();
  const flaggedFiles = [];

  for (const entry of changedFiles) {
    const rawPath =
      typeof entry === 'string'
        ? entry
        : typeof entry?.filename === 'string'
          ? entry.filename
          : '';
    const norm = rawPath.replace(/\\/g, '/').replace(/^\/+/, '').trim();
    if (!norm) continue;

    let fileFlagged = false;
    for (const rule of DIFF_GUARD_RULES) {
      if (rule.test(norm)) {
        reasons.add(rule.reason);
        fileFlagged = true;
      }
    }
    if (fileFlagged) {
      flaggedFiles.push(norm);
    }
  }

  const demoted = flaggedFiles.length > 0;
  return {
    safeForTierA: !demoted,
    demoted,
    tier: demoted ? 'B' : 'A',
    reasons: Array.from(reasons),
    flaggedFiles,
  };
}
