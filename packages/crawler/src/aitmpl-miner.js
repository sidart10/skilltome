import {
  isBlockedProprietarySource,
  isParentOfBlockedProprietarySource,
} from '@skilltome/schema';
import { SOURCE_TIER_RANKS } from './dedup.js';

const MIRROR_REPO = 'davila7/claude-code-templates';
const GITHUB_URL_RE =
  /^https:\/\/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/(?!\.{1,2}(?:[/?#.]|$))([A-Za-z0-9._-]+?)(?:\.git)?(?:\/(?:tree|blob)\/[^/]+\/(.+))?(?:\/)?$/i;
const STALE_PROPRIETARY_RE = /(?:^|\/)(?:document-skills|docx|pdf|pptx|xlsx|doc-coauthoring)(?:\/|$)/i;

function toSlug(raw) {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
}

function normRelPath(raw) {
  return String(raw ?? '')
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/^\/+|\/+$/g, '')
    .replace(/\/+/g, '/');
}

/**
 * Upstream-lead miner for `aitmpl.com` / `davila7/claude-code-templates`.
 *
 * Strictly harvests ONLY plugins and skills that explicitly link to a canonical
 * upstream GitHub repository. Never points to `davila7/claude-code-templates`,
 * never imports unlinked/unlicensed entries, and skips all proprietary document-skill paths.
 */
export function mineAitmplUpstreamLeads(catalogJson) {
  const candidates = [];
  const skipped = [];

  const buckets = [
    { key: 'plugins', type: 'plugin' },
    { key: 'skills', type: 'skill' },
  ];

  for (const { key, type } of buckets) {
    const entries = Array.isArray(catalogJson?.[key]) ? catalogJson[key] : [];
    for (const entry of entries) {
      const name = String(entry?.name || entry?.id || '').trim();
      const id = toSlug(name);
      const rawPath = String(entry?.path || '');

      if (STALE_PROPRIETARY_RE.test(rawPath) || STALE_PROPRIETARY_RE.test(name)) {
        skipped.push({ id: id || name || 'unknown', reason: 'Blocked proprietary document-skill path' });
        continue;
      }

      const rawUpstream =
        entry?.githubUrl ||
        entry?.upstreamUrl ||
        entry?.repository?.url ||
        entry?.sourceUrl ||
        '';
      if (typeof rawUpstream !== 'string' || !rawUpstream.trim()) {
        skipped.push({ id: id || name || 'unknown', reason: 'No explicit upstream GitHub URL (unlinked/unlicensed)' });
        continue;
      }

      const match = rawUpstream.trim().match(GITHUB_URL_RE);
      if (!match) {
        skipped.push({ id: id || name || 'unknown', reason: 'Upstream URL is not a canonical GitHub repo link' });
        continue;
      }

      const repo = `${match[1]}/${match[2]}`;
      if (repo.toLowerCase() === MIRROR_REPO) {
        skipped.push({ id: id || name || 'unknown', reason: 'Refusing mirror repo as canonical source' });
        continue;
      }

      const relPath = normRelPath(match[3] || '');
      if (
        isBlockedProprietarySource(repo, relPath) ||
        isParentOfBlockedProprietarySource(repo, relPath)
      ) {
        skipped.push({ id: id || name || 'unknown', reason: 'Blocked proprietary source path' });
        continue;
      }

      if (!id || id.length < 3) {
        skipped.push({ id: name || 'unknown', reason: 'Invalid slug' });
        continue;
      }

      candidates.push({
        id,
        type,
        sourceKind: 'git',
        repo,
        path: relPath,
        license: null,
        trustTier: 'B',
        sourceTier: SOURCE_TIER_RANKS.THIRD_PARTY_AGGREGATOR,
        requiresSpdxVerification: true,
        discoverySource: 'aitmpl-lead',
        discoveredVia: ['aitmpl-lead'],
        displayName: entry?.displayName || name,
        tagline: String(entry?.description || `Upstream ${type} lead discovered via aitmpl.`).trim().slice(0, 120),
      });
    }
  }

  return { candidates, skipped };
}
