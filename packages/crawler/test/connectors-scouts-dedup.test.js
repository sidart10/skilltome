import assert from 'node:assert/strict';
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
  fetchOfficialMcpRegistryPaginated,
  mineAitmplUpstreamLeads,
  parseAnthropicMarketplace,
  parseGoogleSkillsCatalog,
  parseXaiPluginMarketplace,
  passesGitHubViralThreshold,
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
    assert.equal(byId.get('cloud-run-plugin').repo, 'GoogleCloudPlatform/cloud-run-plugin');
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
  });
});
