import path from 'node:path';
import {
  isBlockedProprietarySource,
  isParentOfBlockedProprietarySource,
  isSafeRelativePath,
  normalizeGitHubRepo,
} from '@skilltome/schema';

export const DEFAULT_MAX_SUBCOMPONENTS_PER_REPO = 10;
export const MAX_SUBCOMPONENTS_PER_REPO_CAP = 25;

const IGNORED_PATH_SEGMENTS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'coverage',
  'test',
  'tests',
  '__tests__',
  'fixtures',
  'examples',
  'example-plugin',
  'docs',
  'vendor',
  '.venv',
  '.cache',
]);

const PLUGIN_MANIFEST_RE = /(?:^|\/)\.(?:claude-plugin|grok-plugin)\/plugin\.json$/;
const MCP_SERVER_MANIFEST_RE = /(?:^|\/)server\.json$/;
const SKILL_MANIFEST_RE = /(?:^|\/)skill\.md$/i;

const TYPE_PRIORITY = Object.freeze({
  plugin: 3,
  mcp: 2,
  skill: 1,
});

function toSlug(raw) {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
}

function toDisplayName(slug) {
  const words = String(slug || '')
    .split('-')
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(' ')
    .trim();
  return (words || 'Ability').slice(0, 48);
}

function hasIgnoredSegment(relPath) {
  return relPath
    .split('/')
    .some((seg) => IGNORED_PATH_SEGMENTS.has(seg.toLowerCase()));
}

function detectComponentMarker(relPath) {
  if (PLUGIN_MANIFEST_RE.test(relPath)) {
    return {
      type: 'plugin',
      path: relPath.replace(PLUGIN_MANIFEST_RE, ''),
      markerPath: relPath,
    };
  }
  if (MCP_SERVER_MANIFEST_RE.test(relPath)) {
    return {
      type: 'mcp',
      path: relPath.replace(MCP_SERVER_MANIFEST_RE, ''),
      markerPath: relPath,
    };
  }
  if (SKILL_MANIFEST_RE.test(relPath)) {
    return {
      type: 'skill',
      path: relPath.replace(SKILL_MANIFEST_RE, ''),
      markerPath: relPath,
    };
  }
  return null;
}

function clampMaxPerRepo(raw) {
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return DEFAULT_MAX_SUBCOMPONENTS_PER_REPO;
  return Math.max(1, Math.min(MAX_SUBCOMPONENTS_PER_REPO_CAP, Math.floor(parsed)));
}

/**
 * Extracts bounded, publishable sub-components (`plugin`, `mcp`, `skill`) from
 * a GitHub Git Trees API listing.
 */
export function extractSubcomponentsFromTree(
  treeEntries,
  { repo = '', maxPerRepo = DEFAULT_MAX_SUBCOMPONENTS_PER_REPO } = {}
) {
  const cap = clampMaxPerRepo(maxPerRepo);
  const normRepo = normalizeGitHubRepo(repo) || '';
  const entries = Array.isArray(treeEntries) ? treeEntries : [];
  const skipped = [];
  const byDir = new Map();

  for (const entry of entries) {
    if (!entry || entry.type !== 'blob') continue;
    const rawPath = entry.path;
    if (typeof rawPath !== 'string' || !rawPath) continue;

    if (!isSafeRelativePath(rawPath)) {
      skipped.push({ id: rawPath, reason: 'Unsafe relative path in repository tree' });
      continue;
    }

    const marker = detectComponentMarker(rawPath);
    if (!marker) continue;

    if (hasIgnoredSegment(rawPath)) {
      skipped.push({ id: rawPath, reason: 'Ignored non-publishable path segment' });
      continue;
    }

    if (
      normRepo &&
      (isBlockedProprietarySource(normRepo, rawPath) ||
        isParentOfBlockedProprietarySource(normRepo, rawPath) ||
        isBlockedProprietarySource(normRepo, marker.path) ||
        isParentOfBlockedProprietarySource(normRepo, marker.path))
    ) {
      skipped.push({ id: rawPath, reason: 'Blocked proprietary source path' });
      continue;
    }

    const existing = byDir.get(marker.path);
    if (!existing || TYPE_PRIORITY[marker.type] > TYPE_PRIORITY[existing.type]) {
      byDir.set(marker.path, marker);
    }
  }

  let discovered = Array.from(byDir.values());

  // Skip nested SKILL.md paths strictly inside a discovered non-root plugin directory
  const nonRootPluginDirs = discovered
    .filter((comp) => comp.type === 'plugin' && comp.path !== '')
    .map((comp) => comp.path);

  if (nonRootPluginDirs.length > 0) {
    discovered = discovered.filter((comp) => {
      if (comp.type !== 'skill' || comp.path === '') return true;
      const enclosingPlugin = nonRootPluginDirs.find((pDir) =>
        comp.path.startsWith(`${pDir}/`)
      );
      if (enclosingPlugin) {
        skipped.push({
          id: comp.path,
          reason: `Nested skill inside plugin directory "${enclosingPlugin}"`,
        });
        return false;
      }
      return true;
    });
  }

  // Multi-skill rule: drop root entry whenever any non-root component exists
  const hasNonRoot = discovered.some((comp) => comp.path !== '');
  if (hasNonRoot) {
    discovered = discovered.filter((comp) => {
      if (comp.path === '') {
        skipped.push({
          id: comp.markerPath || 'root',
          reason: 'Dropped root marker in favor of nested sub-components',
        });
        return false;
      }
      return true;
    });
  }

  discovered.sort((a, b) => a.path.localeCompare(b.path));

  const totalFound = discovered.length;
  const components = discovered.slice(0, cap);

  return {
    components,
    totalFound,
    capped: totalFound > components.length,
    skipped,
  };
}

/**
 * Expands a repo-level (`path === ''`) scout candidate into individual sub-component
 * candidates by inspecting the repository's Git tree.
 */
export async function expandRepoCandidate(
  candidate,
  { github, maxPerRepo = DEFAULT_MAX_SUBCOMPONENTS_PER_REPO } = {}
) {
  const sourceKind = candidate?.sourceKind ?? candidate?.source?.kind ?? 'git';
  const rawRepo = candidate?.repo ?? candidate?.source?.repo ?? '';
  const rawPath = candidate?.path ?? candidate?.source?.path ?? '';

  if (sourceKind === 'remote-mcp') {
    return { expanded: [candidate], skipped: [] };
  }

  if (typeof rawPath === 'string' && rawPath !== '') {
    if (!isSafeRelativePath(rawPath)) {
      return {
        expanded: [],
        skipped: [{ id: candidate?.id || rawPath, reason: 'Unsafe relative path' }],
      };
    }
    const normRepo = normalizeGitHubRepo(rawRepo);
    if (
      normRepo &&
      (isBlockedProprietarySource(normRepo, rawPath) ||
        isParentOfBlockedProprietarySource(normRepo, rawPath))
    ) {
      return {
        expanded: [],
        skipped: [{ id: candidate?.id || rawPath, reason: 'Blocked proprietary source path' }],
      };
    }
    return { expanded: [candidate], skipped: [] };
  }

  const normRepo = normalizeGitHubRepo(rawRepo);
  if (!normRepo) {
    return {
      expanded: [],
      skipped: [{ id: candidate?.id || String(rawRepo || 'unknown'), reason: 'Invalid GitHub repository reference' }],
    };
  }

  if (
    isBlockedProprietarySource(normRepo, '') ||
    isParentOfBlockedProprietarySource(normRepo, '')
  ) {
    return {
      expanded: [],
      skipped: [{ id: candidate?.id || normRepo, reason: 'Blocked proprietary source repository' }],
    };
  }

  let head = null;
  let commit = candidate?.commit ?? candidate?.source?.commit ?? null;
  try {
    if (!commit) {
      head = await github.getHeadCommit(normRepo);
      commit = head?.sha ?? null;
    }
    if (!commit) {
      return {
        expanded: [],
        skipped: [{ id: candidate?.id || normRepo, reason: 'Unable to resolve HEAD commit SHA' }],
      };
    }
    const tree = await github.listRepoTree(normRepo, commit);
    const { components, totalFound, capped, skipped } = extractSubcomponentsFromTree(
      tree?.entries ?? [],
      { repo: normRepo, maxPerRepo }
    );

    if (components.length === 0) {
      return {
        expanded: [],
        skipped: [
          ...skipped,
          {
            id: candidate?.id || normRepo,
            reason: 'No SKILL.md, plugin.json, or server.json components found in repository tree',
          },
        ],
      };
    }

    const repoSlug = toSlug(normRepo.split('/')[1] || candidate?.id || 'ability');
    const expanded = components.map((comp) => {
      const isRoot = comp.path === '';
      let derivedId = isRoot
        ? toSlug(candidate?.id || repoSlug)
        : toSlug(path.posix.basename(comp.path));
      if (!derivedId || derivedId.length < 3) {
        derivedId = toSlug(comp.path.replace(/\//g, '-')) || repoSlug || 'ability';
      }

      const displayName = isRoot
        ? String(candidate?.displayName || toDisplayName(derivedId)).trim().slice(0, 48)
        : toDisplayName(derivedId);

      const fallbackTagline = isRoot
        ? `Open-source ${comp.type} from ${normRepo}.`
        : `Discovered ${comp.type} (${comp.path}) from ${normRepo}.`;
      const rawTagline = isRoot && candidate?.tagline ? candidate.tagline : fallbackTagline;
      const tagline = String(rawTagline).trim().slice(0, 120);

      const discoveredVia = Array.isArray(candidate?.discoveredVia)
        ? [...candidate.discoveredVia]
        : candidate?.discoverySource
          ? [candidate.discoverySource]
          : [];

      return {
        id: derivedId,
        type: comp.type,
        sourceKind: 'git',
        repo: normRepo,
        repoId: candidate?.repoId ?? head?.repoId ?? null,
        path: comp.path,
        commit,
        license: candidate?.license ?? head?.license ?? null,
        trustTier: 'B',
        sourceTier: candidate?.sourceTier,
        stars: candidate?.stars ?? head?.stars ?? 0,
        velocity7d: candidate?.velocity7d ?? 0,
        qualityScore: candidate?.qualityScore ?? 0,
        discoverySource: candidate?.discoverySource,
        discoveredVia,
        displayName,
        tagline,
      };
    });

    return { expanded, skipped, totalFound, capped };
  } catch (err) {
    return {
      expanded: [],
      skipped: [{ id: candidate?.id || normRepo, reason: `Tree expansion failed: ${err.message}` }],
    };
  }
}
