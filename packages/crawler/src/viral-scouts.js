import { isAllowedLicense } from '@skilltome/schema';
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
  'api.x.com',
  'x.com',
  'clawhub.ai',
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
 * Throws if a scout attempts to call any excluded discovery source
 * (Smithery, Glama, skills.sh/api, Reddit, X API, ClawHub).
 */
export function assertAllowedScoutUrl(rawUrl) {
  const parsed = new URL(String(rawUrl));
  const host = parsed.hostname.toLowerCase();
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
  const found = new Set();
  for (const match of String(text || '').matchAll(GITHUB_URL_GLOBAL_RE)) {
    const owner = match[1];
    const name = match[2].replace(/\.git$/i, '').replace(/[).,;:!?]+$/, '');
    if (owner && name) found.add(`${owner}/${name}`);
  }
  return Array.from(found);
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

  for (const q of queries) {
    const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=updated&per_page=30`;
    assertAllowedScoutUrl(url);
    const headers = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'skilltome-viral-scout/1.0',
    };
    if (token) headers.Authorization = `Bearer ${token}`;

    const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) {
      skipped.push({ id: q, reason: `GitHub Search HTTP ${res.status}` });
      continue;
    }
    const payload = await res.json();
    for (const item of Array.isArray(payload?.items) ? payload.items : []) {
      const repo = item?.full_name;
      if (!repo || seen.has(repo.toLowerCase())) continue;
      seen.add(repo.toLowerCase());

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
        type: q.includes('mcp') ? 'mcp' : 'skill',
        sourceKind: 'git',
        repo,
        repoId: item.id,
        path: '',
        license,
        trustTier: 'B',
        sourceTier: SOURCE_TIER_RANKS.INDEPENDENT_COMMUNITY_OSS,
        stars: Number(item.stargazers_count || 0),
        velocity7d: Number(starsGained7d || 0),
        qualityScore: 0,
        discoverySource: `github-search:${q}`,
        discoveredVia: [`github-search:${q}`],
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
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(20_000) });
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
      const info = await resolveRepo(repo);
      if (!info || !isAllowedLicense(info.license)) {
        skipped.push({ id: repo, reason: `Missing/non-permissive license (${info?.license ?? 'none'})` });
        continue;
      }
      candidates.push({
        id: toSlug(repo.split('/')[1]),
        type: 'skill',
        sourceKind: 'git',
        repo,
        repoId: info.repoId ?? null,
        path: '',
        license: info.license,
        trustTier: 'B',
        sourceTier: SOURCE_TIER_RANKS.INDEPENDENT_COMMUNITY_OSS,
        stars: Number(info.stars || 0),
        velocity7d: points,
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
    const res = await fetchImpl(reqInfo.url, { headers, signal: AbortSignal.timeout(20_000) });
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
      const text = `${post?.record?.text || ''} ${JSON.stringify(post?.record?.facets || [])}`;
      for (const repo of extractGitHubReposFromText(text)) {
        if (seen.has(repo.toLowerCase())) continue;
        seen.add(repo.toLowerCase());
        const info = await resolveRepo(repo);
        if (!info || !isAllowedLicense(info.license) || Number(info.stars || 0) < minStars) {
          skipped.push({ id: repo, reason: `Below threshold or non-permissive (${info?.stars ?? 0}★, ${info?.license ?? 'none'})` });
          continue;
        }
        candidates.push({
          id: toSlug(repo.split('/')[1]),
          type: 'skill',
          sourceKind: 'git',
          repo,
          repoId: info.repoId ?? null,
          path: '',
          license: info.license,
          trustTier: 'B',
          sourceTier: SOURCE_TIER_RANKS.INDEPENDENT_COMMUNITY_OSS,
          stars: Number(info.stars || 0),
          velocity7d: Number(info.velocity7d || 0),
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
  const cap = Math.min(SKILLSMP_DAILY_CAP, Math.max(1, Number(dailyCap) || SKILLSMP_DAILY_CAP));
  const quotaKey = `skillsmp:${utcDayKey(nowMs)}`;
  const candidates = [];
  const skipped = [];
  const seen = new Set();
  let quotaExhausted = false;

  for (const q of queries) {
    const used = await quotaStore.getCount(quotaKey);
    if (used >= cap) {
      quotaExhausted = true;
      skipped.push({ id: q, reason: `skillsmp.com daily cap reached (${used}/${cap})` });
      break;
    }

    const url = `${baseUrl.replace(/\/$/, '')}?q=${encodeURIComponent(q)}`;
    assertAllowedScoutUrl(url);
    await quotaStore.increment(quotaKey, 1);

    const res = await fetchImpl(url, {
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
      const repos = extractGitHubReposFromText(`${row?.githubUrl || ''} ${row?.url || ''} ${row?.repo || ''}`);
      for (const repo of repos) {
        if (seen.has(repo.toLowerCase())) continue;
        seen.add(repo.toLowerCase());
        const info = await resolveRepo(repo);
        if (!info || !isAllowedLicense(info.license) || Number(info.stars || 0) < minStars) {
          skipped.push({ id: repo, reason: `Below threshold or non-permissive (${info?.stars ?? 0}★, ${info?.license ?? 'none'})` });
          continue;
        }
        candidates.push({
          id: toSlug(repo.split('/')[1]),
          type: 'skill',
          sourceKind: 'git',
          repo,
          repoId: info.repoId ?? null,
          path: '',
          license: info.license,
          trustTier: 'B',
          sourceTier: SOURCE_TIER_RANKS.THIRD_PARTY_AGGREGATOR,
          stars: Number(info.stars || 0),
          velocity7d: Number(info.velocity7d || 0),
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
  const cap = Math.max(1, Math.min(TIER_B_BATCH_CAP, Number(maxItems) || TIER_B_BATCH_CAP));
  const scored = candidates.map((c) => {
    const velocity = Number(c.velocity7d || 0);
    const stars = Number(c.stars || 0);
    const quality = Number(c.qualityScore || c.craftScore || 0);
    const score = velocity * 3 + Math.log10(stars + 1) * 15 + quality;
    return { candidate: c, score };
  });
  scored.sort((a, b) => b.score - a.score || String(a.candidate.id || '').localeCompare(String(b.candidate.id || '')));
  return scored.slice(0, cap).map((s) => s.candidate);
}
