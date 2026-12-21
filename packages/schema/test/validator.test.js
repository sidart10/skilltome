import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { validateCatalogIndex, validateManifest } from '../src/index.js';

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
