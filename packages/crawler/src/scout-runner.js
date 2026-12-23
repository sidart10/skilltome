import fs from 'node:fs';
import path from 'node:path';
import { normalizeGitHubRepo } from '@skilltome/schema';
import * as connectors from './connectors.js';
import {
  SKILLSMP_DAILY_CAP,
  assertAllowedScoutUrl,
  createMemoryQuotaStore,
  scoutBluesky,
  scoutGitHubViral,
  scoutHnAlgolia,
  scoutSkillsMp,
} from './viral-scouts.js';

/**
 * Simple atomic JSON-backed quota store so daily caps (e.g. `skillsmp.com <= 50/day`)
 * persist safely across CLI runs. Fails closed if the state file is corrupt.
 */
export function createFileQuotaStore(filePath) {
  function readState() {
    if (!fs.existsSync(filePath)) {
      return { corrupt: false, counts: {} };
    }
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { corrupt: true, counts: {} };
      }
      const counts =
        parsed.counts && typeof parsed.counts === 'object' && !Array.isArray(parsed.counts)
          ? parsed.counts
          : {};
      return { corrupt: false, counts: { ...counts } };
    } catch {
      return { corrupt: true, counts: {} };
    }
  }

  function writeState(counts) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}.tmp`;
    fs.writeFileSync(
      tmpPath,
      JSON.stringify({ version: 1, counts }, null, 2) + '\n',
      'utf8'
    );
    fs.renameSync(tmpPath, filePath);
  }

  return {
    async getCount(key) {
      const state = readState();
      if (state.corrupt) return Number.POSITIVE_INFINITY;
      const val = Number(state.counts[key] ?? 0);
      return Number.isFinite(val) && val >= 0 ? val : 0;
    },
    async increment(key, amount = 1) {
      const state = readState();
      if (state.corrupt) {
        throw new Error(`Quota store file "${filePath}" is corrupt.`);
      }
      const current = Number(state.counts[key] ?? 0);
      const next = (Number.isFinite(current) ? current : 0) + amount;
      state.counts[key] = next;
      writeState(state.counts);
      return next;
    },
    async tryConsume(key, cap, amount = 1) {
      const state = readState();
      if (state.corrupt) {
        return { allowed: false, count: Number.isFinite(cap) ? cap : 0 };
      }
      const current = Number(state.counts[key] ?? 0);
      const safeCurrent = Number.isFinite(current) && current >= 0 ? current : 0;
      if (!Number.isFinite(cap) || cap <= 0 || !Number.isFinite(amount) || amount < 0 || safeCurrent + amount > cap) {
        return { allowed: false, count: safeCurrent };
      }
      const next = safeCurrent + amount;
      state.counts[key] = next;
      writeState(state.counts);
      return { allowed: true, count: next };
    },
  };
}

/**
 * Builds a `marketplaceFetcher` compatible with `runDiscovery`, fetching JSON
 * manifests via `github.getFileText` and dispatching to official marketplace connectors.
 */
export function createMarketplaceFetcher({ github } = {}) {
  return async function fetchMarketplaces(marketplaces = []) {
    const candidates = [];
    const skipped = [];
    const list = Array.isArray(marketplaces) ? marketplaces : [];

    for (const mkt of list) {
      const label = mkt?.id || mkt?.repo || 'marketplace';
      const normRepo = normalizeGitHubRepo(mkt?.repo);
      if (!normRepo) {
        skipped.push({ id: label, kind: 'marketplace', reason: 'Invalid marketplace GitHub repo' });
        continue;
      }

      try {
        const head = await github.getHeadCommit(normRepo);
        const commit = head?.sha ?? null;
        if (!commit) {
          skipped.push({ id: label, kind: 'marketplace', reason: 'Unable to resolve marketplace HEAD SHA' });
          continue;
        }
        const rootLicense = mkt.rootLicense || head?.license || null;
        const kind = String(mkt?.kind || '').trim();
        let parsed = null;

        if (kind === 'anthropic-marketplace') {
          const manifestPath = mkt.manifestPath || '.claude-plugin/marketplace.json';
          const text = await github.getFileText(normRepo, manifestPath, commit);
          parsed = connectors.parseAnthropicMarketplace(JSON.parse(text), {
            repo: normRepo,
            commit,
            rootLicense,
          });
        } else if (kind === 'google-skills-catalog') {
          let indexJson = null;
          let marketplaceJson = null;
          const fetchErrors = [];
          if (mkt.indexPath) {
            try {
              indexJson = JSON.parse(await github.getFileText(normRepo, mkt.indexPath, commit));
            } catch (err) {
              fetchErrors.push(`${mkt.indexPath}: ${err.message}`);
            }
          }
          if (mkt.manifestPath) {
            try {
              marketplaceJson = JSON.parse(await github.getFileText(normRepo, mkt.manifestPath, commit));
            } catch (err) {
              fetchErrors.push(`${mkt.manifestPath}: ${err.message}`);
            }
          }
          if (!indexJson && !marketplaceJson) {
            throw new Error(fetchErrors.join('; ') || 'No Google skills catalog files configured');
          }
          if (fetchErrors.length > 0) {
            skipped.push({ id: label, kind: 'marketplace', reason: fetchErrors.join('; ') });
          }
          parsed = connectors.parseGoogleSkillsCatalog({
            indexJson,
            marketplaceJson,
            repo: normRepo,
            commit,
            license: rootLicense,
          });
        } else if (kind === 'xai-marketplace') {
          const manifestPath = mkt.manifestPath || '.claude-plugin/marketplace.json';
          const text = await github.getFileText(normRepo, manifestPath, commit);
          parsed = connectors.parseXaiPluginMarketplace(JSON.parse(text), {
            repo: normRepo,
            commit,
            rootLicense,
          });
        } else if (
          (kind === 'openai-plugins-marketplace' || kind === 'openai-marketplace') &&
          typeof connectors.parseOpenAiPluginsMarketplace === 'function'
        ) {
          const manifestPath = mkt.manifestPath || '.claude-plugin/marketplace.json';
          const text = await github.getFileText(normRepo, manifestPath, commit);
          parsed = connectors.parseOpenAiPluginsMarketplace(JSON.parse(text), {
            repo: normRepo,
            commit,
            rootLicense,
          });
        } else {
          skipped.push({ id: label, kind: 'marketplace', reason: `Unsupported marketplace kind "${kind}"` });
          continue;
        }

        if (Array.isArray(parsed?.candidates)) {
          for (const cand of parsed.candidates) {
            const isSameRepo =
              typeof cand.repo === 'string' && cand.repo.toLowerCase() === normRepo.toLowerCase();
            candidates.push({
              ...cand,
              ...(isSameRepo && cand.repoId == null && head?.repoId ? { repoId: head.repoId } : {}),
              isExternalMarketplaceRef: !isSameRepo,
            });
          }
        }
        if (Array.isArray(parsed?.skipped)) {
          skipped.push(...parsed.skipped.map((s) => ({ ...s, kind: 'marketplace' })));
        }
      } catch (err) {
        skipped.push({ id: label, kind: 'marketplace', reason: err.message });
      }
    }

    return { candidates, skipped };
  };
}

/**
 * Builds a `viralScoutRunner` compatible with `runDiscovery`, coordinating
 * GitHub viral search, HN Algolia, Bluesky (when configured), and capped `skillsmp.com`.
 */
export function createViralScoutRunner({
  github,
  fetchImpl = globalThis.fetch,
  token = '',
  quotaStore = createMemoryQuotaStore(),
  nowMs = Date.now(),
} = {}) {
  const repoCache = new Map();

  async function resolveRepo(repo) {
    const norm = normalizeGitHubRepo(repo);
    if (!norm) return null;
    const key = norm.toLowerCase();
    if (!repoCache.has(key)) {
      const promise = Promise.resolve()
        .then(() => github.getHeadCommit(norm))
        .then((head) => {
          if (!head) return null;
          return {
            sha: head.sha ?? null,
            branch: head.branch ?? 'main',
            license: head.license ?? null,
            repoId: head.repoId ?? null,
            stars: Number(head.stars || 0),
            name: head.name || norm.split('/')[1],
            description: head.description || '',
            archived: Boolean(head.archived),
          };
        });
      repoCache.set(key, promise);
    }
    return repoCache.get(key);
  }

  return async function runViralScouts(viralConfig = {}) {
    const candidates = [];
    const skipped = [];
    const cfg = viralConfig && typeof viralConfig === 'object' ? viralConfig : {};
    const effectiveNowMs = typeof nowMs === 'function' ? nowMs() : nowMs;

    // 1. GitHub viral search
    const ghQueries = Array.isArray(cfg.githubQueries)
      ? cfg.githubQueries
      : ['topic:gemini-cli-extension', 'topic:agent-skills', 'topic:mcp-server'];
    if (cfg.githubEnabled !== false && ghQueries.length > 0) {
      try {
        const res = await scoutGitHubViral({
          fetchImpl,
          token,
          queries: ghQueries,
          nowMs: effectiveNowMs,
        });
        candidates.push(...res.candidates);
        skipped.push(...res.skipped.map((s) => ({ ...s, kind: 'viral-github' })));
      } catch (err) {
        skipped.push({ id: 'github-viral', kind: 'viral-github', reason: err.message });
      }
    }

    // 2. Hacker News Algolia
    if (cfg.hnEnabled !== false) {
      try {
        const res = await scoutHnAlgolia({
          fetchImpl,
          ...(cfg.hnQuery ? { query: cfg.hnQuery } : {}),
          ...(Number.isFinite(Number(cfg.hnMinPoints)) ? { minPoints: Number(cfg.hnMinPoints) } : {}),
          resolveRepo,
        });
        candidates.push(...res.candidates);
        skipped.push(...res.skipped.map((s) => ({ ...s, kind: 'viral-hn' })));
      } catch (err) {
        skipped.push({ id: 'hn-algolia', kind: 'viral-hn', reason: err.message });
      }
    }

    // 3. Bluesky (only when handles or searchQuery configured)
    const bskyHandles = Array.isArray(cfg.blueskyHandles)
      ? cfg.blueskyHandles
      : Array.isArray(cfg.bluesky?.handles)
        ? cfg.bluesky.handles
        : [];
    const bskySearchQuery = cfg.blueskySearchQuery ?? cfg.bluesky?.searchQuery ?? null;
    const bskyAuthToken = cfg.blueskyAuthToken ?? cfg.bluesky?.authToken ?? '';
    const bskyMinStars = cfg.blueskyMinStars ?? cfg.bluesky?.minStars;
    if (bskyHandles.length > 0 || bskySearchQuery) {
      try {
        const res = await scoutBluesky({
          fetchImpl,
          handles: bskyHandles,
          searchQuery: bskySearchQuery,
          authToken: bskyAuthToken,
          ...(Number.isFinite(Number(bskyMinStars)) ? { minStars: Number(bskyMinStars) } : {}),
          resolveRepo,
        });
        candidates.push(...res.candidates);
        skipped.push(...res.skipped.map((s) => ({ ...s, kind: 'viral-bluesky' })));
      } catch (err) {
        skipped.push({ id: 'bluesky', kind: 'viral-bluesky', reason: err.message });
      }
    }

    // 4. Low-volume skillsmp.com (strictly <= 50/day cap)
    if (cfg.skillsMpEnabled !== false) {
      const rawCap = cfg.skillsMpDailyCap ?? SKILLSMP_DAILY_CAP;
      const dailyCap = Number.isFinite(Number(rawCap))
        ? Math.max(0, Math.min(SKILLSMP_DAILY_CAP, Math.floor(Number(rawCap))))
        : SKILLSMP_DAILY_CAP;
      const smpQueries = Array.isArray(cfg.skillsMpQueries)
        ? cfg.skillsMpQueries
        : ['mcp', 'automation'];
      const smpBaseUrl = cfg.skillsMpBaseUrl || undefined;
      const smpMinStars = cfg.skillsMpMinStars;

      try {
        if (smpBaseUrl) {
          assertAllowedScoutUrl(smpBaseUrl);
        }
        const res = await scoutSkillsMp({
          fetchImpl,
          quotaStore,
          dailyCap,
          queries: smpQueries,
          ...(smpBaseUrl ? { baseUrl: smpBaseUrl } : {}),
          ...(Number.isFinite(Number(smpMinStars)) ? { minStars: Number(smpMinStars) } : {}),
          resolveRepo,
          nowMs: effectiveNowMs,
        });
        candidates.push(...res.candidates);
        skipped.push(...res.skipped.map((s) => ({ ...s, kind: 'viral-skillsmp' })));
      } catch (err) {
        skipped.push({ id: 'skillsmp', kind: 'viral-skillsmp', reason: err.message });
      }
    }

    return { candidates, skipped };
  };
}
