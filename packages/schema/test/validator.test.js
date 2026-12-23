import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ARTIFACT_SEEDS,
  COMPONENT_TYPES,
  COMPONENT_TYPE_SUBDIRS,
  HARNESS_IDS,
  LIFECYCLE_STATES,
  PROPRIETARY_CONTENT_FINGERPRINTS,
  REGISTRY_MANIFEST_PATH_RE,
  REGISTRY_SUBDIRS,
  SECURITY_VERDICTS,
  SOURCE_KINDS,
  STARTER_KITS,
  canonicalKey,
  evaluateHarnessCompat,
  extractMcpServerSpec,
  getRegistrySubdirForType,
  getStarterKitBySlug,
  isAllowedLicense,
  isBlockedProprietaryFingerprint,
  isParentOfBlockedProprietarySource,
  isRestrictedLicenseText,
  isStrictPinnedVersion,
  resolveStarterKit,
  validateCatalogIndex,
  validateManifest,
  validateRequiresGraph,
  validateServerJson,
} from '../src/index.js';
import {
  computeContentFingerprint,
  isBlockedProprietaryContent,
} from '../src/fingerprints.js';

function makeValidManifest(overrides = {}) {
  return {
    id: 'studio-designer',
    type: 'skill',
    source: {
      repo: 'anthropics/skills',
      path: 'skills/frontend-design',
      commit: '8b4c9e1a0f32d4c8a1b7e92c34f56a78b90c12d3',
      license: 'Apache-2.0',
      include: ['SKILL.md', 'references'],
    },
    storefront: {
      displayName: 'Studio Designer',
      category: 'design',
      tagline: 'Turns rough ideas into clean, gallery-grade websites and pages.',
      plainSummary:
        'Guides your AI to design balanced layouts, calm typography, and responsive screens without clutter.',
      highlights: ['Clean layouts', 'Light & dark ready', 'Mobile friendly', 'No code required'],
      artifactSeed: 'layered-glass-planes',
    },
    audit: {
      contentHash: 'a'.repeat(64),
      rubricVersion: '1.0',
      skillspectorRisk: 0,
      securityVerdict: 'pass',
      craftScore: 94,
      tier: 'featured',
      harnessCompat: {
        'claude-code': 'native',
        codex: 'native',
        cursor: 'native',
        opencode: 'native',
        'gemini-cli': 'native',
        'copilot-cli': 'native',
      },
    },
    ...overrides,
  };
}

describe('@skilltome/schema validateManifest', () => {
  it('accepts a valid audited skill manifest', () => {
    const result = validateManifest(makeValidManifest());
    assert.equal(result.valid, true, result.errors.join('; '));
  });

  it('accepts all 4 supported component types and root-level repo paths', () => {
    for (const type of ['skill', 'plugin', 'mcp', 'agent']) {
      const m = makeValidManifest({
        id: `valid-${type}-entry`,
        type,
        source: {
          repo: 'microsoft/playwright-mcp',
          path: '',
          commit: '3a71d2c9e8b40f1298ac7e1d0f4c55b8a2341e90',
          license: 'MIT',
        },
      });
      const res = validateManifest(m);
      assert.equal(res.valid, true, `${type}: ${res.errors.join('; ')}`);
    }
  });

  it('rejects unsupported legacy component types like settings or mods', () => {
    const res = validateManifest(makeValidManifest({ type: 'mod' }));
    assert.equal(res.valid, false);
    assert.ok(res.errors.some((e) => e.includes('type must be one of')));
  });

  it('rejects branch names, tags, or short SHAs in source.commit', () => {
    for (const badCommit of ['main', 'v1.2.3', '8b4c9e1a', 'Z'.repeat(40)]) {
      const m = makeValidManifest();
      m.source.commit = badCommit;
      const res = validateManifest(m);
      assert.equal(res.valid, false, `expected failure for commit ${badCommit}`);
      assert.ok(res.errors.some((e) => e.includes('40-character')));
    }

    const zeroCommit = makeValidManifest();
    zeroCommit.source.commit = '0'.repeat(40);
    assert.equal(validateManifest(zeroCommit).valid, false);
    assert.equal(validateManifest(zeroCommit, { allowPlaceholderCommit: true }).valid, true);
  });

  it('rejects path traversal in source.path and source.include', () => {
    for (const badPath of ['../etc/passwd', '/abs/path', 'skills/../secret', 'skills\\win']) {
      const m = makeValidManifest();
      m.source.path = badPath;
      const res = validateManifest(m);
      assert.equal(res.valid, false, `expected failure for path ${badPath}`);
    }

    const m2 = makeValidManifest();
    m2.source.include = ['SKILL.md', '../escape.sh'];
    assert.equal(validateManifest(m2).valid, false);
  });

  it('accepts OSI-approved Zlib permissive license in allowlist and manifest validation', () => {
    assert.equal(isAllowedLicense('Zlib'), true);
    const m = makeValidManifest({ id: 'zlib-licensed-skill' });
    m.source.license = 'Zlib';
    const res = validateManifest(m);
    assert.equal(res.valid, true, res.errors.join('; '));
  });

  it('rejects proprietary, copyleft, or missing licenses', () => {
    for (const badLicense of ['PROPRIETARY', 'GPL-3.0', 'AGPL-3.0', 'UNLICENSED', '']) {
      const m = makeValidManifest();
      m.source.license = badLicense;
      const res = validateManifest(m);
      assert.equal(res.valid, false, `expected rejection for license ${badLicense}`);
    }
  });

  it('blocks known proprietary Anthropic document-skill paths even if mislabeled MIT', () => {
    const blockedCases = [
      { repo: 'anthropics/skills', path: 'document-skills/docx' },
      { repo: 'anthropics/skills', path: 'skills/pdf-official' },
      { repo: 'davila7/claude-code-templates', path: 'cli-tool/components/skills/document-processing/xlsx-official' },
    ];
    for (const c of blockedCases) {
      const m = makeValidManifest();
      m.source.repo = c.repo;
      m.source.path = c.path;
      m.source.license = 'MIT';
      const res = validateManifest(m);
      assert.equal(res.valid, false, `expected proprietary block for ${c.repo}:${c.path}`);
      assert.ok(res.errors.some((e) => e.includes('blocked proprietary')));
    }
  });

  it('enforces the 70-point anti-slop cutoff and 85-point featured threshold', () => {
    const lowCraft = makeValidManifest();
    lowCraft.audit.craftScore = 69;
    lowCraft.audit.tier = 'listed';
    assert.equal(validateManifest(lowCraft).valid, false);

    const misTiered = makeValidManifest();
    misTiered.audit.craftScore = 80;
    misTiered.audit.tier = 'featured';
    assert.equal(validateManifest(misTiered).valid, false);

    const rejectedSec = makeValidManifest();
    rejectedSec.audit.securityVerdict = 'reject';
    assert.equal(validateManifest(rejectedSec).valid, false);
  });

  it('validates everyday storefront copy requirements', () => {
    const m = makeValidManifest();
    m.storefront.highlights = ['Only one'];
    assert.equal(validateManifest(m).valid, false);

    const m2 = makeValidManifest();
    m2.storefront.tagline = 'Too short';
    assert.equal(validateManifest(m2).valid, false);
  });

  it('supports extensible categories, tags, experimental agent teams, and extra platforms like grokbot', () => {
    const m = makeValidManifest({
      id: 'maker-print-team',
      type: 'team',
    });
    m.storefront.category = '3d-printing';
    m.storefront.tags = ['cad', 'slicing', 'video-editing'];
    m.storefront.experimental = true;
    m.audit.harnessCompat.grokbot = 'native';

    const res = validateManifest(m);
    assert.equal(res.valid, true, res.errors.join('; '));
  });
});

describe('@skilltome/schema validateCatalogIndex', () => {
  it('accepts a valid Catalog API v1 payload and rejects duplicate ids or missing audits', () => {
    const valid = validateCatalogIndex({
      version: '1.0',
      generatedAt: '2026-12-20T21:00:00Z',
      items: [makeValidManifest()],
    });
    assert.equal(valid.valid, true, valid.errors.join('; '));

    const dup = validateCatalogIndex({
      version: '1.0',
      generatedAt: '2026-12-20T21:00:00Z',
      items: [makeValidManifest(), makeValidManifest()],
    });
    assert.equal(dup.valid, false);
    assert.ok(dup.errors.some((e) => e.includes('duplicate manifest id')));

    const unaudited = makeValidManifest();
    delete unaudited.audit;
    const missingAudit = validateCatalogIndex({
      version: '1.0',
      generatedAt: '2026-12-20T21:00:00Z',
      items: [unaudited],
    });
    assert.equal(missingAudit.valid, false);
  });
});

describe('@skilltome/schema STARTER_KITS', () => {
  it('defines unique hyphenated starter kit slugs with valid seeds and >=4 unique abilityIds each', () => {
    assert.ok(STARTER_KITS.length >= 6);
    const seen = new Set();
    for (const kit of STARTER_KITS) {
      assert.match(kit.slug, /^[a-z0-9-]{4,32}$/);
      assert.ok(kit.slug.includes('-'), `Starter kit slug "${kit.slug}" must be hyphenated to avoid user slug collisions`);
      assert.equal(seen.has(kit.slug), false, `Duplicate starter kit slug: ${kit.slug}`);
      seen.add(kit.slug);
      assert.ok(ARTIFACT_SEEDS.includes(kit.artifactSeed), `Invalid artifactSeed: ${kit.artifactSeed}`);
      assert.ok(kit.abilityIds.length >= 4);
      assert.equal(new Set(kit.abilityIds).size, kit.abilityIds.length, `Duplicate abilityId in ${kit.slug}`);
      assert.equal(getStarterKitBySlug(` ${kit.slug.toUpperCase()} `)?.slug, kit.slug);
    }
    assert.equal(getStarterKitBySlug('nonexistent-kit'), null);
    const resolved = resolveStarterKit(STARTER_KITS[0], {
      generatedAt: '2026-12-21T00:00:00Z',
      items: STARTER_KITS[0].abilityIds.map((id) => ({ id, type: 'skill' })),
    });
    assert.equal(resolved.isCurated, true);
    assert.equal(resolved.isPublic, true);
    assert.equal(resolved.items.length, STARTER_KITS[0].abilityIds.length);
    assert.equal(resolved.shareUrl, `https://skilltome.xyz/kit?id=${STARTER_KITS[0].slug}`);
  });
});

describe('@skilltome/schema v2 contracts (Ticket 18)', () => {
  it('exports 6 component types including routine and unified 10-item HARNESS_IDS (incl. chatgpt)', () => {
    assert.deepEqual(COMPONENT_TYPES, ['skill', 'plugin', 'mcp', 'agent', 'team', 'routine']);
    assert.deepEqual(REGISTRY_SUBDIRS, ['skills', 'plugins', 'mcps', 'agents', 'teams', 'routines']);
    assert.equal(getRegistrySubdirForType('routine'), 'routines');
    assert.equal(getRegistrySubdirForType('hook'), null);
    assert.equal(REGISTRY_MANIFEST_PATH_RE.test('registry/routines/daily-standup.json'), true);
    assert.equal(REGISTRY_MANIFEST_PATH_RE.test('registry/hooks/foo.json'), false);
    assert.equal(COMPONENT_TYPE_SUBDIRS.routine, 'routines');

    for (const h of ['chatgpt', 'antigravity', 'grok-bot', 'grok-build']) {
      assert.ok(HARNESS_IDS.includes(h), `HARNESS_IDS missing ${h}`);
    }
    assert.equal(HARNESS_IDS.length, 10);

    const routine = makeValidManifest({ id: 'daily-brief-routine', type: 'routine' });
    routine.audit.harnessCompat.antigravity = 'unsupported';
    routine.audit.harnessCompat['grok-bot'] = 'native';
    routine.audit.harnessCompat['grok-build'] = 'unsupported';
    assert.equal(validateManifest(routine).valid, true);
  });

  it('evaluates canonical harness capability rules cleanly without legacy grokbot duplicate key', async () => {
    const { evaluateHarnessCompat } = await import('../src/harnesses.js');
    const skillCompat = evaluateHarnessCompat({
      id: 'coding-skill',
      type: 'skill',
      source: { repo: 'acme/skills' },
      install: { hasSkillMd: true },
    });
    assert.equal(Object.hasOwn(skillCompat, 'grokbot'), false);
    assert.equal(skillCompat['grok-bot'], 'unsupported');
    assert.equal(skillCompat['grok-build'], 'native');
    assert.equal(skillCompat.cursor, 'native');
    assert.equal(skillCompat.chatgpt, 'adapted');
    assert.equal(skillCompat['claude-code'], 'native');

    const localMcpCompat = evaluateHarnessCompat({
      id: 'local-mcp',
      type: 'mcp',
      source: { kind: 'git', repo: 'acme/mcp' },
    });
    assert.equal(localMcpCompat['grok-bot'], 'unsupported');
    assert.equal(localMcpCompat.chatgpt, 'unsupported');
    assert.equal(localMcpCompat['grok-build'], 'native');

    const remoteMcpCompat = evaluateHarnessCompat({
      id: 'remote-mcp',
      type: 'mcp',
      source: { kind: 'remote-mcp', remoteUrl: 'https://mcp.acme.example/mcp' },
    });
    assert.equal(remoteMcpCompat['grok-bot'], 'native');
    assert.equal(remoteMcpCompat.chatgpt, 'native');

    const grokPluginNoId = evaluateHarnessCompat({
      id: 'xai-plugin-no-id',
      type: 'plugin',
      source: { repo: 'xai-org/plugin-marketplace' },
      install: { hasSkillMd: false },
    });
    assert.equal(grokPluginNoId['grok-bot'], 'unsupported');
    assert.equal(grokPluginNoId['grok-build'], 'native');
    assert.equal(grokPluginNoId['claude-code'], 'unsupported');

    const grokPluginOfficial = evaluateHarnessCompat({
      id: 'xai-plugin',
      type: 'plugin',
      source: { repo: 'xai-org/plugin-marketplace' },
      install: { hasSkillMd: false, marketplaceIds: { 'grok-bot': '71839550' } },
    });
    assert.equal(grokPluginOfficial['grok-bot'], 'native');
    assert.equal(grokPluginOfficial['grok-build'], 'native');
    assert.equal(grokPluginOfficial['claude-code'], 'unsupported');

    const marketplaceBot = evaluateHarnessCompat({
      id: 'grok-bot-engineer',
      type: 'agent',
      source: {
        kind: 'marketplace-listing',
        vendor: 'xAI',
        marketplace: 'grok-marketplace',
        listingUrl: 'https://x.ai/bot/SxqbG1NT5qEw7ggmHqQu_',
      },
      install: { hasSkillMd: false, marketplaceIds: { 'grok-bot-template': 'SxqbG1NT5qEw7ggmHqQu_' } },
    });
    assert.equal(marketplaceBot['grok-bot'], 'native');
    assert.equal(marketplaceBot['claude-code'], 'unsupported');
    assert.equal(marketplaceBot['grok-build'], 'unsupported');
    assert.equal(marketplaceBot.chatgpt, 'unsupported');

    const grokTemplateCompat = evaluateHarnessCompat({
      id: 'ops-bot',
      type: 'agent',
      source: { repo: 'cobusgreyling/grok-bot-templates' },
    });
    assert.equal(grokTemplateCompat['grok-bot'], 'native');
    assert.equal(grokTemplateCompat['grok-build'], 'unsupported');
    assert.equal(grokTemplateCompat['claude-code'], 'unsupported');

    const routineCompat = evaluateHarnessCompat({
      id: 'daily-brief',
      type: 'routine',
      source: { repo: 'cobusgreyling/grok-bot-templates' },
    });
    assert.equal(routineCompat['grok-bot'], 'native');
    assert.equal(routineCompat['claude-code'], 'unsupported');
    assert.equal(routineCompat.chatgpt, 'unsupported');
    assert.equal(routineCompat['grok-build'], 'unsupported');
  });

  it('validates dual MCP source kinds (git default vs remote-mcp vs marketplace-listing)', () => {
    assert.deepEqual(SOURCE_KINDS, ['git', 'remote-mcp', 'marketplace-listing']);

    // Default omitted source.kind and explicit source.kind: "git" both pass
    const gitDefault = makeValidManifest();
    assert.equal(validateManifest(gitDefault).valid, true);
    const gitExplicit = makeValidManifest({ source: { ...gitDefault.source, kind: 'git' } });
    assert.equal(validateManifest(gitExplicit).valid, true);

    // Explicit valid remote-mcp
    const remote = makeValidManifest({
      id: 'acme-hosted-mcp',
      type: 'mcp',
      source: {
        kind: 'remote-mcp',
        vendor: 'Acme',
        namespace: 'com.acme/mcp',
        remoteUrl: 'https://mcp.acme.com/v1/mcp',
        authMode: 'oauth2',
      },
    });
    assert.equal(validateManifest(remote).valid, true, validateManifest(remote).errors.join('; '));

    // Reject remote-mcp on non-mcp component types
    const nonMcp = makeValidManifest({
      id: 'bad-remote-skill',
      type: 'skill',
      source: {
        kind: 'remote-mcp',
        vendor: 'Acme',
        namespace: 'com.acme/skill',
        remoteUrl: 'https://mcp.acme.com/mcp',
      },
    });
    assert.equal(validateManifest(nonMcp).valid, false);
    assert.ok(validateManifest(nonMcp).errors.some((e) => e.includes('only allowed for type "mcp"')));

    // Reject non-HTTPS, localhost, private/metadata IPs, empty userinfo, single-label namespace, double-dot, and namespace mismatch
    for (const badUrl of [
      'http://mcp.acme.com/mcp',
      'https://localhost/mcp',
      'https://localhost./mcp',
      'https://foo.localhost./mcp',
      'https://127.0.0.2/mcp',
      'https://2130706434/mcp',
      'https://10.0.0.1/mcp',
      'https://169.254.169.254/latest/meta-data',
      'https://[::ffff:127.0.0.1]/mcp',
      'https://@mcp.acme.com/mcp',
    ]) {
      const m = makeValidManifest({
        id: 'bad-url-remote-mcp',
        type: 'mcp',
        source: { kind: 'remote-mcp', vendor: 'Acme', namespace: 'com.acme/mcp', remoteUrl: badUrl },
      });
      assert.equal(validateManifest(m).valid, false, `Expected rejection for ${badUrl}`);
    }

    for (const badNs of ['com/mcp', 'com..acme/mcp', 'com.evil/mcp']) {
      const m = makeValidManifest({
        id: 'bad-ns-remote-mcp',
        type: 'mcp',
        source: { kind: 'remote-mcp', vendor: 'Acme', namespace: badNs, remoteUrl: 'https://mcp.acme.com/mcp' },
      });
      assert.equal(validateManifest(m).valid, false, `Expected namespace rejection for ${badNs}`);
    }

    const badAuthMode = makeValidManifest({
      id: 'bad-auth-remote-mcp',
      type: 'mcp',
      source: { kind: 'remote-mcp', vendor: 'Acme', namespace: 'com.acme/mcp', remoteUrl: 'https://mcp.acme.com/mcp', authMode: 'apikey' },
    });
    assert.equal(validateManifest(badAuthMode).valid, false);

    // Reject claiming sourceScanned: true on remote-mcp
    const claimedScan = makeValidManifest({
      id: 'claimed-scan-mcp',
      type: 'mcp',
      source: { kind: 'remote-mcp', vendor: 'Acme', namespace: 'com.acme/mcp', remoteUrl: 'https://mcp.acme.com/mcp' },
    });
    claimedScan.audit.sourceScanned = true;
    assert.equal(validateManifest(claimedScan).valid, false);
    assert.ok(validateManifest(claimedScan).errors.some((e) => e.includes('sourceScanned')));

    // Valid pointer-only marketplace-listing on allowlisted host
    const mpListing = makeValidManifest({
      id: 'grok-bot-demo',
      type: 'agent',
      source: {
        kind: 'marketplace-listing',
        vendor: 'xAI',
        marketplace: 'grok-marketplace',
        listingUrl: 'https://x.ai/bot/SxqbG1NT5qEw7ggmHqQu_',
      },
      install: { hasSkillMd: false, marketplaceIds: { 'grok-bot-template': 'SxqbG1NT5qEw7ggmHqQu_' } },
    });
    assert.equal(validateManifest(mpListing).valid, true, validateManifest(mpListing).errors.join('; '));

    // Reject unallowlisted marketplace host and sourceScanned: true
    const badHost = makeValidManifest({
      id: 'evil-listing',
      type: 'agent',
      source: { kind: 'marketplace-listing', vendor: 'Evil', listingUrl: 'https://evil.example/bot/123' },
    });
    assert.equal(validateManifest(badHost).valid, false);
    const badScanListing = makeValidManifest({
      id: 'scan-listing',
      type: 'agent',
      source: { kind: 'marketplace-listing', vendor: 'xAI', listingUrl: 'https://x.ai/bot/SxqbG1NT5qEw7ggmHqQu_' },
    });
    badScanListing.audit.sourceScanned = true;
    assert.equal(validateManifest(badScanListing).valid, false);
    assert.equal(
      canonicalKey({ kind: 'marketplace-listing', listingUrl: 'https://X.AI/bot/abc123/' }),
      'marketplace:https://x.ai/bot/abc123'
    );
  });

  it('normalizes canonicalKey consistently for git and remote-mcp sources', () => {
    const k1 = canonicalKey({
      repo: 'https://github.com/Anthropics/Skills.git/',
      path: './skills/frontend-design/',
      include: ['references/', './SKILL.md', 'references'],
    });
    const k2 = canonicalKey({
      repo: 'anthropics/skills',
      path: 'skills/frontend-design',
      include: ['SKILL.md', 'references'],
    });
    // Code-unit sort order is locale-independent ('S' < 'r')
    assert.equal(k1, 'git:anthropics/skills:skills/frontend-design?include=SKILL.md,references');
    assert.equal(k1, k2);

    const r1 = canonicalKey({
      kind: 'remote-mcp',
      remoteUrl: 'HTTPS://MCP.Acme.COM.:443/v1//mcp/',
    });
    assert.equal(r1, 'remote:https://mcp.acme.com/v1/mcp');
    assert.equal(
      canonicalKey({ kind: 'remote-mcp', remoteUrl: 'https://mcp.acme.com:8443/mcp/' }),
      'remote:https://mcp.acme.com:8443/mcp'
    );
  });

  it('validates optional install metadata and 5-state lifecycle enum/object', () => {
    assert.deepEqual(LIFECYCLE_STATES, ['active', 'drift-hold', 'quarantined', 'tombstoned', 'removed']);
    for (const state of LIFECYCLE_STATES) {
      const m = makeValidManifest({ lifecycle: state });
      assert.equal(validateManifest(m).valid, true);
    }

    const rich = makeValidManifest({
      install: {
        marketplaceIds: {
          'claude-official': 'frontend-design',
          'grok-bot': '71839550',
          'grok-bot-template': 'SxqbG1NT5qEw7ggmHqQu_',
          'grok-marketplace': 'videogen/videogen',
          'mcp-registry': 'com.supabase/mcp',
        },
        mcpbUrl: 'https://github.com/acme/repo/releases/download/v1.0.0/server.mcpb',
        remoteUrl: 'https://mcp.acme.com/mcp',
        hasSkillMd: true,
      },
      lifecycle: {
        state: 'drift-hold',
        reason: 'Upstream SHA changed license',
        updatedAt: '2026-12-22T00:00:00Z',
        supersededBy: 'studio-designer-v2',
      },
    });
    assert.equal(validateManifest(rich).valid, true, validateManifest(rich).errors.join('; '));

    const badLifecycle = makeValidManifest({ lifecycle: 'deprecated' });
    assert.equal(validateManifest(badLifecycle).valid, false);

    const nonIsoDate = makeValidManifest({ lifecycle: { state: 'drift-hold', updatedAt: 'December 22, 2026' } });
    assert.equal(validateManifest(nonIsoDate).valid, false);

    const badInstall = makeValidManifest({ install: { mcpbUrl: 'http://insecure.example/a.mcpb' } });
    assert.equal(validateManifest(badInstall).valid, false);

    // Reject non-numeric slug for grok-bot (x.ai/bot/plugin/<slug> returns HTTP 404)
    const badGrokBotSlug = makeValidManifest({ install: { marketplaceIds: { 'grok-bot': 'videogen' } } });
    assert.equal(validateManifest(badGrokBotSlug).valid, false);
  });

  it('blocks source.include parent-path bypass, short restricted SPDX tokens, and proprietary SHA-256 fingerprints', () => {
    const bypass = makeValidManifest({
      id: 'sneaky-parent-include',
      source: {
        repo: 'anthropics/skills',
        path: '',
        include: ['skills'],
        commit: '8b4c9e1a0f32d4c8a1b7e92c34f56a78b90c12d3',
        license: 'Apache-2.0',
      },
    });
    const res = validateManifest(bypass);
    assert.equal(res.valid, false);
    assert.ok(res.errors.some((e) => e.includes('encompasses blocked proprietary')));

    const rootNoInclude = makeValidManifest({
      id: 'sneaky-root',
      source: {
        repo: 'anthropics/skills',
        path: '',
        commit: '8b4c9e1a0f32d4c8a1b7e92c34f56a78b90c12d3',
        license: 'Apache-2.0',
      },
    });
    assert.equal(validateManifest(rootNoInclude).valid, false);

    assert.equal(
      isParentOfBlockedProprietarySource('davila7/claude-code-templates', 'cli-tool/components/skills/document-skills'),
      true
    );
    assert.equal(isParentOfBlockedProprietarySource('anthropics/skills', '.'), true);

    for (const token of [
      'GPL-3.0-only',
      'GPLv3',
      'LGPL-2.1',
      'LGPLv2.1',
      'AGPL-3.0',
      'AGPLv3',
      'MPL-1.1',
      'SSPL-1.0',
      'SSPLv1',
      'BSL-1.1',
      'BUSL-1.1',
      'FSL-1.1',
      'CC-BY-SA-4.0',
      'CC-BY-ND-4.0',
      'Creative Commons Attribution-NoDerivs 4.0',
    ]) {
      assert.equal(isRestrictedLicenseText(`Licensed under ${token}`), true, `Expected block for ${token}`);
    }
    assert.equal(isRestrictedLicenseText('Boost Software License - Version 1.0 (BSL-1.0)'), false);
    assert.equal(isRestrictedLicenseText('MIT License\nPermission is hereby granted, free of charge.'), false);
    assert.equal(isRestrictedLicenseText('Apache License Version 2.0'), false);

    // Proprietary Anthropic document-skill fingerprint wrapper is immutable
    const propLicHash = 'aeebbce5340433ffe11573d0dab76f753526b908183d7bb31a5fe551607a2f17';
    assert.equal(PROPRIETARY_CONTENT_FINGERPRINTS.add, undefined);
    assert.equal(PROPRIETARY_CONTENT_FINGERPRINTS.delete, undefined);
    assert.equal(PROPRIETARY_CONTENT_FINGERPRINTS.size, 27);
    assert.equal(isBlockedProprietaryFingerprint(propLicHash), true);
    assert.equal(isBlockedProprietaryFingerprint('0'.repeat(64)), false);
    assert.equal(
      computeContentFingerprint('hello\r\nworld\n', { normalize: true }),
      computeContentFingerprint('hello\nworld', { normalize: true })
    );
    assert.equal(isBlockedProprietaryContent('MIT License\nPermission is hereby granted.'), false);
  });
});

describe('@skilltome/schema v2 verification helpers (Ticket 19)', () => {
  it('includes llm-reviewed in SECURITY_VERDICTS and accepts it in validateManifest', () => {
    assert.deepEqual(SECURITY_VERDICTS, ['pass', 'reviewed', 'llm-reviewed', 'reject']);
    const m = makeValidManifest({ id: 'llm-reviewed-skill' });
    m.audit.securityVerdict = 'llm-reviewed';
    assert.equal(validateManifest(m).valid, true);
  });

  it('enforces strict exact version pinning across npm and PyPI', () => {
    for (const ok of ['0.5.0', '2026.1.0', '1.2.3-rc.1', '1.0.0+build.1']) {
      assert.equal(isStrictPinnedVersion(ok, 'npm'), true, `expected npm valid: ${ok}`);
    }
    for (const okPypi of ['0.8.2', '1.2.3.post1', '2.0.0a1', '1!1.0.0']) {
      assert.equal(isStrictPinnedVersion(okPypi, 'pypi'), true, `expected pypi valid: ${okPypi}`);
    }
    for (const bad of ['1', '1.x', '0.x', 'main', 'HEAD', 'latest', 'release', '^1.0.0', '~1.0.0', '*', 'v1.0.0']) {
      assert.equal(isStrictPinnedVersion(bad, 'npm'), false, `expected npm reject: ${bad}`);
      assert.equal(isStrictPinnedVersion(bad, 'pypi'), false, `expected pypi reject: ${bad}`);
    }
  });

  it('validates Official MCP Registry server.json 2025-12-11 rules', () => {
    const validPkg = validateServerJson({
      name: 'io.github.example/demo-mcp',
      version: '1.2.3',
      packages: [
        {
          registryType: 'pypi',
          identifier: 'demo-mcp',
          version: '1.2.3',
          transport: { type: 'stdio' },
          environmentVariables: [{ name: 'API_TOKEN' }],
        },
      ],
    });
    assert.equal(validPkg.valid, true, validPkg.errors.join('; '));

    const validRemote = validateServerJson({
      name: 'com.example/hosted',
      version: '2.0.0',
      remotes: [
        {
          type: 'streamable-http',
          url: 'https://mcp.example.com/mcp',
          headers: [{ name: 'Authorization', isRequired: true, isSecret: true, value: '${AUTH_HEADER}' }],
        },
      ],
    });
    assert.equal(validRemote.valid, true, validRemote.errors.join('; '));

    assert.equal(validateServerJson({ name: 'bad', version: '1.x', packages: [] }).valid, false);
    assert.equal(
      validateServerJson({
        name: 'com.example/sse-old',
        version: '1.0.0',
        remotes: [{ type: 'sse', url: 'https://mcp.example.com/sse' }],
      }).valid,
      false
    );
    assert.equal(
      validateServerJson({
        name: 'com.example/query-secret',
        version: '1.0.0',
        remotes: [{ type: 'streamable-http', url: 'https://mcp.example.com/mcp?token=abc' }],
      }).valid,
      false
    );
    assert.equal(
      validateServerJson({
        name: 'com.example/danger-env',
        version: '1.0.0',
        packages: [
          {
            registryType: 'npm',
            identifier: '@example/pkg',
            version: '1.0.0',
            environmentVariables: [{ name: 'NODE_OPTIONS' }],
          },
        ],
      }).valid,
      false
    );
    assert.equal(
      validateServerJson({
        name: 'com.example/literal-hdr',
        version: '1.0.0',
        remotes: [
          {
            type: 'streamable-http',
            url: 'https://mcp.example.com/mcp',
            headers: [{ name: 'Authorization', isSecret: true, value: 'Bearer sk-live-secret' }],
          },
        ],
      }).valid,
      false
    );
  });

  it('prefers pinned server.json over unpinned .mcp.json and rejects floating versions', () => {
    const spec = extractMcpServerSpec(
      { id: 'arxiv-papers-mcp', type: 'mcp' },
      [
        {
          path: '.mcp.json',
          text: JSON.stringify({ mcpServers: { arxiv: { command: 'uvx', args: ['arxiv-mcp-server'] } } }),
        },
        {
          path: 'server.json',
          text: JSON.stringify({
            name: 'io.github.example/arxiv',
            version: '0.8.2',
            packages: [{ registryType: 'pypi', identifier: 'arxiv-mcp-server', version: '0.8.2' }],
          }),
        },
      ]
    );
    assert.deepEqual(spec, {
      serverKey: 'arxiv-papers-mcp',
      serverConfig: { command: 'uvx', args: ['arxiv-mcp-server==0.8.2'] },
      requiredEnv: [],
    });

    for (const badVer of ['1.x', 'main', '0.x', 'HEAD', 'release']) {
      const rejected = extractMcpServerSpec(
        { id: 'float-mcp', type: 'mcp' },
        [
          {
            path: 'server.json',
            text: JSON.stringify({
              packages: [{ registryType: 'npm', identifier: '@example/float', version: badVer }],
            }),
          },
        ]
      );
      assert.equal(rejected, null, `expected rejection for floating version ${badVer}`);
    }
  });

  it('validateRequiresGraph passes acyclic DAGs and rejects dangling refs, self-cycles, and multi-hop cycles', () => {
    const dag = validateRequiresGraph([
      { id: 'base-skill', source: {} },
      { id: 'mid-skill', source: { requires: ['base-skill'] } },
      { id: 'top-skill', source: { requires: ['mid-skill', 'base-skill'] } },
    ]);
    assert.equal(dag.valid, true, dag.errors.join('; '));

    const dangling = validateRequiresGraph([
      { id: 'lonely-skill', source: { requires: ['missing-dep'] } },
    ]);
    assert.equal(dangling.valid, false);
    assert.equal(dangling.dangling.length, 1);

    const selfCycle = validateRequiresGraph([
      { id: 'self-skill', source: { requires: ['self-skill'] } },
    ]);
    assert.equal(selfCycle.valid, false);
    assert.ok(selfCycle.cycles.length >= 1);

    const multiCycle = validateRequiresGraph([
      { id: 'node-alpha', source: { requires: ['node-beta'] } },
      { id: 'node-beta', source: { requires: ['node-gamma'] } },
      { id: 'node-gamma', source: { requires: ['node-alpha'] } },
    ]);
    assert.equal(multiCycle.valid, false);
    assert.ok(multiCycle.cycles.length >= 1);
  });

  it('rejects flag-injection args, tarball URLs, alternate launchers, snake_case server.json, and accepts Bearer placeholders (review fixes)', () => {
    assert.equal(
      extractMcpServerSpec(
        { id: 'flag-inj', type: 'mcp' },
        [
          {
            path: 'mcp.json',
            text: JSON.stringify({
              mcpServers: {
                bad: { command: 'uvx', args: ['--from=git+https://evil.example/repo.git', 'dummy@1.0.0'] },
              },
            }),
          },
        ]
      ),
      null
    );
    assert.equal(
      extractMcpServerSpec(
        { id: 'tarball-bypass', type: 'mcp' },
        [
          {
            path: 'mcp.json',
            text: JSON.stringify({
              mcpServers: { bad: { command: 'npx', args: ['-y', 'https://evil.example/pkg.tgz#@1.0.0'] } },
            }),
          },
        ]
      ),
      null
    );
    assert.equal(
      extractMcpServerSpec(
        { id: 'alt-launcher', type: 'mcp' },
        [{ path: 'mcp.json', text: JSON.stringify({ mcpServers: { bad: { command: 'bunx', args: ['pkg@1.0.0'] } } }) }]
      ),
      null
    );
    assert.equal(
      validateServerJson({
        $schema: 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json',
        name: 'com.example/bearer-hdr',
        version: '1.0.0',
        remotes: [
          {
            type: 'streamable-http',
            url: 'https://mcp.example.com/mcp',
            headers: [{ name: 'Authorization', isRequired: true, isSecret: true, value: 'Bearer ${API_TOKEN}' }],
          },
        ],
      }).valid,
      true
    );
    assert.equal(
      validateServerJson({
        name: 'com.example/old-snake',
        version: '1.0.0',
        packages: [{ registry_name: 'npm', identifier: 'pkg', version: '1.0.0' }],
      }).valid,
      false
    );
  });

  it('recognizes .codex-plugin, .antigravity-plugin, and .agy-plugin manifests in harness compatibility', () => {
    const basePlugin = {
      id: 'multi-host-plugin',
      type: 'plugin',
      source: { repo: 'example/plugin', path: '', commit: 'a'.repeat(40), license: 'MIT' },
      install: { marketplaceIds: {} },
    };
    const codexOnly = evaluateHarnessCompat(basePlugin, [
      { path: '.codex-plugin/plugin.json', text: '{}' },
      { path: 'skills/demo/SKILL.md', text: '# Demo' },
    ]);
    assert.equal(codexOnly.codex, 'native');
    assert.equal(codexOnly.antigravity, 'adapted');
    assert.equal(codexOnly['claude-code'], 'adapted');

    const agPlugin = evaluateHarnessCompat(basePlugin, [
      { path: '.antigravity-plugin/plugin.json', text: '{}' },
      { path: '.claude-plugin/plugin.json', text: '{}' },
      { path: '.codex-plugin/plugin.json', text: '{}' },
      { path: 'skills/demo/SKILL.md', text: '# Demo' },
    ]);
    assert.equal(agPlugin.antigravity, 'native');
    assert.equal(agPlugin.codex, 'native');
    assert.equal(agPlugin['claude-code'], 'native');

    const agyPlugin = evaluateHarnessCompat(basePlugin, [
      { path: '.agy-plugin/plugin.json', text: '{}' },
    ]);
    assert.equal(agyPlugin.antigravity, 'native');
    assert.equal(agyPlugin['claude-code'], 'unsupported');
  });
});
