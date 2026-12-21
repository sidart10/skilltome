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
import { buildEverydayBundles, loadRegistryManifests } from '../src/compile.js';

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
});
