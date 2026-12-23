import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { SpendCapExceededError } from '@skilltome/inspector';
import {
  DEFAULT_MAX_SUBCOMPONENTS_PER_REPO,
  MAX_SUBCOMPONENTS_PER_REPO_CAP,
  SKILLSMP_DAILY_CAP,
  SOURCE_TIER_RANKS,
  createFileQuotaStore,
  createGitHubClient,
  createMarketplaceFetcher,
  createViralScoutRunner,
  expandRepoCandidate,
  extractSubcomponentsFromTree,
  runDiscovery,
  scoutSkillsMp,
} from '../src/index.js';

function writeHighCraftSkill(dir, name) {
  fs.mkdirSync(path.join(dir, 'references'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'SKILL.md'),
    [
      '---',
      `name: ${name}`,
      'description: Concrete, structured workflow for repeatable everyday output.',
      '---',
      '',
      `# ${name}`,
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
  fs.writeFileSync(
    path.join(dir, 'LICENSE'),
    'MIT License\nPermission is hereby granted, free of charge.\n',
    'utf8'
  );
  fs.writeFileSync(
    path.join(dir, 'references/guide.md'),
    '# Reference Guide\nConcrete checklist details.\n',
    'utf8'
  );
}

function writeLowCraftSlop(dir) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'SKILL.md'),
    'Act as an expert. You are a helpful assistant. Always do your best and write clean maintainable code.',
    'utf8'
  );
  fs.writeFileSync(
    path.join(dir, 'LICENSE'),
    'MIT License\nPermission is hereby granted, free of charge.\n',
    'utf8'
  );
}

describe('Ticket 32 — Bounded sub-skill tree expander', () => {
  it('extracts nested sub-skills, drops root/blocked/noise paths, and caps deterministically at 10', () => {
    const entries = [
      { type: 'blob', path: 'SKILL.md' },
      { type: 'blob', path: 'skills/pdf/SKILL.md' },
      { type: 'blob', path: 'node_modules/pkg/SKILL.md' },
      { type: 'blob', path: 'tests/mock-skill/SKILL.md' },
      { type: 'blob', path: 'dist/compiled/SKILL.md' },
      { type: 'blob', path: 'examples/demo/SKILL.md' },
      { type: 'blob', path: 'docs/guide/SKILL.md' },
      { type: 'blob', path: '../escape/SKILL.md' },
      { type: 'tree', path: 'skills/dir-not-blob' },
    ];
    for (let i = 1; i <= 14; i += 1) {
      const padded = String(i).padStart(2, '0');
      entries.push({ type: 'blob', path: `skills/skill-${padded}/SKILL.md` });
    }

    const res = extractSubcomponentsFromTree(entries, {
      repo: 'anthropics/skills',
      maxPerRepo: DEFAULT_MAX_SUBCOMPONENTS_PER_REPO,
    });

    assert.equal(res.totalFound, 14);
    assert.equal(res.capped, true);
    assert.equal(res.components.length, 10);
    assert.deepEqual(
      res.components.map((c) => c.path),
      [
        'skills/skill-01',
        'skills/skill-02',
        'skills/skill-03',
        'skills/skill-04',
        'skills/skill-05',
        'skills/skill-06',
        'skills/skill-07',
        'skills/skill-08',
        'skills/skill-09',
        'skills/skill-10',
      ]
    );
    assert.ok(res.components.every((c) => c.type === 'skill' && c.path !== ''));
    assert.ok(res.skipped.some((s) => s.id === 'skills/pdf/SKILL.md' && /proprietary/i.test(s.reason)));
    assert.ok(res.skipped.some((s) => s.id === 'node_modules/pkg/SKILL.md' && /ignored/i.test(s.reason)));
    assert.ok(res.skipped.some((s) => s.id === '../escape/SKILL.md' && /unsafe/i.test(s.reason)));

    // Verify clamping to [1, MAX_SUBCOMPONENTS_PER_REPO_CAP]
    const manyEntries = Array.from({ length: 30 }, (_, i) => ({
      type: 'blob',
      path: `skills/item-${String(i + 1).padStart(2, '0')}/SKILL.md`,
    }));
    const clampedHigh = extractSubcomponentsFromTree(manyEntries, {
      repo: 'acme/skills-pack',
      maxPerRepo: 99,
    });
    assert.equal(clampedHigh.components.length, MAX_SUBCOMPONENTS_PER_REPO_CAP);
    assert.equal(clampedHigh.totalFound, 30);
    assert.equal(clampedHigh.capped, true);

    const clampedLow = extractSubcomponentsFromTree(manyEntries, {
      repo: 'acme/skills-pack',
      maxPerRepo: 0,
    });
    assert.equal(clampedLow.components.length, 1);
  });

  it('handles mixed plugin + MCP + skill priority, prevents plugin double-emission, preserves single-root repos, and rejects zero-marker repos', async () => {
    // 1. Mixed plugin + nested skill inside plugin + MCP + standalone skill + same-dir priority
    const mixedTree = [
      { type: 'blob', path: 'SKILL.md' },
      { type: 'blob', path: 'plugins/alpha/.claude-plugin/plugin.json' },
      { type: 'blob', path: 'plugins/alpha/SKILL.md' },
      { type: 'blob', path: 'plugins/alpha/skills/internal-helper/SKILL.md' },
      { type: 'blob', path: 'plugins/grok-ext/.grok-plugin/plugin.json' },
      { type: 'blob', path: 'packages/calendar-mcp/server.json' },
      { type: 'blob', path: 'packages/calendar-mcp/SKILL.md' },
      { type: 'blob', path: 'skills/standalone-writer/skill.md' },
    ];
    const mixed = extractSubcomponentsFromTree(mixedTree, { repo: 'acme/mixed-toolkit' });
    assert.deepEqual(
      mixed.components.map((c) => ({ path: c.path, type: c.type })),
      [
        { path: 'packages/calendar-mcp', type: 'mcp' },
        { path: 'plugins/alpha', type: 'plugin' },
        { path: 'plugins/grok-ext', type: 'plugin' },
        { path: 'skills/standalone-writer', type: 'skill' },
      ]
    );
    assert.ok(
      mixed.skipped.some((s) => s.id === 'plugins/alpha/skills/internal-helper' && /plugin/i.test(s.reason))
    );

    // 2. Single-root-skill repo emits path: ''
    const sha = 'a'.repeat(40);
    const singleRoot = await expandRepoCandidate(
      {
        id: 'solo-skill',
        repo: 'acme/solo-skill',
        path: '',
        stars: 120,
        velocity7d: 18,
        sourceTier: SOURCE_TIER_RANKS.INDEPENDENT_COMMUNITY_OSS,
        discoverySource: 'github-search:topic:agent-skills',
        discoveredVia: ['github-search:topic:agent-skills'],
        displayName: 'Solo Skill',
        tagline: 'Focused single-skill repo for structured editing.',
      },
      {
        github: {
          async getHeadCommit() {
            return { sha, branch: 'main', license: 'MIT', repoId: 501, stars: 120 };
          },
          async listRepoTree() {
            return {
              entries: [
                { type: 'blob', path: 'README.md' },
                { type: 'blob', path: 'SKILL.md' },
              ],
              truncated: false,
            };
          },
        },
      }
    );
    assert.equal(singleRoot.expanded.length, 1);
    assert.equal(singleRoot.expanded[0].path, '');
    assert.equal(singleRoot.expanded[0].type, 'skill');
    assert.equal(singleRoot.expanded[0].commit, sha);
    assert.equal(singleRoot.expanded[0].trustTier, 'B');
    assert.equal(singleRoot.expanded[0].repoId, 501);

    // 3. Zero-marker repo emits [] and NEVER falls back to raw repo root
    const zeroMarker = await expandRepoCandidate(
      {
        id: 'just-a-library',
        repo: 'acme/just-a-library',
        path: '',
      },
      {
        github: {
          async getHeadCommit() {
            return { sha, branch: 'main', license: 'MIT', repoId: 502 };
          },
          async listRepoTree() {
            return {
              entries: [
                { type: 'blob', path: 'README.md' },
                { type: 'blob', path: 'src/index.js' },
              ],
              truncated: false,
            };
          },
        },
      }
    );
    assert.equal(zeroMarker.expanded.length, 0);
    assert.ok(
      zeroMarker.skipped.some((s) => /No SKILL\.md, plugin\.json, or server\.json/i.test(s.reason))
    );

    // 4. Passthrough for remote-mcp and already-scoped safe path; reject unsafe/blocked
    const remotePass = await expandRepoCandidate({
      id: 'hosted-mcp',
      sourceKind: 'remote-mcp',
      remoteUrl: 'https://mcp.stripe.com/mcp',
    });
    assert.equal(remotePass.expanded.length, 1);

    const unsafePath = await expandRepoCandidate({
      id: 'bad-path',
      repo: 'acme/repo',
      path: '../escape',
    });
    assert.equal(unsafePath.expanded.length, 0);
    assert.ok(unsafePath.skipped.some((s) => /unsafe/i.test(s.reason)));

    const blockedRepo = await expandRepoCandidate({
      id: 'anthropic-root',
      repo: 'anthropics/skills',
      path: '',
    });
    assert.equal(blockedRepo.expanded.length, 0);
    assert.ok(blockedRepo.skipped.some((s) => /proprietary/i.test(s.reason)));
  });
});

describe('Ticket 32 — End-to-end runDiscovery with tree expansion, Stage 1/2 inspection, modes & bounds', () => {
  it('expands multi-skill viral repo, inspects marketplace & viral candidates, rejects slop, respects dryRun, and writes manifests on apply', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-t32-e2e-'));
    try {
      const registryDir = path.join(tmp, 'registry');
      const fixturesDir = path.join(tmp, 'fixtures');
      fs.mkdirSync(path.join(registryDir, 'skills'), { recursive: true });

      const SHA = 'b'.repeat(40);
      const mktGoodDir = path.join(fixturesDir, 'mkt-official');
      const viralGood1Dir = path.join(fixturesDir, 'viral-alpha');
      const viralGood2Dir = path.join(fixturesDir, 'viral-beta');
      const viralSlopDir = path.join(fixturesDir, 'viral-slop');

      writeHighCraftSkill(mktGoodDir, 'mkt-official');
      writeHighCraftSkill(viralGood1Dir, 'alpha-tool');
      writeHighCraftSkill(viralGood2Dir, 'beta-tool');
      writeLowCraftSlop(viralSlopDir);

      // Existing manifest so dedup filters duplicate sub-skill
      fs.writeFileSync(
        path.join(registryDir, 'skills/already-installed.json'),
        JSON.stringify({
          id: 'already-installed',
          type: 'skill',
          source: {
            repo: 'community/multi-kit',
            path: 'skills/already-installed',
            commit: SHA,
            license: 'MIT',
          },
          storefront: {
            displayName: 'Already Installed',
            category: 'everyday',
            tagline: 'Already present in registry so dedup skips it.',
            highlights: ['Verified', 'Pinned'],
            artifactSeed: 'layered-glass-planes',
          },
        }),
        'utf8'
      );

      const mockGithub = {
        async getHeadCommit(repo) {
          if (repo === 'anthropics/claude-plugins-official') {
            return { sha: SHA, branch: 'main', license: 'Apache-2.0', repoId: 1001, stars: 5000 };
          }
          if (repo === 'community/multi-kit') {
            return { sha: SHA, branch: 'main', license: 'MIT', repoId: 2001, stars: 400 };
          }
          return { sha: SHA, branch: 'main', license: 'MIT', repoId: 3001, stars: 90 };
        },
        async listSubdirs() {
          return [];
        },
        async listRepoTree(repo) {
          if (repo === 'community/multi-kit') {
            return {
              entries: [
                { type: 'blob', path: 'SKILL.md' },
                { type: 'blob', path: 'skills/already-installed/SKILL.md' },
                { type: 'blob', path: 'skills/alpha-tool/SKILL.md' },
                { type: 'blob', path: 'skills/beta-tool/SKILL.md' },
                { type: 'blob', path: 'skills/slop-tool/SKILL.md' },
              ],
              truncated: false,
            };
          }
          return { entries: [], truncated: false };
        },
      };

      const mockMaterialize = async (manifest) => {
        if (manifest.source.path === 'plugins/mkt-official') return { dirPath: mktGoodDir };
        if (manifest.source.path === 'skills/alpha-tool') return { dirPath: viralGood1Dir };
        if (manifest.source.path === 'skills/beta-tool') return { dirPath: viralGood2Dir };
        if (manifest.source.path === 'skills/slop-tool') return { dirPath: viralSlopDir };
        throw new Error(`Unexpected materialize path: ${manifest.source.path}`);
      };

      const sourcesConfig = {
        sources: [],
        marketplaces: [{ id: 'anthropic-official', repo: 'anthropics/claude-plugins-official', kind: 'anthropic-marketplace' }],
        viralScouts: { tierBBatchCap: 10, maxPerRepo: 10 },
      };

      const marketplaceFetcher = async () => ({
        candidates: [
          {
            id: 'mkt-official',
            type: 'plugin',
            repo: 'anthropics/claude-plugins-official',
            path: 'plugins/mkt-official',
            commit: SHA,
            license: 'Apache-2.0',
            isExternalMarketplaceRef: false,
            sourceTier: SOURCE_TIER_RANKS.FIRST_PARTY_CANONICAL,
            discoverySource: 'anthropics/claude-plugins-official',
            displayName: 'Mkt Official',
            tagline: 'Official verified marketplace plugin for everyday workflows.',
            marketplaceIds: {
              'grok-bot': '408',
              'grok-marketplace': 'stripe/stripe',
            },
          },
        ],
        skipped: [],
      });

      const viralScoutRunner = async () => ({
        candidates: [
          {
            id: 'multi-kit',
            type: 'skill',
            sourceKind: 'git',
            repo: 'community/multi-kit',
            path: '',
            license: 'MIT',
            stars: 400,
            velocity7d: 45,
            sourceTier: SOURCE_TIER_RANKS.INDEPENDENT_COMMUNITY_OSS,
            discoverySource: 'github-search:topic:agent-skills',
            discoveredVia: ['github-search:topic:agent-skills'],
          },
        ],
        skipped: [],
      });

      // 1. Dry-run: expands, deduplicates, inspects, rejects slop, writes ZERO files
      const dryReport = await runDiscovery({
        registryDir,
        sourcesConfig,
        github: mockGithub,
        materialize: mockMaterialize,
        marketplaceFetcher,
        viralScoutRunner,
        cacheRoot: path.join(tmp, 'cache'),
        preferExternalCli: false,
        mode: 'all',
        dryRun: true,
      });

      assert.equal(dryReport.marketplaceAccepted.length, 1);
      assert.equal(dryReport.viralBatch.length, 3, 'already-installed deduped; alpha, beta, slop remain');
      assert.equal(dryReport.additions.length, 3, 'mkt-official + alpha-tool + beta-tool pass; slop rejected');

      const byId = new Map(dryReport.additions.map((a) => [a.id, a]));
      assert.equal(byId.get('mkt-official').trustTier, 'A');
      assert.deepEqual(byId.get('mkt-official').manifest.install?.marketplaceIds, {
        'grok-bot': '408',
        'grok-marketplace': 'stripe/stripe',
      });
      assert.equal(byId.get('alpha-tool').trustTier, 'B');
      assert.equal(byId.get('alpha-tool').autoMergeEligible, false);
      assert.equal(byId.get('beta-tool').trustTier, 'B');
      assert.equal(byId.get('beta-tool').autoMergeEligible, false);
      assert.ok(dryReport.skipped.some((s) => s.id === 'slop-tool'));
      assert.equal(fs.existsSync(path.join(registryDir, 'skills/alpha-tool.json')), false);
      assert.equal(fs.existsSync(path.join(registryDir, 'plugins/mkt-official.json')), false);

      // 2. Mode separation: official-sync skips viralScoutRunner; viral-scout skips marketplaceFetcher
      let mktCalled = false;
      let viralCalled = false;
      await runDiscovery({
        registryDir,
        sourcesConfig,
        github: mockGithub,
        materialize: mockMaterialize,
        marketplaceFetcher: async () => {
          mktCalled = true;
          return { candidates: [], skipped: [] };
        },
        viralScoutRunner: async () => {
          viralCalled = true;
          return { candidates: [], skipped: [] };
        },
        cacheRoot: path.join(tmp, 'cache'),
        preferExternalCli: false,
        mode: 'official-sync',
        dryRun: true,
      });
      assert.equal(mktCalled, true);
      assert.equal(viralCalled, false);

      mktCalled = false;
      viralCalled = false;
      await runDiscovery({
        registryDir,
        sourcesConfig,
        github: mockGithub,
        materialize: mockMaterialize,
        marketplaceFetcher: async () => {
          mktCalled = true;
          return { candidates: [], skipped: [] };
        },
        viralScoutRunner: async () => {
          viralCalled = true;
          return { candidates: [], skipped: [] };
        },
        cacheRoot: path.join(tmp, 'cache'),
        preferExternalCli: false,
        mode: 'viral-scout',
        dryRun: true,
      });
      assert.equal(mktCalled, false);
      assert.equal(viralCalled, true);

      // 3. Enforce maxEvaluations bound
      const boundedReport = await runDiscovery({
        registryDir,
        sourcesConfig,
        github: mockGithub,
        materialize: mockMaterialize,
        marketplaceFetcher,
        viralScoutRunner,
        cacheRoot: path.join(tmp, 'cache'),
        preferExternalCli: false,
        maxEvaluations: 2,
        dryRun: true,
      });
      assert.equal(boundedReport.evaluations, 2);
      assert.equal(boundedReport.runtimeHalted, true);
      assert.ok(boundedReport.skipped.some((s) => s.kind === 'runtime' && /maxEvaluations/i.test(s.reason)));

      // 4. Enforce SpendCapExceededError halt cleanly mid-run
      let judgeCalls = 0;
      const spendHalted = await runDiscovery({
        registryDir,
        sourcesConfig,
        github: mockGithub,
        materialize: mockMaterialize,
        marketplaceFetcher,
        viralScoutRunner,
        cacheRoot: path.join(tmp, 'cache'),
        preferExternalCli: false,
        dryRun: true,
        judge: async ({ manifest }) => {
          judgeCalls += 1;
          if (judgeCalls === 2) {
            throw new SpendCapExceededError('Hard cap reached ($25)', {
              code: 'MONTHLY_HARD_STOP',
              snapshot: { monthlyUsd: 25, hardMonthlyUsd: 25 },
            });
          }
          return {
            securityVerdict: 'pass',
            rubric: { specificity: 82, structure: 82, portability: 82, completeness: 82, provenance: 82 },
            craftScore: 82,
            storefront: manifest.storefront,
          };
        },
      });
      assert.equal(spendHalted.budgetHalted, true);
      assert.equal(spendHalted.budgetHaltedCode, 'MONTHLY_HARD_STOP');
      assert.equal(spendHalted.additions.length, 1);

      // 5. Non-dry-run (dryRun: false) writes verified manifests to disk
      const appliedReport = await runDiscovery({
        registryDir,
        sourcesConfig,
        github: mockGithub,
        materialize: mockMaterialize,
        marketplaceFetcher,
        viralScoutRunner,
        cacheRoot: path.join(tmp, 'cache'),
        preferExternalCli: false,
        dryRun: false,
      });
      assert.equal(appliedReport.additions.length, 3);
      assert.equal(fs.existsSync(path.join(registryDir, 'plugins/mkt-official.json')), true);
      assert.equal(fs.existsSync(path.join(registryDir, 'skills/alpha-tool.json')), true);
      assert.equal(fs.existsSync(path.join(registryDir, 'skills/beta-tool.json')), true);
      assert.equal(fs.existsSync(path.join(registryDir, 'skills/slop-tool.json')), false);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('Ticket 32 — createGitHubClient, createMarketplaceFetcher, createViralScoutRunner & createFileQuotaStore', () => {
  it('extends createGitHubClient with repo metadata, getFileText, and listRepoTree', async () => {
    const requests = [];
    const mockFetch = async (url, opts) => {
      requests.push({ url, headers: opts?.headers || {} });
      if (url === 'https://api.github.com/repos/acme/demo') {
        return {
          ok: true,
          json: async () => ({
            id: 777,
            name: 'demo',
            description: 'Demo repo',
            default_branch: 'main',
            stargazers_count: 142,
            archived: false,
            license: { spdx_id: 'MIT' },
          }),
        };
      }
      if (url === 'https://api.github.com/repos/acme/demo/commits/main') {
        return { ok: true, json: async () => ({ sha: 'c'.repeat(40) }) };
      }
      if (url.includes('/contents/.claude-plugin/marketplace.json')) {
        return { ok: true, text: async () => '{"plugins":[]}' };
      }
      if (url.includes('/git/trees/')) {
        return {
          ok: true,
          json: async () => ({
            tree: [{ type: 'blob', path: 'skills/one/SKILL.md' }],
            truncated: false,
          }),
        };
      }
      return { ok: false, status: 404 };
    };

    const gh = createGitHubClient({ fetchImpl: mockFetch, token: '' });
    const head = await gh.getHeadCommit('acme/demo');
    assert.equal(head.sha, 'c'.repeat(40));
    assert.equal(head.stars, 142);
    assert.equal(head.name, 'demo');
    assert.equal(head.description, 'Demo repo');
    assert.equal(head.archived, false);

    const rawText = await gh.getFileText('acme/demo', '.claude-plugin/marketplace.json', head.sha);
    assert.equal(rawText, '{"plugins":[]}');
    const rawReq = requests.find((r) => r.url.includes('/contents/.claude-plugin/marketplace.json'));
    assert.equal(rawReq.headers.Accept, 'application/vnd.github.raw+json');

    const tree = await gh.listRepoTree('acme/demo', head.sha);
    assert.equal(tree.entries.length, 1);
    assert.equal(tree.truncated, false);
  });

  it('dispatches official marketplaces via createMarketplaceFetcher and catches per-marketplace errors gracefully', async () => {
    const SHA = 'd'.repeat(40);
    const mockGithub = {
      async getHeadCommit(repo) {
        if (repo === 'broken/marketplace') throw new Error('GitHub API HTTP 500');
        return { sha: SHA, branch: 'main', license: 'Apache-2.0', repoId: 900 };
      },
      async getFileText(repo, filePath) {
        if (repo === 'anthropics/claude-plugins-official') {
          return JSON.stringify({
            plugins: [
              { name: 'design-kit', source: './plugins/design-kit', description: 'Official design plugin.' },
            ],
          });
        }
        if (repo === 'google/skills' && filePath === 'index.json') {
          return JSON.stringify({
            skills: [{ name: 'gemini-helper', path: 'skills/gemini-helper', description: 'Official Gemini skill.' }],
          });
        }
        if (repo === 'google/skills' && filePath === '.claude-plugin/marketplace.json') {
          throw new Error('HTTP 404');
        }
        if (repo === 'xai-org/plugin-marketplace') {
          return JSON.stringify({
            plugins: [
              { name: 'grok-helper', source: './plugins/grok-helper', description: 'Official xAI plugin.' },
            ],
          });
        }
        throw new Error(`Unexpected file ${repo}/${filePath}`);
      },
    };

    const fetcher = createMarketplaceFetcher({ github: mockGithub });
    const res = await fetcher([
      {
        id: 'anthropic-official',
        repo: 'anthropics/claude-plugins-official',
        manifestPath: '.claude-plugin/marketplace.json',
        rootLicense: 'Apache-2.0',
        kind: 'anthropic-marketplace',
      },
      {
        id: 'broken-one',
        repo: 'broken/marketplace',
        manifestPath: '.claude-plugin/marketplace.json',
        kind: 'anthropic-marketplace',
      },
      {
        id: 'google-skills',
        repo: 'google/skills',
        indexPath: 'index.json',
        manifestPath: '.claude-plugin/marketplace.json',
        rootLicense: 'Apache-2.0',
        kind: 'google-skills-catalog',
      },
      {
        id: 'xai-marketplace',
        repo: 'xai-org/plugin-marketplace',
        manifestPath: '.claude-plugin/marketplace.json',
        rootLicense: 'Apache-2.0',
        kind: 'xai-marketplace',
      },
    ]);

    assert.deepEqual(
      res.candidates.map((c) => c.id),
      ['design-kit', 'gemini-helper', 'grok-helper']
    );
    assert.ok(res.skipped.some((s) => s.id === 'broken-one' && /HTTP 500/.test(s.reason)));
    assert.ok(res.skipped.some((s) => s.id === 'google-skills' && /HTTP 404/.test(s.reason)));
  });

  it('enforces blocked hosts, non-permissive licenses, per-scout error isolation, and atomic <=50/day file quota store', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-quota-test-'));
    try {
      const quotaPath = path.join(tmp, 'skillsmp-quota.json');
      const nowMs = Date.parse('2026-12-22T12:00:00Z');

      // 1. Atomic file quota persistence across instances + strict <= 50/day cap
      const store1 = createFileQuotaStore(quotaPath);
      const dayKey = 'skillsmp:2026-12-22';
      assert.equal(await store1.getCount(dayKey), 0);
      assert.equal(await store1.increment(dayKey, 49), 49);

      const store2 = createFileQuotaStore(quotaPath);
      assert.equal(await store2.getCount(dayKey), 49);
      const c50 = await store2.tryConsume(dayKey, SKILLSMP_DAILY_CAP, 1);
      assert.deepEqual(c50, { allowed: true, count: 50 });
      const c51 = await store2.tryConsume(dayKey, SKILLSMP_DAILY_CAP, 1);
      assert.deepEqual(c51, { allowed: false, count: 50 });

      let smpFetchCalls = 0;
      const exhausted = await scoutSkillsMp({
        quotaStore: store2,
        nowMs,
        queries: ['mcp'],
        fetchImpl: async () => {
          smpFetchCalls += 1;
          return { ok: true, json: async () => ({ skills: [] }) };
        },
      });
      assert.equal(smpFetchCalls, 0);
      assert.equal(exhausted.quotaExhausted, true);

      // Corrupt quota file fails closed
      const corruptPath = path.join(tmp, 'corrupt-quota.json');
      fs.writeFileSync(corruptPath, '{not valid json', 'utf8');
      const corruptStore = createFileQuotaStore(corruptPath);
      const corruptTry = await corruptStore.tryConsume(dayKey, 50, 1);
      assert.equal(corruptTry.allowed, false);

      // 2. createViralScoutRunner: blocked host -> 0 fetches; GPL rejected; HTTP error isolated; resolveRepo cached
      const headCalls = new Map();
      const mockGithub = {
        async getHeadCommit(repo) {
          headCalls.set(repo, (headCalls.get(repo) || 0) + 1);
          if (repo === 'community/gpl-tool') {
            return { sha: '1'.repeat(40), branch: 'main', license: 'GPL-3.0', repoId: 801, stars: 300, name: 'gpl-tool' };
          }
          if (repo === 'community/mit-tool') {
            return { sha: '2'.repeat(40), branch: 'main', license: 'MIT', repoId: 802, stars: 180, name: 'mit-tool', description: 'Helpful MIT tool.' };
          }
          return { sha: '3'.repeat(40), branch: 'main', license: 'Apache-2.0', repoId: 803, stars: 95, name: 'bsky-tool', description: 'Shared on Bluesky.' };
        },
      };

      let blockedHostFetched = false;
      const mockFetch = async (url) => {
        if (url.includes('smithery.ai')) {
          blockedHostFetched = true;
          throw new Error('Should never fetch excluded host');
        }
        if (url.startsWith('https://api.github.com/search/repositories')) {
          // Simulate GitHub Search rate limit HTTP 403 -> caught cleanly
          return { ok: false, status: 403 };
        }
        if (url.startsWith('https://hn.algolia.com/')) {
          return {
            ok: true,
            json: async () => ({
              hits: [
                { objectID: '1', points: 65, url: 'https://github.com/community/mit-tool', title: 'MIT Tool' },
                { objectID: '2', points: 90, url: 'https://github.com/community/gpl-tool', title: 'GPL Tool' },
              ],
            }),
          };
        }
        if (url.startsWith('https://public.api.bsky.app/')) {
          return {
            ok: true,
            json: async () => ({
              feed: [
                {
                  post: {
                    record: {
                      text: 'Check https://github.com/community/mit-tool and https://github.com/community/bsky-tool',
                    },
                  },
                },
              ],
            }),
          };
        }
        return { ok: false, status: 500 };
      };

      const freshQuota = createFileQuotaStore(path.join(tmp, 'fresh-quota.json'));
      const runner = createViralScoutRunner({
        github: mockGithub,
        fetchImpl: mockFetch,
        quotaStore: freshQuota,
        nowMs,
      });

      const res = await runner({
        githubQueries: ['topic:agent-skills'],
        blueskyHandles: ['skilltome.bsky.social'],
        skillsMpBaseUrl: 'https://smithery.ai/api/skills',
        skillsMpDailyCap: 50,
      });

      assert.equal(blockedHostFetched, false, 'Excluded host smithery.ai must never be fetched');
      assert.ok(res.skipped.some((s) => s.id === 'skillsmp' && /excluded/i.test(s.reason)));
      assert.ok(res.skipped.some((s) => s.id === 'community/gpl-tool' && /license/i.test(s.reason)));
      assert.ok(res.skipped.some((s) => /HTTP 403/.test(s.reason)));
      assert.deepEqual(
        res.candidates.map((c) => c.repo).sort(),
        ['community/bsky-tool', 'community/mit-tool', 'community/mit-tool']
      );
      // resolveRepo cached community/mit-tool across HN and Bluesky
      assert.equal(headCalls.get('community/mit-tool'), 1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
