import {
  isAllowedLicense,
  isBlockedProprietarySource,
  isParentOfBlockedProprietarySource,
  normalizeGitHubRepo,
  parseSafeHttpsUrl,
} from '@skilltome/schema';
import { SOURCE_TIER_RANKS } from './dedup.js';

export const SKILLSMP_DAILY_CAP = 50;
export const TIER_B_BATCH_CAP = 15;

export const EXCLUDED_DISCOVERY_HOSTS = Object.freeze([
  'smithery.ai',
  'glama.ai',
  'skills.sh',
  'reddit.com',
  'old.reddit.com',
  'oauth.reddit.com',
  'api.twitter.com',
  'twitter.com',
  'api.x.com',
  'x.com',
  'clawhub.ai',
]);

const RESERVED_GITHUB_OWNERS = new Set([
  'sponsors',
  'orgs',
  'topics',
  'settings',
  'features',
  'marketplace',
  'explore',
  'about',
  'pricing',
  'collections',
  'events',
  'notifications',
  'login',
  'signup',
  'search',
]);

const GITHUB_URL_GLOBAL_RE =
  /https:\/\/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]+)/gi;

function toSlug(raw) {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
}

/**
 * Validates that a scout URL is a safe public HTTPS URL (no loopback/private IPs,
 * no HTTP/file schemes, no credentials) and not on the excluded discovery host blocklist.
 */
export function assertAllowedScoutUrl(rawUrl) {
  const parsed = parseSafeHttpsUrl(rawUrl);
  if (!parsed) {
    throw new Error(`Scout URL "${String(rawUrl)}" must be a safe public HTTPS URL.`);
  }
  const host = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  for (const blocked of EXCLUDED_DISCOVERY_HOSTS) {
    if (host === blocked || host.endsWith(`.${blocked}`)) {
      throw new Error(`Discovery source "${host}" is explicitly excluded by policy.`);
    }
  }
  return parsed;
}

/**
 * Enforces viral admission thresholds for GitHub repositories:
 *  - Permissive SPDX license
 *  - Pushed within last 90 days
 *  - Either `>= 50` stars OR (`< 30` days old AND `>= 25` stars gained in 7d)
 */
export function passesGitHubViralThreshold({
  stars = 0,
  starsGained7d = 0,
  createdAt = null,
  pushedAt = null,
  license = null,
  nowMs = Date.now(),
} = {}) {
  if (!isAllowedLicense(license)) return false;

  const pushedMs = pushedAt ? Date.parse(pushedAt) : NaN;
  if (!Number.isFinite(pushedMs)) return false;
  const daysSincePush = (nowMs - pushedMs) / (86_400 * 1000);
  if (daysSincePush > 90) return false;

  if (Number(stars) >= 50) return true;

  const createdMs = createdAt ? Date.parse(createdAt) : NaN;
  if (Number.isFinite(createdMs)) {
    const ageDays = (nowMs - createdMs) / (86_400 * 1000);
    if (ageDays < 30 && Number(starsGained7d) >= 25) return true;
  }

  return false;
}

export function extractGitHubReposFromText(text) {
  const found = [];
  const seenLower = new Set();
  for (const match of String(text || '').matchAll(GITHUB_URL_GLOBAL_RE)) {
    const owner = match[1];
    const name = match[2].replace(/[).,;:!?'"`]+$/, '').replace(/\.git$/i, '');
    if (!owner || !name) continue;
    if (RESERVED_GITHUB_OWNERS.has(owner.toLowerCase())) continue;
    const normalized = normalizeGitHubRepo(`${owner}/${name}`);
    if (!normalized) continue;
    const lower = normalized.toLowerCase();
    if (seenLower.has(lower)) continue;
    seenLower.add(lower);
    found.push(normalized);
  }
  return found;
}

export function createMemoryQuotaStore() {
  const counts = new Map();
  return {
    async getCount(key) {
      return counts.get(key) ?? 0;
    },
    async increment(key, amount = 1) {
      const next = (counts.get(key) ?? 0) + amount;
      counts.set(key, next);
      return next;
    },
    async tryConsume(key, cap, amount = 1) {
      const current = counts.get(key) ?? 0;
      if (!Number.isFinite(cap) || cap <= 0 || current + amount > cap) {
        return { allowed: false, count: current };
      }
      const next = current + amount;
      counts.set(key, next);
      return { allowed: true, count: next };
    },
  };
}

function utcDayKey(nowMs = Date.now()) {
  return new Date(nowMs).toISOString().slice(0, 10);
}

/**
 * Sharded GitHub Search API scout (includes `topic:gemini-cli-extension`).
 */
export async function scoutGitHubViral({
  fetchImpl = globalThis.fetch,
  token = '',
  queries = [
    'topic:gemini-cli-extension',
    'topic:agent-skills',
    'topic:mcp-server',
  ],
  nowMs = Date.now(),
  velocityByRepoId = new Map(),
} = {}) {
  const candidates = [];
  const skipped = [];
  const seen = new Set();
  const pushedCutoff = new Date(nowMs - 90 * 86_400 * 1000).toISOString().slice(0, 10);

  for (const rawQuery of queries) {
    const q = /\bpushed:/.test(rawQuery) ? rawQuery : `${rawQuery} pushed:>=${pushedCutoff}`;
    const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=updated&per_page=30`;
    assertAllowedScoutUrl(url);
    const headers = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'skilltome-viral-scout/1.0',
    };
    if (token) headers.Authorization = `Bearer ${token}`;

    const res = await fetchImpl(url, {
      redirect: 'error',
      headers,
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      skipped.push({ id: rawQuery, reason: `GitHub Search HTTP ${res.status}` });
      continue;
    }
    const payload = await res.json();
    for (const item of Array.isArray(payload?.items) ? payload.items : []) {
      const repo = normalizeGitHubRepo(item?.full_name);
      if (!repo || seen.has(repo.toLowerCase())) continue;
      seen.add(repo.toLowerCase());

      if (isBlockedProprietarySource(repo, '') || isParentOfBlockedProprietarySource(repo, '')) {
        skipped.push({ id: repo, reason: 'Blocked proprietary source repository' });
        continue;
      }

      const license = item?.license?.spdx_id ?? null;
      const starsGained7d = velocityByRepoId.get(item.id) ?? 0;
      const eligible = passesGitHubViralThreshold({
        stars: item.stargazers_count,
        starsGained7d,
        createdAt: item.created_at,
        pushedAt: item.pushed_at,
        license,
        nowMs,
      });
      if (!eligible) {
        skipped.push({ id: repo, reason: 'Did not meet viral star/recency/license threshold' });
        continue;
      }

      const id = toSlug(item.name || repo.split('/')[1]);
      if (!id || id.length < 3) continue;

      candidates.push({
        id,
        type: rawQuery.includes('mcp') ? 'mcp' : 'skill',
        sourceKind: 'git',
        repo,
        repoId: item.id,
        path: '',
        license,
        trustTier: 'B',
        sourceTier: SOURCE_TIER_RANKS.INDEPENDENT_COMMUNITY_OSS,
        stars: Math.max(0, Number(item.stargazers_count) || 0),
        velocity7d: Math.max(0, Number(starsGained7d) || 0),
        qualityScore: 0,
        discoverySource: `github-search:${rawQuery}`,
        discoveredVia: [`github-search:${rawQuery}`],
        displayName: String(item.name || id).slice(0, 48),
        tagline: String(item.description || `Trending open-source repo (${repo}).`).trim().slice(0, 120),
      });
    }
  }

  return { candidates, skipped };
}

/**
 * Hacker News Algolia scout (`points >= 30` linking a permissive GitHub repo).
 */
export async function scoutHnAlgolia({
  fetchImpl = globalThis.fetch,
  query = 'mcp OR "claude skill" OR "agent skill" OR "grokbot"',
  minPoints = 30,
  resolveRepo = async () => null,
} = {}) {
  const url = `https://hn.algolia.com/api/v1/search_by_date?tags=story&query=${encodeURIComponent(query)}&hitsPerPage=30`;
  assertAllowedScoutUrl(url);
  const res = await fetchImpl(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    throw new Error(`HN Algolia returned HTTP ${res.status}`);
  }
  const payload = await res.json();
  const candidates = [];
  const skipped = [];
  const seen = new Set();

  for (const hit of Array.isArray(payload?.hits) ? payload.hits : []) {
    const points = Number(hit?.points || 0);
    if (points < minPoints) {
      skipped.push({ id: String(hit?.objectID || 'hn'), reason: `Points ${points} < ${minPoints}` });
      continue;
    }
    const repos = extractGitHubReposFromText(`${hit?.url || ''} ${hit?.story_text || ''}`);
    for (const repo of repos) {
      if (seen.has(repo.toLowerCase())) continue;
      seen.add(repo.toLowerCase());

      if (isBlockedProprietarySource(repo, '') || isParentOfBlockedProprietarySource(repo, '')) {
        skipped.push({ id: repo, reason: 'Blocked proprietary source repository' });
        continue;
      }

      let info;
      try {
        info = await resolveRepo(repo);
      } catch (err) {
        skipped.push({ id: repo, reason: `Repo resolution failed: ${err.message}` });
        continue;
      }
      if (!info || !isAllowedLicense(info.license)) {
        skipped.push({ id: repo, reason: `Missing/non-permissive license (${info?.license ?? 'none'})` });
        continue;
      }
      const id = toSlug(repo.split('/')[1]);
      if (!id || id.length < 3) {
        skipped.push({ id: repo, reason: 'Derived slug shorter than 3 chars' });
        continue;
      }

      candidates.push({
        id,
        type: 'skill',
        sourceKind: 'git',
        repo,
        repoId: info.repoId ?? null,
        path: '',
        license: info.license,
        trustTier: 'B',
        sourceTier: SOURCE_TIER_RANKS.INDEPENDENT_COMMUNITY_OSS,
        stars: Math.max(0, Number(info.stars) || 0),
        velocity7d: Math.max(0, points),
        qualityScore: 0,
        discoverySource: 'hn-algolia',
        discoveredVia: ['hn-algolia'],
        displayName: String(info.name || repo.split('/')[1]).slice(0, 48),
        tagline: String(info.description || hit.title || `Featured on Hacker News (${repo}).`).trim().slice(0, 120),
      });
    }
  }

  return { candidates, skipped };
}

/**
 * Bluesky scout (`getAuthorFeed` public or authenticated `searchPosts`).
 * Requires resolved permissive GitHub repos with `>= 25` stars.
 */
export async function scoutBluesky({
  fetchImpl = globalThis.fetch,
  handles = [],
  searchQuery = null,
  authToken = '',
  minStars = 25,
  resolveRepo = async () => null,
} = {}) {
  const candidates = [];
  const skipped = [];
  const seen = new Set();

  const urls = [];
  for (const handle of handles) {
    urls.push({
      url: `https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(handle)}&limit=25`,
      auth: false,
      label: `bluesky:${handle}`,
    });
  }
  if (searchQuery && authToken) {
    urls.push({
      url: `https://bsky.social/xrpc/app.bsky.feed.searchPosts?q=${encodeURIComponent(searchQuery)}&limit=25`,
      auth: true,
      label: 'bluesky:search',
    });
  }

  for (const reqInfo of urls) {
    assertAllowedScoutUrl(reqInfo.url);
    const headers = { Accept: 'application/json' };
    if (reqInfo.auth && authToken) headers.Authorization = `Bearer ${authToken}`;
    const res = await fetchImpl(reqInfo.url, {
      redirect: 'error',
      headers,
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      skipped.push({ id: reqInfo.label, reason: `Bluesky HTTP ${res.status}` });
      continue;
    }
    const payload = await res.json();
    const posts = Array.isArray(payload?.feed)
      ? payload.feed.map((f) => f?.post).filter(Boolean)
      : Array.isArray(payload?.posts)
        ? payload.posts
        : [];

    for (const post of posts) {
      const text = `${post?.record?.text || ''} ${post?.embed?.external?.uri || ''} ${JSON.stringify(post?.record?.facets || [])}`;
      for (const repo of extractGitHubReposFromText(text)) {
        if (seen.has(repo.toLowerCase())) continue;
        seen.add(repo.toLowerCase());

        if (isBlockedProprietarySource(repo, '') || isParentOfBlockedProprietarySource(repo, '')) {
          skipped.push({ id: repo, reason: 'Blocked proprietary source repository' });
          continue;
        }

        let info;
        try {
          info = await resolveRepo(repo);
        } catch (err) {
          skipped.push({ id: repo, reason: `Repo resolution failed: ${err.message}` });
          continue;
        }
        if (!info || !isAllowedLicense(info.license) || Number(info.stars || 0) < minStars) {
          skipped.push({
            id: repo,
            reason: `Below threshold or non-permissive (${info?.stars ?? 0}★, ${info?.license ?? 'none'})`,
          });
          continue;
        }
        const id = toSlug(repo.split('/')[1]);
        if (!id || id.length < 3) {
          skipped.push({ id: repo, reason: 'Derived slug shorter than 3 chars' });
          continue;
        }

        candidates.push({
          id,
          type: 'skill',
          sourceKind: 'git',
          repo,
          repoId: info.repoId ?? null,
          path: '',
          license: info.license,
          trustTier: 'B',
          sourceTier: SOURCE_TIER_RANKS.INDEPENDENT_COMMUNITY_OSS,
          stars: Math.max(0, Number(info.stars) || 0),
          velocity7d: Math.max(0, Number(info.velocity7d) || 0),
          qualityScore: 0,
          discoverySource: reqInfo.label,
          discoveredVia: [reqInfo.label],
          displayName: String(info.name || repo.split('/')[1]).slice(0, 48),
          tagline: String(info.description || `Discovered on Bluesky (${repo}).`).trim().slice(0, 120),
        });
      }
    }
  }

  return { candidates, skipped };
}

/**
 * Low-volume `skillsmp.com` scout capped strictly at `<= 50` anonymous calls/day.
 * Once the daily quota is reached, returns `{ quotaExhausted: true }` without making HTTP calls.
 */
export async function scoutSkillsMp({
  fetchImpl = globalThis.fetch,
  quotaStore = createMemoryQuotaStore(),
  dailyCap = SKILLSMP_DAILY_CAP,
  minStars = 25,
  queries = ['mcp', 'automation'],
  baseUrl = 'https://skillsmp.com/api/skills',
  resolveRepo = async () => null,
  nowMs = Date.now(),
} = {}) {
  const parsedCap = Number(dailyCap);
  const cap = Number.isFinite(parsedCap)
    ? Math.max(0, Math.min(SKILLSMP_DAILY_CAP, Math.floor(parsedCap)))
    : SKILLSMP_DAILY_CAP;
  const quotaKey = `skillsmp:${utcDayKey(nowMs)}`;
  const candidates = [];
  const skipped = [];
  const seen = new Set();
  let quotaExhausted = false;

  if (cap === 0) {
    return { candidates, skipped, quotaExhausted: true };
  }

  for (const q of queries) {
    let allowed = false;
    let used = 0;
    if (typeof quotaStore.tryConsume === 'function') {
      const consumed = await quotaStore.tryConsume(quotaKey, cap, 1);
      allowed = consumed.allowed;
      used = consumed.count;
    } else {
      used = await quotaStore.getCount(quotaKey);
      if (used < cap) {
        used = await quotaStore.increment(quotaKey, 1);
        allowed = true;
      }
    }
    if (!allowed) {
      quotaExhausted = true;
      skipped.push({ id: q, reason: `skillsmp.com daily cap reached (${used}/${cap})` });
      break;
    }

    const url = `${baseUrl.replace(/\/$/, '')}?q=${encodeURIComponent(q)}`;
    assertAllowedScoutUrl(url);

    const res = await fetchImpl(url, {
      redirect: 'error',
      headers: { Accept: 'application/json', 'User-Agent': 'skilltome-viral-scout/1.0' },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      skipped.push({ id: q, reason: `skillsmp.com HTTP ${res.status}` });
      continue;
    }
    const payload = await res.json();
    const rows = Array.isArray(payload?.skills)
      ? payload.skills
      : Array.isArray(payload?.items)
        ? payload.items
        : [];
    for (const row of rows) {
      const extracted = extractGitHubReposFromText(`${row?.githubUrl || ''} ${row?.url || ''} ${row?.repo || ''}`);
      const bareRepo = typeof row?.repo === 'string' ? normalizeGitHubRepo(row.repo) : null;
      const repos = bareRepo && !extracted.some((r) => r.toLowerCase() === bareRepo.toLowerCase())
        ? [bareRepo, ...extracted]
        : extracted;

      for (const repo of repos) {
        if (seen.has(repo.toLowerCase())) continue;
        seen.add(repo.toLowerCase());

        if (isBlockedProprietarySource(repo, '') || isParentOfBlockedProprietarySource(repo, '')) {
          skipped.push({ id: repo, reason: 'Blocked proprietary source repository' });
          continue;
        }

        let info;
        try {
          info = await resolveRepo(repo);
        } catch (err) {
          skipped.push({ id: repo, reason: `Repo resolution failed: ${err.message}` });
          continue;
        }
        if (!info || !isAllowedLicense(info.license) || Number(info.stars || 0) < minStars) {
          skipped.push({
            id: repo,
            reason: `Below threshold or non-permissive (${info?.stars ?? 0}★, ${info?.license ?? 'none'})`,
          });
          continue;
        }
        const id = toSlug(repo.split('/')[1]);
        if (!id || id.length < 3) {
          skipped.push({ id: repo, reason: 'Derived slug shorter than 3 chars' });
          continue;
        }

        candidates.push({
          id,
          type: 'skill',
          sourceKind: 'git',
          repo,
          repoId: info.repoId ?? null,
          path: '',
          license: info.license,
          trustTier: 'B',
          sourceTier: SOURCE_TIER_RANKS.THIRD_PARTY_AGGREGATOR,
          stars: Math.max(0, Number(info.stars) || 0),
          velocity7d: Math.max(0, Number(info.velocity7d) || 0),
          qualityScore: Number(row?.qualityScore || 0),
          discoverySource: 'skillsmp',
          discoveredVia: ['skillsmp'],
          displayName: String(info.name || repo.split('/')[1]).slice(0, 48),
          tagline: String(info.description || row?.description || `Community skill (${repo}).`).trim().slice(0, 120),
        });
      }
    }
  }

  return { candidates, skipped, quotaExhausted };
}

/**
 * Ranks Tier B candidates deterministically by velocity + quality score and caps batch size at `<= 15`.
 */
export function selectTierBBatch(candidates = [], { maxItems = TIER_B_BATCH_CAP } = {}) {
  const parsedMax = Number(maxItems);
  const cap = Number.isFinite(parsedMax)
    ? Math.max(0, Math.min(TIER_B_BATCH_CAP, Math.floor(parsedMax)))
    : TIER_B_BATCH_CAP;
  if (cap === 0) return [];

  const scored = candidates.map((c) => {
    const velocity = Math.max(0, Number(c.velocity7d) || 0);
    const stars = Math.max(0, Number(c.stars) || 0);
    const quality = Number(c.qualityScore || c.craftScore || 0);
    const score = velocity * 3 + Math.log10(stars + 1) * 15 + quality;
    return { candidate: c, score };
  });
  scored.sort(
    (a, b) =>
      b.score - a.score || String(a.candidate.id || '').localeCompare(String(b.candidate.id || ''))
  );
  return scored.slice(0, cap).map((s) => s.candidate);
}
