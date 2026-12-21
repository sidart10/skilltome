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
      'src/components/SecurityScanPanel.tsx',
      'src/components/AbilityDetailTabs.tsx',
      'src/components/AccountControl.tsx',
      'src/components/AccountDashboard.tsx',
      'src/components/SharedKitView.tsx',
      'src/components/SubmitRepoForm.tsx',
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

  it('InstallPopover renders all 5 front-door platform switchers (with Antigravity, no Cursor) even without onSelectApp and never emits fake @skilltome-mcp/ packages (H2, H3)', () => {
    const src = fs.readFileSync(path.join(webRoot, 'src/components/InstallPopover.tsx'), 'utf8');
    assert.equal(src.includes('@skilltome-mcp/'), false, 'Fake @skilltome-mcp/ package reference found');
    assert.equal(src.includes('{onSelectApp && ('), false, 'Switcher must render in uncontrolled mode too');
    assert.match(src, /AI_APPS\s*=\s*\[\s*'Claude',\s*'ChatGPT',\s*'Antigravity',\s*'Codex',\s*'Grokbot'\s*\]/);
  });

  it('security-reports.json includes real NVIDIA SkillSpector reports for all compiled abilities', () => {
    const catalog = JSON.parse(fs.readFileSync(path.join(webRoot, 'src/data/catalog.json'), 'utf8'));
    const secPath = path.join(webRoot, 'src/data/security-reports.json');
    assert.equal(fs.existsSync(secPath), true, 'Expected security-reports.json to be generated');
    const sec = JSON.parse(fs.readFileSync(secPath, 'utf8'));
    assert.equal(sec.totalScanned, catalog.items.length);
    assert.equal(sec.scannerVersion, '2.12.0');
    assert.ok(sec.maxRisk < 50);
  });
});
