import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  isAllowedLicense,
  isBlockedProprietarySource,
  validateCatalogIndex,
  validateManifest,
} from '@skilltome/schema';
import { buildEverydayBundles, compileCatalog, loadRegistryManifests } from '../src/compile.js';
import { detectChangedRegistryFiles, inspectManifestFiles } from '../src/pr-inspect.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(__dirname, '../../..');
const registryDir = path.join(appRoot, 'registry');
const catalogPath = path.join(appRoot, 'apps/web/src/data/catalog.json');

describe('@skilltome/catalog curated seed & compiler', () => {
  it('stores 50-100 valid SHA-pinned pointer manifests in registry/ with zero proprietary licenses', () => {
    const entries = loadRegistryManifests(registryDir);
    assert.ok(
      entries.length >= 50 && entries.length <= 100,
      `Expected 50-100 curated pointer manifests in registry/, found ${entries.length}`
    );

    const seen = new Set();
    for (const { filePath, manifest } of entries) {
      const check = validateManifest(manifest);
      assert.equal(check.valid, true, `${filePath} invalid: ${check.errors.join('; ')}`);
      assert.equal(
        isAllowedLicense(manifest.source.license),
        true,
        `${manifest.id} has disallowed license ${manifest.source.license}`
      );
      assert.equal(
        isBlockedProprietarySource(manifest.source.repo, manifest.source.path),
        false,
        `${manifest.id} points to a blocked proprietary source`
      );
      assert.equal(seen.has(manifest.id), false, `Duplicate registry id: ${manifest.id}`);
      seen.add(manifest.id);
    }
  });

  it('compiles a valid Catalog API v1 index with 50-100 verified abilities across all 4 types and 5 categories', () => {
    const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
    const check = validateCatalogIndex(catalog);
    assert.equal(check.valid, true, `Catalog API v1 invalid: ${check.errors.join('; ')}`);
    assert.ok(
      catalog.items.length >= 50 && catalog.items.length <= 100,
      `Expected 50-100 published items in catalog.json, found ${catalog.items.length}`
    );

    const types = new Set(catalog.items.map((i) => i.type));
    for (const expected of ['skill', 'plugin', 'mcp', 'agent']) {
      assert.ok(types.has(expected), `Expected at least one compiled "${expected}" ability`);
    }

    const categories = new Set(catalog.items.map((i) => i.storefront.category));
    assert.ok(
      categories.size >= 8,
      `Expected rich multi-domain categories (>=8), found ${categories.size}: ${Array.from(categories).join(', ')}`
    );
    for (const expected of ['product', 'video-film', 'design', 'engineering', 'research']) {
      assert.ok(categories.has(expected), `Expected at least one compiled "${expected}" category ability`);
    }
    const taggedCount = catalog.items.filter((i) => Array.isArray(i.storefront.tags) && i.storefront.tags.length >= 2).length;
    assert.equal(taggedCount, catalog.items.length, 'Expected every compiled ability to have searchable tags[]');
  });

  it('builds downloadable .skill and .zip everyday bundles preserving LICENSE and README-INSTALL.txt', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-bundle-test-'));
    try {
      const matDir = path.join(tmp, 'src');
      const outDir = path.join(tmp, 'bundles');
      fs.mkdirSync(matDir, { recursive: true });
      fs.writeFileSync(path.join(matDir, 'SKILL.md'), '---\nname: sample\n---\n# Sample Skill\n', 'utf8');
      fs.writeFileSync(path.join(matDir, 'LICENSE'), 'MIT License\n', 'utf8');

      const sampleItem = {
        id: 'sample-ability',
        type: 'skill',
        source: {
          repo: 'example/sample',
          path: 'skills/sample',
          commit: 'a'.repeat(40),
          license: 'MIT',
        },
        storefront: {
          displayName: 'Sample Ability',
          category: 'work',
          tagline: 'A clean test ability for bundle verification.',
          plainSummary: 'Verifies that everyday .skill and .zip bundles preserve upstream licenses and install guides.',
          highlights: ['Clean install', 'Preserves license'],
          artifactSeed: 'layered-glass-planes',
        },
      };

      const { zipPath, skillPath } = buildEverydayBundles(sampleItem, matDir, outDir);
      assert.equal(fs.existsSync(zipPath), true);
      assert.equal(fs.existsSync(skillPath), true);

      const listing = execFileSync('unzip', ['-l', skillPath], { encoding: 'utf8' });
      assert.match(listing, /sample-ability\/SKILL\.md/);
      assert.match(listing, /sample-ability\/LICENSE/);
      assert.match(listing, /sample-ability\/README-INSTALL\.txt/);
      assert.match(listing, /sample-ability\/skilltome-manifest\.json/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('loads and compiles registry/teams/*.json manifests as experimental Agent Teams', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-teams-test-'));
    try {
      const teamsDir = path.join(tmp, 'registry/teams');
      const matDir = path.join(tmp, 'mat/launch-squad');
      fs.mkdirSync(teamsDir, { recursive: true });
      fs.mkdirSync(matDir, { recursive: true });

      fs.writeFileSync(
        path.join(matDir, 'SKILL.md'),
        `---
name: launch-squad
description: Coordinates product, design, and engineering agents for focused launches.
---

# Launch Squad

## Workflow
1. Product agent writes acceptance criteria and scope guardrails.
2. Design agent builds accessible OKLCH tokens and responsive states.
3. Engineering agent implements code, tests, and rollback notes.
4. Review agent runs a fresh independent verification pass before shipping.

## Roles & Handoffs
- Keep every role artifact committed under docs/ so teammates share one source of truth.
- Never deploy or enable recurring spend without explicit human approval.
- Verify light and dark modes across desktop and mobile viewports.

## Checklist
- [ ] Acceptance criteria verified
- [ ] Independent review passed
- [ ] Rollback command documented

\`\`\`json
{ "squad": "launch-squad", "roles": ["product", "design", "engineering", "review"] }
\`\`\`
`,
        'utf8'
      );
      fs.writeFileSync(path.join(matDir, 'LICENSE'), 'MIT License\n', 'utf8');

      const teamManifest = {
        id: 'launch-squad',
        type: 'team',
        source: {
          repo: 'sidart10/skilltome-originals',
          path: 'teams/launch-squad',
          commit: 'b'.repeat(40),
          license: 'MIT',
        },
        storefront: {
          displayName: 'Launch Squad',
          category: 'agent-teams',
          tags: ['launch-team', 'multi-agent', 'release-qa'],
          experimental: true,
          tagline: 'Coordinates product, design, engineering, and review agents.',
          highlights: ['Four specialist roles', 'Clear handoffs', 'Review gate built in'],
          artifactSeed: 'concentric-halo-disc',
        },
      };
      const manifestPath = path.join(teamsDir, 'launch-squad.json');
      fs.writeFileSync(manifestPath, JSON.stringify(teamManifest, null, 2) + '\n', 'utf8');

      const loaded = loadRegistryManifests(path.join(tmp, 'registry'));
      assert.equal(loaded.length, 1);
      assert.equal(loaded[0].manifest.type, 'team');

      // Seed offline cache location expected by materializeManifest
      const repoCacheDir = path.join(
        tmp,
        `cache/sidart10__skilltome-originals/${'b'.repeat(40)}/teams__launch-squad`
      );
      fs.mkdirSync(repoCacheDir, { recursive: true });
      fs.cpSync(matDir, repoCacheDir, { recursive: true });
      fs.writeFileSync(
        path.join(repoCacheDir, '.skilltome-materialized.json'),
        JSON.stringify({ commit: 'b'.repeat(40), path: 'teams/launch-squad' }),
        'utf8'
      );

      const compiled = await compileCatalog({
        registryDir: path.join(tmp, 'registry'),
        catalogOutPath: path.join(tmp, 'out/catalog.json'),
        bundlesDir: path.join(tmp, 'out/bundles'),
        cacheRoot: path.join(tmp, 'cache'),
        inspectionCachePath: path.join(tmp, 'out/cache.json'),
        offline: true,
        preferExternalCli: false,
      });

      assert.equal(compiled.counts.published, 1, JSON.stringify(compiled.rejected));
      assert.equal(compiled.catalog.items[0].type, 'team');
      assert.equal(compiled.catalog.items[0].storefront.experimental, true);
      assert.equal(fs.existsSync(path.join(tmp, 'out/bundles/launch-squad.skill')), true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('pr-inspect passes clean manifests, fails withheld/rejected ones, and formats PR markdown', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-pr-inspect-'));
    try {
      const cleanDir = path.join(tmp, 'clean');
      const slopDir = path.join(tmp, 'slop');
      fs.mkdirSync(cleanDir, { recursive: true });
      fs.mkdirSync(slopDir, { recursive: true });

      fs.writeFileSync(
        path.join(cleanDir, 'SKILL.md'),
        `---
name: clean-helper
description: Structured helper for clean workflows.
---

# Clean Helper

## Steps
1. Read the source files carefully before editing anything.
2. Make minimal, verified changes aligned with repository conventions.
3. Run tests and inspect edge cases across light and dark modes.
4. Confirm zero raw color literals and clean accessibility labels.
5. Check desktop and mobile widths for zero horizontal overflow.

## Verification
- [ ] Tests pass locally
- [ ] No unused code added
- [ ] Documentation matches behavior

\`\`\`js
export function ok() { return true; }
\`\`\`
`,
        'utf8'
      );
      fs.writeFileSync(path.join(cleanDir, 'LICENSE'), 'MIT License\n', 'utf8');
      fs.writeFileSync(
        path.join(slopDir, 'SKILL.md'),
        'Act as an expert. You are a helpful assistant. Always do your best and write clean, maintainable code.',
        'utf8'
      );
      fs.writeFileSync(path.join(slopDir, 'LICENSE'), 'MIT License\n', 'utf8');

      const cleanPath = path.join(tmp, 'registry/skills/clean-helper.json');
      const slopPath = path.join(tmp, 'registry/skills/slop-helper.json');
      const badJsonPath = path.join(tmp, 'registry/skills/broken.json');
      fs.mkdirSync(path.dirname(cleanPath), { recursive: true });

      fs.writeFileSync(
        cleanPath,
        JSON.stringify({
          id: 'clean-helper',
          type: 'skill',
          source: { repo: 'example/clean', path: 'skills/clean', commit: 'c'.repeat(40), license: 'MIT' },
          storefront: {
            displayName: 'Clean Helper',
            category: 'engineering',
            tagline: 'Structured checklist helper for reliable everyday edits.',
            highlights: ['Clear steps', 'Checklist included'],
            artifactSeed: 'layered-glass-planes',
          },
        }),
        'utf8'
      );
      fs.writeFileSync(
        slopPath,
        JSON.stringify({
          id: 'slop-helper',
          type: 'skill',
          source: { repo: 'example/slop', path: 'skills/slop', commit: 'd'.repeat(40), license: 'MIT' },
          storefront: {
            displayName: 'Slop Helper',
            category: 'work',
            tagline: 'Generic assistant prompt that should be withheld.',
            highlights: ['Generic tip', 'No structure'],
            artifactSeed: 'frosted-orb-ring',
          },
        }),
        'utf8'
      );
      fs.writeFileSync(badJsonPath, '{not valid json', 'utf8');

      const report = await inspectManifestFiles({
        filePaths: [cleanPath, slopPath, badJsonPath],
        appRoot: tmp,
        inspectionCachePath: path.join(tmp, 'inspect-cache.json'),
        preferExternalCli: false,
        useLlm: false,
        materialize: async (manifest) => ({
          dirPath: manifest.id === 'clean-helper' ? cleanDir : slopDir,
        }),
      });

      assert.equal(report.passed, false);
      assert.equal(report.stage2Mode, 'deterministic');
      assert.equal(report.results.find((r) => r.id === 'clean-helper')?.decision, 'publish');
      assert.equal(report.results.find((r) => r.id === 'slop-helper')?.decision, 'withhold');
      assert.equal(report.results.find((r) => r.id === 'broken')?.decision, 'reject');
      assert.ok(report.markdown.includes('<!-- skilltome-inspect-report:v1 -->'));
      assert.ok(report.markdown.includes('clean-helper'));
      assert.ok(report.markdown.includes('slop-helper'));
      assert.ok(report.markdown.includes('broken'));
      assert.ok(report.markdown.includes('Stage 2: **deterministic**'));

      // Traversal manifest must be rejected BEFORE calling materialize()
      const traversalPath = path.join(tmp, 'registry/skills/evil-traversal.json');
      fs.writeFileSync(
        traversalPath,
        JSON.stringify({
          id: 'evil-traversal',
          type: 'skill',
          source: { repo: 'example/evil', path: '..', commit: 'e'.repeat(40), license: 'MIT' },
          storefront: {
            displayName: 'Evil Traversal',
            category: 'work',
            tagline: 'Attempts cache dir wipe via dot-dot path.',
            highlights: ['Traversal', 'Blocked'],
            artifactSeed: 'frosted-orb-ring',
          },
        }),
        'utf8'
      );
      let materializeCalled = false;
      const travReport = await inspectManifestFiles({
        filePaths: [traversalPath],
        appRoot: tmp,
        inspectionCachePath: path.join(tmp, 'inspect-cache.json'),
        preferExternalCli: false,
        useLlm: false,
        materialize: async () => {
          materializeCalled = true;
          return { dirPath: cleanDir };
        },
      });
      assert.equal(materializeCalled, false);
      assert.equal(travReport.passed, false);
      assert.equal(travReport.results[0].decision, 'reject');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('detectChangedRegistryFiles catches renamed manifests without skipping them', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-git-diff-'));
    try {
      const run = (args) => execFileSync('git', args, { cwd: tmp, encoding: 'utf8' });
      run(['init', '-b', 'main']);
      run(['config', 'user.email', 'test@example.com']);
      run(['config', 'user.name', 'Test']);
      fs.mkdirSync(path.join(tmp, 'registry/skills'), { recursive: true });
      const orig = path.join(tmp, 'registry/skills/good.json');
      fs.writeFileSync(orig, JSON.stringify({ id: 'good', commit: 'a'.repeat(40), pad: 'x'.repeat(200) }), 'utf8');
      run(['add', '.']);
      run(['commit', '-m', 'init']);
      run(['checkout', '-b', 'pr']);
      const renamed = path.join(tmp, 'registry/skills/good-v2.json');
      fs.renameSync(orig, renamed);
      fs.writeFileSync(renamed, JSON.stringify({ id: 'good', commit: 'b'.repeat(40), pad: 'x'.repeat(200) }), 'utf8');
      run(['add', '-A']);
      run(['commit', '-m', 'rename and swap commit']);

      const changed = detectChangedRegistryFiles({ baseRef: 'main', cwd: tmp });
      assert.deepEqual(changed, ['registry/skills/good-v2.json']);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
