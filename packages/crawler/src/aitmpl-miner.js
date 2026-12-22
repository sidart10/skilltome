import {
  isBlockedProprietarySource,
  isParentOfBlockedProprietarySource,
  isSafeRelativePath,
  normalizeGitHubRepo,
} from '@skilltome/schema';
import { SOURCE_TIER_RANKS } from './dedup.js';

const MIRROR_REPO = 'davila7/claude-code-templates';
const GITHUB_URL_RE =
  /^https:\/\/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]+?)(?:\.git)?(?:\/(?:tree|blob)\/([^/]+)\/(.+))?(?:\/)?$/i;
const SHA40_RE = /^[0-9a-f]{40}$/i;
const PERCENT_ENC_RE = /%[0-9a-f]{2}/i;
const STALE_PROPRIETARY_RE =
  /(?:^|\/)(?:document-skills|document-processing|(?:docx|pdf|pptx|xlsx|doc-coauthoring)(?:-(?:official|anthropic))?)(?:\/|$)/i;

function toSlug(raw) {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
}

function sanitizeRelPath(raw) {
  if (!raw) return '';
  if (PERCENT_ENC_RE.test(raw)) return null;
  const trimmed = String(raw)
    .trim()
    .replace(/\\/g, '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/^\/+|\/+$/g, '');
  if (!trimmed || trimmed === '.') return '';
  if (!isSafeRelativePath(trimmed)) return null;
  return trimmed;
}

/**
 * Upstream-lead miner for `aitmpl.com` / `davila7/claude-code-templates`.
 * Strictly harvests ONLY plugins and skills explicitly linking to canonical
 * upstream GitHub repositories.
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
      const displayName = String(entry?.displayName || name || '').trim().slice(0, 48);
      const id = toSlug(name);
      const rawPath = String(entry?.path || '');

      if (
        STALE_PROPRIETARY_RE.test(rawPath) ||
        STALE_PROPRIETARY_RE.test(name) ||
        STALE_PROPRIETARY_RE.test(displayName)
      ) {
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

      const repo = normalizeGitHubRepo(`${match[1]}/${match[2]}`);
      if (!repo) {
        skipped.push({ id: id || name || 'unknown', reason: 'Invalid GitHub repo slug' });
        continue;
      }
      if (repo.toLowerCase() === MIRROR_REPO) {
        skipped.push({ id: id || name || 'unknown', reason: 'Refusing mirror repo as canonical source' });
        continue;
      }

      const relPath = sanitizeRelPath(match[4] || '');
      if (relPath === null) {
        skipped.push({ id: id || name || 'unknown', reason: 'Unsafe or percent-encoded upstream path' });
        continue;
      }

      if (
        STALE_PROPRIETARY_RE.test(relPath) ||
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

      const commit = match[3] && SHA40_RE.test(match[3]) ? match[3].toLowerCase() : null;
      candidates.push({
        id,
        type,
        sourceKind: 'git',
        repo,
        path: relPath,
        ...(commit ? { commit } : {}),
        license: null,
        trustTier: 'B',
        sourceTier: SOURCE_TIER_RANKS.THIRD_PARTY_AGGREGATOR,
        requiresSpdxVerification: true,
        discoverySource: 'aitmpl-lead',
        discoveredVia: ['aitmpl-lead'],
        displayName: displayName || id,
        tagline: String(entry?.description || `Upstream ${type} lead discovered via aitmpl.`).trim().slice(0, 120),
      });
    }
  }

  return { candidates, skipped };
}
