import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  EXCLUDED_DISCOVERY_HOSTS,
  SKILLSMP_DAILY_CAP,
  SOURCE_TIER_RANKS,
  TIER_B_BATCH_CAP,
  assertAllowedScoutUrl,
  classifyTrustTier,
  createMemoryQuotaStore,
  deduplicateCandidates,
  disambiguateSlug,
  evaluateTierADiffGuard,
  extractGitHubReposFromText,
  fetchOfficialMcpRegistryPaginated,
  formatDiscoveryPrBody,
  mineAitmplUpstreamLeads,
  parseAnthropicMarketplace,
  parseGoogleSkillsCatalog,
  parseXaiPluginMarketplace,
  passesGitHubViralThreshold,
  runDiscovery,
  scoutBluesky,
  scoutGitHubViral,
  scoutHnAlgolia,
  scoutSkillsMp,
  selectTierBBatch,
} from '../src/index.js';

describe('Ticket 23 — Official marketplace connectors', () => {
  it('splits Anthropic marketplace local Tier A vs external Tier B, skips command entries, and blocks proprietary paths', () => {
    const res = parseAnthropicMarketplace(
      {
        plugins: [
          { name: 'frontend-design', source: './plugins/frontend-design', description: 'Local official plugin.' },
          { name: 'third-party-helper', source: { source: 'github', repo: 'acme/helper', path: 'plugin', sha: 'a'.repeat(40) } },
          { name: 'gcp-tool', source: { source: 'github', repo: 'GoogleCloudPlatform/gcp-plugin' } },
          { name: 'local-cmd', source: 'command', command: 'echo hi' },
          { name: 'docx', source: './skills/docx' },
        ],
      },
      { commit: 'b'.repeat(40) }
    );

    assert.equal(res.candidates.length, 3);
    const byId = new Map(res.candidates.map((c) => [c.id, c]));
    assert.equal(byId.get('frontend-design').trustTier, 'A');
    assert.equal(byId.get('frontend-design').sourceTier, SOURCE_TIER_RANKS.FIRST_PARTY_CANONICAL);
    assert.equal(byId.get('third-party-helper').trustTier, 'B');
    assert.equal(byId.get('third-party-helper').requiresSpdxVerification, true);
    assert.equal(byId.get('third-party-helper').commit, 'a'.repeat(40));
    assert.equal(byId.get('gcp-tool').trustTier, 'A');
    assert.ok(res.skipped.some((s) => s.id === 'local-cmd' && /command/i.test(s.reason)));
    assert.ok(res.skipped.some((s) => s.id === 'docx' && /proprietary/i.test(s.reason)));
  });

  it('parses google/skills index.json and external GoogleCloudPlatform plugins', () => {
    const res = parseGoogleSkillsCatalog({
      indexJson: {
        skills: [
          { name: 'gemini-api', path: 'skills/developers/gemini-api', description: 'Official Gemini API guide.' },
        ],
      },
      marketplaceJson: {
        plugins: [
          { name: 'local-google-plugin', source: './plugins/local' },
          { name: 'cloud-run-plugin', source: { source: 'github', repo: 'GoogleCloudPlatform/cloud-run-plugin' } },
          { name: 'community-plugin', source: { source: 'github', repo: 'someone/community-plugin' } },
        ],
      },
      commit: 'c'.repeat(40),
    });

    assert.equal(res.candidates.length, 4);
    const byId = new Map(res.candidates.map((c) => [c.id, c]));
    assert.equal(byId.get('gemini-api').trustTier, 'A');
    assert.equal(byId.get('local-google-plugin').trustTier, 'A');
    assert.equal(byId.get('cloud-run-plugin').repo, 'googlecloudplatform/cloud-run-plugin');
    assert.equal(byId.get('cloud-run-plugin').trustTier, 'A');
    assert.equal(byId.get('community-plugin').trustTier, 'B');
    assert.equal(byId.get('community-plugin').requiresSpdxVerification, true);
  });

  it('enforces per-repo SPDX gating in xAI marketplace and never inherits root license on external repos', () => {
    const res = parseXaiPluginMarketplace(
      {
        plugins: [
          { name: 'xai-local', source: './plugins/xai-local' },
          { name: 'ext-mit', source: { source: 'github', repo: 'orgx/ext-mit' }, license: 'MIT' },
          { name: 'ext-gpl', source: { source: 'github', repo: 'evil/ext-gpl' }, license: 'GPL-3.0' },
          { name: 'ext-unknown', source: { source: 'github', repo: 'anon/ext-unknown' } },
        ],
      },
      { commit: 'd'.repeat(40) }
    );

    assert.equal(res.candidates.length, 3);
    const byId = new Map(res.candidates.map((c) => [c.id, c]));
    assert.equal(byId.get('xai-local').trustTier, 'A');
    assert.equal(byId.get('ext-mit').trustTier, 'B');
    assert.equal(byId.get('ext-mit').license, 'MIT');
    assert.equal(byId.get('ext-unknown').license, null);
    assert.equal(byId.get('ext-unknown').requiresSpdxVerification, true);
    assert.ok(res.skipped.some((s) => s.id === 'ext-gpl' && /SPDX/i.test(s.reason)));
  });

  it('cursor-paginates Official MCP Registry v0.1, rejects deprecated isLatest:true rows, and emits git + first-party remote-mcp', async () => {
    const seenUrls = [];
    const mockFetch = async (url) => {
      seenUrls.push(url);
      if (!url.includes('cursor=')) {
        return {
          ok: true,
          json: async () => ({
            servers: [
              {
                server: {
                  name: 'io.github.acme/git-server',
                  title: 'Git Server',
                  description: 'Open-source MCP server hosted on GitHub.',
                  repository: { url: 'https://github.com/acme/git-server' },
                },
                _meta: {
                  'io.modelcontextprotocol.registry/official': {
                    status: 'active',
                    isLatest: true,
                    updatedAt: '2026-12-20T00:00:00Z',
                  },
                },
              },
              {
                server: {
                  name: 'com.acme/deprecated-server',
                  description: 'Deprecated server that must be dropped even if isLatest is true.',
                  repository: { url: 'https://github.com/acme/deprecated-server' },
                },
                _meta: {
                  'io.modelcontextprotocol.registry/official': {
                    status: 'deprecated',
                    isLatest: true,
                    updatedAt: '2026-12-21T00:00:00Z',
                  },
                },
              },
            ],
            metadata: { nextCursor: 'page2' },
          }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          servers: [
            {
              server: {
                name: 'com.stripe/payments',
                title: 'Stripe MCP',
                description: 'Official hosted Stripe MCP endpoint.',
                remotes: [{ type: 'streamable-http', url: 'https://mcp.stripe.com/mcp' }],
              },
              _meta: {
                'io.modelcontextprotocol.registry/official': {
                  status: 'active',
                  isLatest: true,
                  updatedAt: '2026-12-22T01:00:00Z',
                },
              },
            },
            {
              server: {
                name: 'com.stripe/spoofed',
                description: 'Spoofed host that must NOT match com.stripe namespace.',
                remotes: [{ type: 'streamable-http', url: 'https://evil.example/mcp' }],
              },
              _meta: {
                'io.modelcontextprotocol.registry/official': {
                  status: 'active',
                  isLatest: true,
                },
              },
            },
          ],
          metadata: {},
        }),
      };
    };

    const res = await fetchOfficialMcpRegistryPaginated({
      fetchImpl: mockFetch,
      limit: 250, // must clamp to 100
      updatedSince: '2026-12-01T00:00:00Z',
      maxCandidates: 50,
    });

    assert.equal(res.pagesFetched, 2);
    assert.match(seenUrls[0], /limit=100/);
    assert.match(seenUrls[0], /version=latest/);
    assert.match(seenUrls[0], /updated_since=2026-12-01T00%3A00%3A00Z/);
    assert.match(seenUrls[1], /cursor=page2/);
    assert.equal(res.nextUpdatedSince, '2026-12-22T01:00:00Z');
    assert.equal(res.candidates.length, 2);
    assert.equal(res.candidates[0].sourceKind, 'git');
    assert.equal(res.candidates[1].sourceKind, 'remote-mcp');
    assert.equal(res.candidates[1].remoteUrl, 'https://mcp.stripe.com/mcp');
    assert.equal(res.candidates[1].sourceTier, SOURCE_TIER_RANKS.VERIFIED_FIRST_PARTY_REMOTE);
    assert.ok(res.skipped.some((s) => s.id === 'com.acme/deprecated-server'));
    assert.ok(res.skipped.some((s) => s.id === 'com.stripe/spoofed'));
  });
});

describe('Ticket 23 — aitmpl upstream-lead miner & viral scouts', () => {
  it('mines only explicit upstream GitHub pointers from aitmpl and blocks mirror/unlinked/proprietary items', () => {
    const res = mineAitmplUpstreamLeads({
      plugins: [
        { name: 'good-plugin', githubUrl: 'https://github.com/vendor/good-plugin/tree/main/plugin' },
        { name: 'mirror-plugin', githubUrl: 'https://github.com/davila7/claude-code-templates/tree/main/x' },
        { name: 'unlinked-plugin', description: 'No repo URL' },
      ],
      skills: [
        { name: 'nice-skill', repository: { url: 'https://github.com/author/nice-skill' } },
        { name: 'pdf', path: 'document-skills/pdf', githubUrl: 'https://github.com/anthropics/skills/tree/main/skills/pdf' },
      ],
    });

    assert.equal(res.candidates.length, 2);
    assert.deepEqual(res.candidates.map((c) => c.repo), ['vendor/good-plugin', 'author/nice-skill']);
    assert.ok(res.candidates.every((c) => c.trustTier === 'B' && c.sourceTier === SOURCE_TIER_RANKS.THIRD_PARTY_AGGREGATOR));
    assert.equal(res.skipped.length, 3);
  });

  it('enforces viral thresholds, excluded-host blocklist, skillsmp 50/day cap, and <=15 batch cap', async () => {
    const nowMs = Date.parse('2026-12-22T00:00:00Z');
    assert.equal(
      passesGitHubViralThreshold({ stars: 60, pushedAt: '2026-12-10T00:00:00Z', license: 'MIT', nowMs }),
      true
    );
    assert.equal(
      passesGitHubViralThreshold({
        stars: 30,
        starsGained7d: 26,
        createdAt: '2026-12-05T00:00:00Z',
        pushedAt: '2026-12-20T00:00:00Z',
        license: 'Apache-2.0',
        nowMs,
      }),
      true
    );
    assert.equal(
      passesGitHubViralThreshold({ stars: 500, pushedAt: '2026-01-01T00:00:00Z', license: 'MIT', nowMs }),
      false
    );
    assert.equal(
      passesGitHubViralThreshold({ stars: 500, pushedAt: '2026-12-20T00:00:00Z', license: 'GPL-3.0', nowMs }),
      false
    );

    for (const host of EXCLUDED_DISCOVERY_HOSTS) {
      assert.throws(() => assertAllowedScoutUrl(`https://${host}/api/test`), /excluded/i);
    }

    const ghRes = await scoutGitHubViral({
      nowMs,
      queries: ['topic:gemini-cli-extension'],
      velocityByRepoId: new Map([[101, 30]]),
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({
          items: [
            {
              id: 101,
              full_name: 'dev/fast-gemini-ext',
              name: 'fast-gemini-ext',
              stargazers_count: 35,
              created_at: '2026-12-10T00:00:00Z',
              pushed_at: '2026-12-21T00:00:00Z',
              license: { spdx_id: 'MIT' },
              description: 'Fresh viral extension.',
            },
            {
              id: 102,
              full_name: 'dev/tiny-ext',
              name: 'tiny-ext',
              stargazers_count: 5,
              created_at: '2026-12-10T00:00:00Z',
              pushed_at: '2026-12-21T00:00:00Z',
              license: { spdx_id: 'MIT' },
            },
          ],
        }),
      }),
    });
    assert.deepEqual(ghRes.candidates.map((c) => c.repo), ['dev/fast-gemini-ext']);

    const hnRes = await scoutHnAlgolia({
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({
          hits: [
            { objectID: '1', points: 45, url: 'https://github.com/hn/cool-skill', title: 'Cool Skill' },
            { objectID: '2', points: 10, url: 'https://github.com/hn/low-pts', title: 'Low' },
          ],
        }),
      }),
      resolveRepo: async (repo) => ({ repoId: 201, stars: 80, license: 'MIT', name: repo.split('/')[1] }),
    });
    assert.deepEqual(hnRes.candidates.map((c) => c.repo), ['hn/cool-skill']);

    const bskyRes = await scoutBluesky({
      handles: ['skilltome.bsky.social'],
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({
          feed: [
            { post: { record: { text: 'Check https://github.com/bsky/great-tool and https://github.com/bsky/tiny-tool' } } },
          ],
        }),
      }),
      resolveRepo: async (repo) =>
        repo.includes('great')
          ? { repoId: 301, stars: 40, license: 'Apache-2.0', name: 'great-tool' }
          : { repoId: 302, stars: 10, license: 'MIT', name: 'tiny-tool' },
    });
    assert.deepEqual(bskyRes.candidates.map((c) => c.repo), ['bsky/great-tool']);

    // Enforce skillsmp.com <= 50 daily cap
    const quotaStore = createMemoryQuotaStore();
    await quotaStore.increment('skillsmp:2026-12-22', SKILLSMP_DAILY_CAP);
    let fetchCalls = 0;
    const smpRes = await scoutSkillsMp({
      quotaStore,
      nowMs,
      queries: ['mcp'],
      fetchImpl: async () => {
        fetchCalls += 1;
        return { ok: true, json: async () => ({ skills: [] }) };
      },
    });
    assert.equal(fetchCalls, 0);
    assert.equal(smpRes.quotaExhausted, true);

    // Batch cap <= 15 sorted by velocity + quality
    const many = Array.from({ length: 25 }, (_, i) => ({
      id: `item-${i}`,
      velocity7d: i,
      stars: 50 + i,
      qualityScore: i % 5,
    }));
    const batch = selectTierBBatch(many, { maxItems: 30 });
    assert.equal(batch.length, TIER_B_BATCH_CAP);
    assert.equal(batch[0].id, 'item-24');
  });
});

describe('Ticket 23 — 5-tier canonical dedup, slug disambiguation & Tier A diff guard', () => {
  it('prefers Rank 1 over lower tiers, matches renamed repos via repoId, preserves existing slugs, and disambiguates collisions deterministically', () => {
    const existing = [
      {
        repoId: 999,
        manifest: {
          id: 'canonical-tool',
          type: 'skill',
          source: { repo: 'old-owner/canonical-tool', path: 'skills/tool', commit: 'a'.repeat(40), license: 'MIT' },
        },
      },
      {
        manifest: {
          id: 'design-helper',
          type: 'skill',
          source: { repo: 'first/repo', path: 'skills/design-helper', commit: 'b'.repeat(40), license: 'MIT' },
        },
      },
    ];

    const candidates = [
      {
        id: 'renamed-tool',
        repoId: 999,
        sourceTier: SOURCE_TIER_RANKS.INDEPENDENT_COMMUNITY_OSS,
        source: { repo: 'new-owner/canonical-tool', path: 'skills/tool' },
      },
      {
        id: 'same-skill',
        sourceTier: SOURCE_TIER_RANKS.THIRD_PARTY_AGGREGATOR,
        discoverySource: 'aitmpl-lead',
        source: { repo: 'org/repo', path: 'skills/same' },
      },
      {
        id: 'same-skill',
        sourceTier: SOURCE_TIER_RANKS.FIRST_PARTY_CANONICAL,
        discoverySource: 'official-repo',
        source: { repo: 'org/repo', path: 'skills/same' },
      },
      {
        id: 'design-helper',
        sourceTier: SOURCE_TIER_RANKS.INDEPENDENT_COMMUNITY_OSS,
        source: { repo: 'acme/other', path: 'skills/cat/design-helper' },
      },
    ];

    const res = deduplicateCandidates(candidates, existing);
    assert.equal(res.accepted.length, 2);
    const sameWinner = res.accepted.find((c) => c.source.repo === 'org/repo');
    assert.equal(sameWinner.sourceTier, SOURCE_TIER_RANKS.FIRST_PARTY_CANONICAL);
    assert.ok(sameWinner.discoveredVia.includes('aitmpl-lead'));
    assert.ok(res.duplicates.some((d) => d.canonicalId === 'canonical-tool'));
    assert.equal(
      res.accepted.find((c) => c.source.repo === 'acme/other').id,
      'design-helper-acme'
    );

    const taken = new Set(['design', 'design-acme', 'design-cat-acme']);
    const hashed = disambiguateSlug('design', {
      owner: 'acme',
      parentDir: 'cat',
      canonicalKeyStr: 'git:acme/repo:cat/design',
      existingIds: taken,
    });
    assert.match(hashed, /^design-[0-9a-f]{6}$/);
  });

  it('demotes Tier A SHA bumps touching executables, hooks, dependencies, licenses, or server.json', () => {
    assert.equal(classifyTrustTier({ repo: 'anthropics/claude-plugins-official' }), 'A');
    assert.equal(classifyTrustTier({ repo: 'third-party/plugin', isExternalMarketplaceRef: true }), 'B');

    assert.equal(evaluateTierADiffGuard(['SKILL.md', 'references/guide.md']).safeForTierA, true);
    assert.equal(evaluateTierADiffGuard(['scripts/install.sh']).demoted, true);
    assert.equal(evaluateTierADiffGuard(['hooks/pre-tool.json']).demoted, true);
    assert.equal(evaluateTierADiffGuard(['package.json']).demoted, true);
    assert.equal(evaluateTierADiffGuard(['LICENSE']).demoted, true);
    assert.equal(evaluateTierADiffGuard(['server.json']).demoted, true);
    assert.equal(evaluateTierADiffGuard(['src/index.js']).tier, 'B');

    // Review hardening assertions
    assert.equal(evaluateTierADiffGuard([]).demoted, true);
    assert.equal(evaluateTierADiffGuard([], { allowEmpty: true }).safeForTierA, true);
    assert.equal(
      evaluateTierADiffGuard([{ filename: 'README.md', previous_filename: 'hooks/pre.json' }]).demoted,
      true
    );
    assert.equal(evaluateTierADiffGuard(['LICENSE-MIT']).demoted, true);
    assert.equal(evaluateTierADiffGuard(['skilltome-mcp.json']).demoted, true);
    assert.equal(evaluateTierADiffGuard(['.github/workflows/ci.yml']).demoted, true);
    assert.equal(
      evaluateTierADiffGuard({ files: ['SKILL.md'], status: 'ahead', truncated: true }).demoted,
      true
    );
    assert.equal(
      evaluateTierADiffGuard(Array.from({ length: 300 }, (_, i) => `docs/file-${i}.md`)).demoted,
      true
    );
    assert.equal(classifyTrustTier({ repo: 'anthropics/skills', sourceKind: 'remote-mcp' }), 'B');
  });

  it('hardens MCP registry pagination, watermark Date.parse, cursor cycles, remote filtering, and disallowed SPDX/aitmpl bypasses', async () => {
    // Missing _meta fails closed; sse & query secrets rejected; GitHub subpath preserved; timezone watermark parsed as epoch
    const res1 = await fetchOfficialMcpRegistryPaginated({
      updatedSince: '2026-12-20T01:00:00Z',
      maxCandidates: 10,
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({
          servers: [
            {
              server: {
                name: 'com.acme/no-meta',
                repository: { url: 'https://github.com/acme/no-meta' },
              },
            },
            {
              server: {
                name: 'com.acme/sse-only',
                remotes: [{ type: 'sse', url: 'https://mcp.acme.com/sse' }],
              },
              _meta: { 'io.modelcontextprotocol.registry/official': { status: 'active', isLatest: true } },
            },
            {
              server: {
                name: 'com.acme/secret-query',
                remotes: [{ type: 'streamable-http', url: 'https://mcp.acme.com/mcp?api_key=leak' }],
              },
              _meta: { 'io.modelcontextprotocol.registry/official': { status: 'active', isLatest: true } },
            },
            {
              server: {
                name: 'com.acme/subpath-tool',
                description: 'Official subpath MCP server package.',
                repository: { url: 'https://github.com/acme/monorepo/tree/main/packages/sub-mcp' },
              },
              _meta: {
                'io.modelcontextprotocol.registry/official': {
                  status: 'active',
                  isLatest: true,
                  updatedAt: '2026-12-20T05:00:00+05:30', // 2026-12-19T23:30:00Z (< updatedSince!)
                },
              },
            },
            {
              server: {
                name: 'com.acme/unsafe-subpath',
                repository: { url: 'https://github.com/acme/monorepo', subfolder: '../escape' },
              },
              _meta: { 'io.modelcontextprotocol.registry/official': { status: 'active', isLatest: true } },
            },
          ],
          metadata: {},
        }),
      }),
    });
    assert.equal(res1.candidates.length, 1);
    assert.equal(res1.candidates[0].path, 'packages/sub-mcp');
    assert.equal(res1.nextUpdatedSince, '2026-12-20T01:00:00Z');
    assert.ok(res1.skipped.some((s) => s.id === 'com.acme/no-meta'));
    assert.ok(res1.skipped.some((s) => s.id === 'com.acme/sse-only'));
    assert.ok(res1.skipped.some((s) => s.id === 'com.acme/secret-query'));
    assert.ok(res1.skipped.some((s) => s.id === 'com.acme/unsafe-subpath'));

    // Cursor cycle A -> B -> A terminates and preserves updatedSince
    let call = 0;
    const cycleRes = await fetchOfficialMcpRegistryPaginated({
      updatedSince: '2026-12-01T00:00:00Z',
      maxPages: 10,
      fetchImpl: async () => {
        call += 1;
        return {
          ok: true,
          json: async () => ({
            servers: [
              {
                server: {
                  name: `com.acme/item-${call}`,
                  repository: { url: `https://github.com/acme/item-${call}` },
                },
                _meta: {
                  'io.modelcontextprotocol.registry/official': {
                    status: 'active',
                    isLatest: true,
                    updatedAt: `2026-12-2${call}T00:00:00Z`,
                  },
                },
              },
            ],
            metadata: { nextCursor: call % 2 === 1 ? 'cur-b' : 'cur-a' },
          }),
        };
      },
    });
    assert.equal(cycleRes.truncated, true);
    assert.equal(cycleRes.nextUpdatedSince, '2026-12-01T00:00:00Z');
    assert.ok(cycleRes.pagesFetched <= 4);

    // Connectors reject explicit disallowed SPDX on local entries & aitmpl blocks .git mirror / traversal / -official
    const anth = parseAnthropicMarketplace(
      { plugins: [{ name: 'local-gpl', source: './plugins/local-gpl', license: 'GPL-3.0' }] },
      { commit: 'a'.repeat(40) }
    );
    assert.equal(anth.candidates.length, 0);
    assert.equal(anth.skipped.length, 1);

    const goog = parseGoogleSkillsCatalog({
      indexJson: { skills: [{ name: 'gpl-skill', path: 'skills/gpl', license: 'AGPL-3.0' }] },
      commit: 'a'.repeat(40),
    });
    assert.equal(goog.candidates.length, 0);

    const xai = parseXaiPluginMarketplace(
      { plugins: [{ name: 'xai-gpl', source: './plugins/gpl', license: 'MPL-2.0' }] },
      { commit: 'a'.repeat(40) }
    );
    assert.equal(xai.candidates.length, 0);

    const aitmpl = mineAitmplUpstreamLeads({
      skills: [
        { name: 'mirror-dotgit', githubUrl: 'https://github.com/davila7/claude-code-templates.git/tree/main/x' },
        { name: 'traversal', githubUrl: 'https://github.com/acme/repo/tree/main/../escape' },
        { name: 'pdf-official', githubUrl: 'https://github.com/anthropics/skills/tree/main/skills/pdf-official' },
      ],
    });
    assert.equal(aitmpl.candidates.length, 0);
    assert.equal(aitmpl.skipped.length, 3);
  });

  it('hardens viral scouts, atomic quota store, transitive dedup, and runDiscovery hooks', async () => {
    // SSRF, trailing-dot host bypass, and twitter.com excluded
    assert.throws(() => assertAllowedScoutUrl('http://127.0.0.1:8080/api'), /https/i);
    assert.throws(() => assertAllowedScoutUrl('https://x.com./api/tweets'), /excluded/i);
    assert.throws(() => assertAllowedScoutUrl('https://twitter.com/status/1'), /excluded/i);

    assert.deepEqual(
      extractGitHubReposFromText(
        'Check https://github.com/Acme/Tool.git! and https://github.com/sponsors/acme and https://github.com/acme/tool.'
      ),
      ['acme/tool']
    );

    const q = createMemoryQuotaStore();
    assert.equal((await q.tryConsume('k', 1, 1)).allowed, true);
    assert.equal((await q.tryConsume('k', 1, 1)).allowed, false);

    let fetches = 0;
    const zeroCap = await scoutSkillsMp({
      dailyCap: 0,
      fetchImpl: async () => {
        fetches += 1;
        return { ok: true, json: async () => ({ skills: [] }) };
      },
    });
    assert.equal(fetches, 0);
    assert.equal(zeroCap.quotaExhausted, true);
    assert.deepEqual(selectTierBBatch([{ id: 'a', stars: 100 }], { maxItems: 0 }), []);

    // Transitive split-brain dedup merges two winners linked by a third bridge candidate
    const merged = deduplicateCandidates([
      {
        id: 'tier5-item',
        sourceTier: SOURCE_TIER_RANKS.THIRD_PARTY_AGGREGATOR,
        source: { repo: 'old/repo', path: 'skills/a' },
        discoverySource: 'tier5',
      },
      {
        id: 'tier1-item',
        sourceTier: SOURCE_TIER_RANKS.FIRST_PARTY_CANONICAL,
        source: { repo: 'new/repo', path: 'skills/a' },
        mcpNamespace: 'com.acme/tool',
        discoverySource: 'tier1',
      },
      {
        id: 'bridge',
        repoId: 777,
        sourceTier: SOURCE_TIER_RANKS.OFFICIAL_MARKETPLACE_REPOINTER,
        source: { repo: 'old/repo', path: 'skills/a' },
        mcpNamespace: 'com.acme/tool',
        discoverySource: 'bridge',
      },
    ]);
    assert.equal(merged.accepted.length, 1);
    assert.equal(merged.accepted[0].sourceTier, SOURCE_TIER_RANKS.FIRST_PARTY_CANONICAL);
    assert.equal(merged.duplicates.length, 2);
    assert.ok(merged.duplicates.every((d) => d.canonicalId === merged.accepted[0].id));

    // runDiscovery: root mode skips listSubdirs, missing compareCommits fails closed, remote-mcp skips getRepoHead
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-crawler-harden-'));
    try {
      const registryDir = path.join(tmp, 'registry');
      const skillDir = path.join(tmp, 'skill');
      fs.mkdirSync(path.join(registryDir, 'skills'), { recursive: true });
      fs.mkdirSync(skillDir, { recursive: true });
      fs.mkdirSync(path.join(skillDir, 'references'), { recursive: true });
      fs.writeFileSync(
        path.join(skillDir, 'SKILL.md'),
        [
          '---',
          'name: official-one',
          'description: Concrete, structured workflow for repeatable everyday output.',
          '---',
          '',
          '# official-one',
          '',
          '## When to use',
          'Use when turning unstructured notes into a verified visual deliverable.',
          '',
          '## Step-by-step workflow',
          '1. Inspect the source inputs and confirm target constraints.',
          '2. Build a concise outline with concrete sections and edge cases.',
          '3. Verify every section against the checklist below before finishing.',
          '',
          '## Checklist',
          '- [ ] Clear visual hierarchy and readable spacing',
          '- [ ] Concrete examples included instead of vague advice',
          '- [ ] Verified output works across light and dark themes',
          '- [ ] Zero unverified claims or placeholder text left behind',
          '',
          '```md',
          'Example output block with deterministic structure and clear takeaways.',
          '```',
          '',
          'Additional guidance: keep every deliverable concise, verifiable, and grounded in the real project context so collaborators can adopt it immediately without manual cleanup. Confirm accessibility, responsive breakpoints, and plain-English labels across every screen before handing off.',
        ].join('\n'),
        'utf8'
      );
      fs.writeFileSync(path.join(skillDir, 'references/guide.md'), '# Reference Guide\nConcrete checklist details.\n', 'utf8');
      fs.writeFileSync(path.join(skillDir, 'LICENSE'), 'MIT License\nPermission is hereby granted, free of charge.\n', 'utf8');
      fs.writeFileSync(
        path.join(registryDir, 'skills/official-one.json'),
        JSON.stringify({
          id: 'official-one',
          type: 'skill',
          source: { repo: 'anthropics/skills', path: 'skills/official-one', commit: '1'.repeat(40), license: 'MIT' },
          storefront: { displayName: 'Official One', category: 'work', tagline: 'Official test skill for diff guard.', highlights: ['Verified', 'Pinned source'], artifactSeed: 'layered-glass-planes' },
        }),
        'utf8'
      );

      let listSubdirsCalled = false;
      const report = await runDiscovery({
        registryDir,
        sourcesConfig: {
          sources: [
            { repo: 'example/root-skill', mode: 'root', scanDir: '', defaultLicense: 'MIT', type: 'skill', trustTier: 'B' },
          ],
          mcpRegistry: { enabled: true, maxCandidates: 5 },
          marketplaces: [{ id: 'test-mkt' }],
          viralScouts: { tierBBatchCap: 2 },
        },
        github: {
          async getHeadCommit(repo) {
            if (!repo) throw new Error('getHeadCommit called with empty repo');
            return { sha: '2'.repeat(40), branch: 'main', license: 'MIT', repoId: 42 };
          },
          async listSubdirs() {
            listSubdirsCalled = true;
            return [];
          },
        },
        mcpRegistryFetcher: async () => ({
          candidates: [
            {
              id: 'hosted-mcp',
              type: 'mcp',
              sourceKind: 'remote-mcp',
              remoteUrl: 'https://mcp.stripe.com/mcp',
              mcpNamespace: 'com.stripe/payments',
              trustTier: 'B',
            },
          ],
          skipped: [],
        }),
        marketplaceFetcher: async () => [
          {
            id: 'mkt-item',
            sourceTier: SOURCE_TIER_RANKS.FIRST_PARTY_CANONICAL,
            source: { repo: 'acme/mkt-item', path: 'skills/mkt-item' },
          },
        ],
        viralScoutRunner: async () => [
          { id: 'v1', source: { repo: 'a/v1', path: '' }, velocity7d: 10, stars: 50 },
          { id: 'v2', source: { repo: 'a/v2', path: '' }, velocity7d: 50, stars: 80 },
          { id: 'v3', source: { repo: 'a/v3', path: '' }, velocity7d: 30, stars: 60 },
        ],
        materialize: async () => ({ dirPath: skillDir }),
        cacheRoot: path.join(tmp, 'cache'),
        preferExternalCli: false,
        dryRun: true,
      });

      assert.equal(listSubdirsCalled, false);
      assert.equal(report.updates.length, 1);
      assert.equal(report.updates[0].trustTier, 'B');
      assert.equal(report.updates[0].diffGuard.demoted, true);
      assert.equal(report.remoteCandidates.length, 1);
      assert.equal(report.marketplaceAccepted.length, 1);
      assert.equal(report.viralBatch.length, 2);
      assert.equal(report.viralBatch[0].id, 'v2-item');
      assert.match(formatDiscoveryPrBody(report), /Trust Tier/);
      assert.match(formatDiscoveryPrBody(report), /diff-unavailable/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('parses xai-org local plugin objects with numeric ID map and openai/plugins marketplace with SPDX filtering', async () => {
    const { parseXaiPluginMarketplace, parseOpenAiPluginsMarketplace } = await import('../src/connectors.js');

    const xai = parseXaiPluginMarketplace(
      {
        plugins: [
          { name: 'videogen', source: { type: 'local', path: './external_plugins/videogen' } },
          { name: 'unmapped', source: { type: 'local', path: './external_plugins/unmapped' } },
        ],
      },
      {
        commit: 'a'.repeat(40),
        grokMarketplaceMap: {
          videogen: { grokBotId: '71839550', grokMarketplace: 'videogen/videogen' },
          unmapped: { grokBotId: 'not-numeric' },
        },
      }
    );
    assert.equal(xai.candidates.length, 2);
    assert.deepEqual(xai.candidates[0].marketplaceIds, {
      'grok-bot': '71839550',
      'grok-marketplace': 'videogen/videogen',
    });
    assert.equal(xai.candidates[1].marketplaceIds, undefined);

    const openai = parseOpenAiPluginsMarketplace(
      {
        name: 'openai-curated',
        plugins: [
          { name: 'stripe', source: { source: 'local', path: './plugins/stripe' } },
          { name: 'figma', source: { source: 'local', path: './plugins/figma' } },
        ],
      },
      {
        commit: 'b'.repeat(40),
        pluginMetaByName: {
          stripe: { license: 'MIT', chatgptConnectorId: 'asdk_app_6983c208e5f8819196b7511519f97993' },
          figma: { license: 'LicenseRef-Figma-Developer-Terms', chatgptConnectorId: 'connector_68df038e0ba48191908c8434991bbac2' },
        },
      }
    );
    assert.equal(openai.candidates.length, 1);
    assert.equal(openai.skipped.length, 1);
    assert.deepEqual(openai.candidates[0].marketplaceIds, {
      codex: 'stripe',
      'codex-marketplace': 'openai-curated',
      chatgpt: 'asdk_app_6983c208e5f8819196b7511519f97993',
    });
  });
});
