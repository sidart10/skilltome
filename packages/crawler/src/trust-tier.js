// Relative on purpose: the discovery job that opens PRs holds a write token, so it runs
// this file without installing packages.
import { EXEC_FILE_RE, normalizeGitHubRepo } from '../../schema/src/index.js';

const RAW_TIER_A_ORGS = Object.freeze([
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
]);

const RAW_TIER_A_REPOS = Object.freeze(['sidart10/skilltome-originals']);

function createReadOnlySet(values) {
  const backing = new Set(values);
  return Object.freeze({
    has: (v) => backing.has(v),
    get size() {
      return backing.size;
    },
    [Symbol.iterator]: () => backing[Symbol.iterator](),
  });
}

export const TIER_A_ALLOWLISTED_ORGS = createReadOnlySet(RAW_TIER_A_ORGS);
export const TIER_A_ALLOWLISTED_REPOS = createReadOnlySet(RAW_TIER_A_REPOS);

/**
 * Returns true iff the given `owner/repo` normalizes cleanly and is directly owned
 * by an allowlisted Tier A official organization or maintainer originals repository.
 */
export function isTierAOrgOwned(repo) {
  const normalized = normalizeGitHubRepo(repo);
  if (!normalized) return false;
  const lower = normalized.toLowerCase();
  if (TIER_A_ALLOWLISTED_REPOS.has(lower)) return true;
  const owner = lower.split('/')[0];
  return TIER_A_ALLOWLISTED_ORGS.has(owner);
}

/**
 * Classifies a candidate or update into Tier A (auto-merge eligible once gates pass)
 * or Tier B (batched human PR review).
 *
 * Remote MCPs and external third-party repositories referenced inside official
 * marketplaces strictly route to Tier B unless directly owned by a Tier A org.
 */
export function classifyTrustTier({
  repo = '',
  sourceKind = 'git',
  isExternalMarketplaceRef = false,
} = {}) {
  if (sourceKind === 'remote-mcp') {
    return 'B';
  }
  const orgOwned = isTierAOrgOwned(repo);
  if (!orgOwned) {
    return 'B';
  }
  if (isExternalMarketplaceRef) {
    return isTierAOrgOwned(repo) ? 'A' : 'B';
  }
  return 'A';
}

const DIFF_GUARD_RULES = Object.freeze([
  {
    reason: 'executable-or-script',
    test: (file) =>
      EXEC_FILE_RE.test(file) ||
      /\.(?:wasm|node|so|dylib|dll|exe|jar|pyc)$/i.test(file) ||
      /(?:^|\/)(?:scripts|bin|hooks)\//i.test(file),
  },
  {
    reason: 'hooks-or-plugin-config',
    test: (file) =>
      /(?:^|\/)(?:hooks\.(?:json|ya?ml|toml)|routine\.(?:json|ya?ml|toml)|plugin\.json|gemini-extension\.json|settings(?:\.local)?\.json|\.claude\/settings(?:\.local)?\.json|\.claude-plugin\/(?:plugin|marketplace)\.json|\.codex\/config\.toml|\.grok\/config\.toml|\.grok-plugin\/marketplace\.json|\.github\/workflows\/.+)$/i.test(
        file
      ),
  },
  {
    reason: 'dependency-or-build-spec',
    test: (file) =>
      /(?:^|\/)(?:package\.json|package-lock\.json|npm-shrinkwrap\.json|\.npmrc|\.pypirc|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|pyproject\.toml|requirements[^/]*\.txt|setup\.py|Pipfile(?:\.lock)?|uv\.lock|poetry\.lock|deno\.jsonc?|deno\.lock|composer\.(?:json|lock)|Gemfile(?:\.lock)?|Cargo\.toml|Cargo\.lock|go\.mod|go\.sum|Dockerfile(?:\.[^/]+)?|docker-compose(?:\.[^/]+)?\.ya?ml|Makefile(?:\.[^/]+)?)$/i.test(
        file
      ),
  },
  {
    reason: 'license-or-legal',
    test: (file) =>
      /(?:^|\/)(?:licen[cs]e|copying|notice|unlicense|patents)(?:[-_.][A-Za-z0-9._-]+)?$/i.test(
        file
      ),
  },
  {
    reason: 'mcp-server-spec',
    test: (file) =>
      /(?:^|\/)(?:server\.json|mcp\.json|\.mcp\.json|skilltome-mcp\.json)$/i.test(file),
  },
]);

/**
 * Evaluates changed files in a Tier A upstream SHA bump (fail-closed).
 * Accepts either an array of paths/GitHub Compare file objects, or a structured
 * `{ files, status, truncated }` result from `compareCommits`.
 * Any bump touching executables, hooks, configs, dependencies, license files,
 * MCP specs, renamed sensitive files, or truncated diffs (>=300 files) demotes to Tier B.
 */
export function evaluateTierADiffGuard(changedInput = [], { allowEmpty = false } = {}) {
  const isEnvelope =
    changedInput && !Array.isArray(changedInput) && typeof changedInput === 'object';
  const files = isEnvelope ? changedInput.files : changedInput;
  const status = isEnvelope ? changedInput.status : null;
  const truncated = isEnvelope ? Boolean(changedInput.truncated) : false;

  if (truncated || status === 'diverged' || !Array.isArray(files)) {
    return {
      safeForTierA: false,
      demoted: true,
      tier: 'B',
      reasons: [
        truncated
          ? 'diff-truncated'
          : status === 'diverged'
            ? 'diff-diverged'
            : 'diff-unavailable',
      ],
      flaggedFiles: [],
    };
  }

  if (files.length === 0) {
    if (allowEmpty) {
      return { safeForTierA: true, demoted: false, tier: 'A', reasons: [], flaggedFiles: [] };
    }
    return {
      safeForTierA: false,
      demoted: true,
      tier: 'B',
      reasons: ['diff-empty'],
      flaggedFiles: [],
    };
  }

  if (files.length >= 300) {
    return {
      safeForTierA: false,
      demoted: true,
      tier: 'B',
      reasons: ['diff-truncated'],
      flaggedFiles: [],
    };
  }

  const reasons = new Set();
  const flaggedFiles = new Set();

  for (const entry of files) {
    const candidatePaths = [];
    if (typeof entry === 'string') {
      if (!entry.trim()) {
        reasons.add('diff-invalid-entry');
        continue;
      }
      candidatePaths.push(entry);
    } else if (entry && typeof entry === 'object' && typeof entry.filename === 'string' && entry.filename.trim()) {
      candidatePaths.push(entry.filename);
      if (typeof entry.previous_filename === 'string' && entry.previous_filename.trim()) {
        candidatePaths.push(entry.previous_filename);
      }
    } else {
      reasons.add('diff-invalid-entry');
      continue;
    }

    for (const rawPath of candidatePaths) {
      const norm = rawPath.replace(/\\/g, '/').replace(/^\/+/, '').trim();
      if (!norm) continue;
      for (const rule of DIFF_GUARD_RULES) {
        if (rule.test(norm)) {
          reasons.add(rule.reason);
          flaggedFiles.add(norm);
        }
      }
    }
  }

  const demoted = flaggedFiles.size > 0 || reasons.size > 0;
  return {
    safeForTierA: !demoted,
    demoted,
    tier: demoted ? 'B' : 'A',
    reasons: Array.from(reasons),
    flaggedFiles: Array.from(flaggedFiles),
  };
}
