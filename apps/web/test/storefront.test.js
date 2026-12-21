import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateCatalogIndex } from '@skilltome/schema';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.join(__dirname, '..');

describe('@skilltome/web storefront contracts', () => {
  it('seed catalog.json conforms strictly to @skilltome/schema Catalog API v1', () => {
    const raw = JSON.parse(fs.readFileSync(path.join(webRoot, 'src/data/catalog.json'), 'utf8'));
    const res = validateCatalogIndex(raw);
    assert.equal(res.valid, true, res.errors.join('; '));
    assert.ok(raw.items.length >= 6, 'Expected at least 6 curated fixture items');
  });

  it('UI stylesheet and React components contain zero hardcoded hex/rgb/hsl color literals', () => {
    const filesToCheck = [
      'src/styles/app.css',
      'src/components/SkilltomeGallery.tsx',
      'src/components/PlatformLogo.tsx',
      'src/components/GlassDropdown.tsx',
      'src/components/InstallPopover.tsx',
      'src/components/SetupGuide.tsx',
    ];
    for (const rel of filesToCheck) {
      const content = fs
        .readFileSync(path.join(webRoot, rel), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '');
      assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(content), false, `Hex literal found in ${rel}`);
      assert.equal(/\brgba?\s*\(/i.test(content), false, `rgb() literal found in ${rel}`);
      assert.equal(/\bhsla?\s*\(/i.test(content), false, `hsl() literal found in ${rel}`);
    }
  });
});
