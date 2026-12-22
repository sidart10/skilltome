import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STARTER_KITS, validateCatalogIndex } from '@skilltome/schema';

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
      'src/components/SkilltomeMark.tsx',
      'src/components/PlatformLogo.tsx',
      'src/components/GlassDropdown.tsx',
      'src/components/InstallPopover.tsx',
      'src/components/SetupGuide.tsx',
      'src/components/SecurityScanPanel.tsx',
      'src/components/AbilityDetailTabs.tsx',
      'src/components/AccountControl.tsx',
      'src/components/AccountDashboard.tsx',
      'src/components/SharedKitView.tsx',
      'src/components/StarterKitsGallery.tsx',
      'src/components/SubmitRepoForm.tsx',
      'src/pages/privacy.astro',
      'src/pages/terms.astro',
      'src/pages/links.astro',
      'src/pages/kits.astro',
      'src/layouts/Layout.astro',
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

  it('legal pages (/privacy, /terms) stay pinned to code providers, D1 tables, browser storage, consent, and canonical footer', () => {
    const legalSrc = fs.readFileSync(path.join(webRoot, 'src/lib/legal.ts'), 'utf8');
    const privacy = fs.readFileSync(path.join(webRoot, 'src/pages/privacy.astro'), 'utf8');
    const terms = fs.readFileSync(path.join(webRoot, 'src/pages/terms.astro'), 'utf8');
    const layout = fs.readFileSync(path.join(webRoot, 'src/layouts/Layout.astro'), 'utf8');
    const authControl = fs.readFileSync(path.join(webRoot, 'src/components/AccountControl.tsx'), 'utf8');
    const headers = fs.readFileSync(path.join(webRoot, 'public/_headers'), 'utf8');

    for (const [name, doc] of [
      ['privacy.astro', privacy],
      ['terms.astro', terms],
    ]) {
      assert.equal(doc.includes('{{'), false, `Leftover template placeholder in ${name}`);
      assert.match(doc, /LEGAL_LAST_UPDATED/, `${name} must render LEGAL_LAST_UPDATED`);
      assert.match(doc, /LEGAL_CONTACT_EMAIL/, `${name} must render LEGAL_CONTACT_EMAIL`);
      assert.match(doc, /LEGAL_OPERATOR/, `${name} must render LEGAL_OPERATOR`);
    }

    assert.match(legalSrc, /LEGAL_LAST_UPDATED\s*=\s*'December 21, 2026'/);
    assert.match(legalSrc, /LEGAL_CONTACT_EMAIL\s*=\s*'hello@skilltome\.xyz'/);

    for (const provider of ['Cloudflare', 'Google Fonts', 'GitHub', 'Google', 'AgentMail']) {
      assert.ok(privacy.includes(provider), `privacy.astro must name provider ${provider}`);
    }
    for (const storageKey of ['skilltome-theme', 'skilltome-my-kit', 'session cookie']) {
      assert.ok(privacy.includes(storageKey), `privacy.astro must disclose storage key ${storageKey}`);
    }
    for (const table of [
      'user',
      'account',
      'session',
      'verification',
      'rate_limit',
      'kits',
      'kit_items',
      'mcp_tokens',
      'oauth_clients',
      'oauth_codes',
      'oauth_tokens',
      'mcp_call_logs',
      'submissions',
      'telemetry_events',
      'telemetry_daily',
    ]) {
      assert.ok(privacy.includes(table), `privacy.astro must disclose D1 table ${table}`);
    }

    assert.match(layout, /class="fm-footer"/);
    assert.match(layout, /href="\/privacy"/);
    assert.match(layout, /href="\/terms"/);

    assert.match(authControl, /acceptedLegal/);
    assert.match(authControl, /href="\/privacy"/);
    assert.match(authControl, /href="\/terms"/);

    assert.match(headers, /^\/privacy$/m);
    assert.match(headers, /^\/terms$/m);
  });

  it('non-commercial /links hub keeps LEGAL_SUPPORT_URL disabled, links official channels, and emits zero payout links', () => {
    const legalSrc = fs.readFileSync(path.join(webRoot, 'src/lib/legal.ts'), 'utf8');
    const linksPage = fs.readFileSync(path.join(webRoot, 'src/pages/links.astro'), 'utf8');
    const layout = fs.readFileSync(path.join(webRoot, 'src/layouts/Layout.astro'), 'utf8');
    const headers = fs.readFileSync(path.join(webRoot, 'public/_headers'), 'utf8');

    assert.match(legalSrc, /LEGAL_SUPPORT_URL\s*:\s*string\s*\|\s*null\s*=\s*null/);
    assert.match(legalSrc, /skilltome\.substack\.com/);
    assert.match(legalSrc, /linkedin\.com\/company\/skilltome/);
    assert.match(legalSrc, /github\.com\/sidart10\/skilltome/);

    assert.match(linksPage, /COMMUNITY_LINKS\.substack/);
    assert.match(linksPage, /COMMUNITY_LINKS\.linkedin/);
    assert.match(linksPage, /COMMUNITY_LINKS\.github/);
    assert.match(linksPage, /LEGAL_CONTACT_EMAIL/);
    assert.match(linksPage, /LEGAL_SUPPORT_URL &&/);
    assert.equal(/buymeacoffee|ko-fi|patreon\.com|stripe\.com/i.test(linksPage), false);
    assert.equal(/buymeacoffee|ko-fi|patreon\.com|stripe\.com/i.test(layout), false);

    assert.match(layout, /href="\/links"/);
    assert.match(headers, /^\/links$/m);
  });

  it('curated starter kits (/kits) reference only real catalog abilities and wire /kits route + API + headers', () => {
    const catalog = JSON.parse(fs.readFileSync(path.join(webRoot, 'src/data/catalog.json'), 'utf8'));
    const byId = new Set(catalog.items.map((i) => i.id));
    assert.ok(STARTER_KITS.length >= 6);
    for (const kit of STARTER_KITS) {
      for (const id of kit.abilityIds) {
        assert.ok(byId.has(id), `Starter kit "${kit.slug}" references unknown ability "${id}"`);
      }
    }
    const layout = fs.readFileSync(path.join(webRoot, 'src/layouts/Layout.astro'), 'utf8');
    const headers = fs.readFileSync(path.join(webRoot, 'public/_headers'), 'utf8');
    const kitsApi = fs.readFileSync(path.join(webRoot, 'src/pages/api/v1/kits.json.ts'), 'utf8');
    assert.match(layout, /href="\/kits"/);
    assert.match(headers, /^\/kits$/m);
    assert.match(kitsApi, /STARTER_KITS/);

    // Every var(--fm-*) token used in app.css must exist in design-kit tokens.css/kit.css (or be --fm-stage-glow set inline)
    const tokensCss = fs.readFileSync(path.join(webRoot, '../../packages/design-kit/tokens.css'), 'utf8');
    const kitCss = fs.readFileSync(path.join(webRoot, '../../packages/design-kit/kit.css'), 'utf8');
    const appCss = fs.readFileSync(path.join(webRoot, 'src/styles/app.css'), 'utf8');
    const defined = new Set([...(`${tokensCss}\n${kitCss}\n${appCss}`).matchAll(/(--fm-[a-z0-9-]+)\s*:/gi)].map((m) => m[1]));
    defined.add('--fm-stage-glow');
    const used = [...appCss.matchAll(/var\((--fm-[a-z0-9-]+)/gi)].map((m) => m[1]);
    const missing = [...new Set(used.filter((t) => !defined.has(t)))];
    assert.deepEqual(missing, [], `Undefined CSS token(s) in app.css: ${missing.join(', ')}`);
  });

  it('hardens /trust claims, 404 page, favicon, CSP/HSTS headers, and OAuth consent gate', () => {
    const trust = fs.readFileSync(path.join(webRoot, 'src/pages/trust.astro'), 'utf8');
    const headers = fs.readFileSync(path.join(webRoot, 'public/_headers'), 'utf8');
    const gallery = fs.readFileSync(path.join(webRoot, 'src/components/SkilltomeGallery.tsx'), 'utf8');
    const accountCtrl = fs.readFileSync(path.join(webRoot, 'src/components/AccountControl.tsx'), 'utf8');

    assert.equal(trust.includes('Our D1 tables store only aggregate counts'), false);
    assert.match(trust, /telemetry_daily/);
    assert.match(trust, /high-severity rule hits/i);
    assert.match(trust, /MCP Runtime Provenance/);
    assert.equal(fs.existsSync(path.join(webRoot, 'src/pages/404.astro')), true);
    assert.equal(fs.existsSync(path.join(webRoot, 'public/favicon.svg')), true);
    assert.equal(fs.existsSync(path.join(webRoot, 'public/theme.js')), true);
    assert.match(headers, /Strict-Transport-Security:/i);
    assert.match(headers, /Permissions-Policy:/i);
    assert.match(gallery, /sharedPreviewIds/);
    assert.match(accountCtrl, /13 years old/);
  });

  it('wires canonical Open Codex favicon, brand mark, evergreen OG card, and README theme banners', () => {
    const favicon = fs.readFileSync(path.join(webRoot, 'public/favicon.svg'), 'utf8');
    const layout = fs.readFileSync(path.join(webRoot, 'src/layouts/Layout.astro'), 'utf8');
    const readme = fs.readFileSync(path.join(webRoot, '../../README.md'), 'utf8');

    assert.match(favicon, /M64 17 L71\.5 24\.5/);
    assert.equal(fs.existsSync(path.join(webRoot, 'public/apple-touch-icon.png')), true);
    assert.equal(fs.existsSync(path.join(webRoot, 'public/og-default.png')), true);
    assert.match(layout, /apple-touch-icon\.png/);
    assert.match(layout, /property="og:image"/);
    assert.match(layout, /og-default\.png/);
    assert.match(layout, /name="twitter:card"/);
    assert.match(layout, /summary_large_image/);
    assert.match(readme, /docs\/assets\/skilltome-github-readme-light\.png/);
    assert.match(readme, /docs\/assets\/skilltome-github-readme-dark\.png/);

    function walk(dir) {
      const out = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walk(full));
        else if (/\.(astro|tsx|ts|css)$/.test(entry.name)) out.push(full);
      }
      return out;
    }
    const leftovers = walk(path.join(webRoot, 'src')).filter((f) =>
      fs.readFileSync(f, 'utf8').includes('fm-brand-orb')
    );
    assert.deepEqual(leftovers, [], `Leftover fm-brand-orb reference(s): ${leftovers.join(', ')}`);
  });

  it('supports Official Creators filter, quiet SkillSpector tooltip, Trending leaderboard, and bulk My Kit actions', () => {
    const gallery = fs.readFileSync(path.join(webRoot, 'src/components/SkilltomeGallery.tsx'), 'utf8');
    const dropdown = fs.readFileSync(path.join(webRoot, 'src/components/GlassDropdown.tsx'), 'utf8');

    assert.match(dropdown, /opt\.badge/);
    assert.match(dropdown, /fm-dd-badge/);
    assert.match(gallery, /OFFICIAL_CREATORS/);
    assert.match(gallery, /selectedCreators/);
    assert.match(gallery, /label="Creators"/);
    assert.match(gallery, /Verified by NVIDIA SkillSpector/);
    assert.match(gallery, /MIN_POPULARITY_DISPLAY/);
    assert.match(gallery, /BULK_KIT_MAX/);
    assert.match(gallery, /bulkAddFiltered/);
    assert.match(gallery, /undoBulkAdd/);
    assert.match(gallery, /fm-leaderboard/);
  });

  it('serves static /s/<id> raw Markdown endpoints with text/plain headers and compact Grok Bot prefill URLs', async () => {
    const headers = fs.readFileSync(path.join(webRoot, 'public/_headers'), 'utf8');
    assert.match(headers, /^\/s\/\*[\s\S]*?Content-Type:\s*text\/plain;\s*charset=utf-8/m);

    const abilityApi = fs.readFileSync(path.join(webRoot, 'src/pages/api/v1/abilities/[id].json.ts'), 'utf8');
    assert.match(abilityApi, /short:\s*`\/s\/\$\{item\.id\}`/);
    assert.match(abilityApi, /hasSkillMd/);
    assert.match(abilityApi, /mcpb/);

    const shortPage = fs.readFileSync(path.join(webRoot, 'src/pages/s/[id].ts'), 'utf8');
    assert.match(shortPage, /text\/plain; charset=utf-8/);

    const shortDocMod = await import('../src/lib/short-doc.ts');
    const catalog = JSON.parse(fs.readFileSync(path.join(webRoot, 'src/data/catalog.json'), 'utf8'));
    const sample = catalog.items[0];
    const doc = shortDocMod.renderShortAbilityDocument(sample);
    assert.match(doc, /^---\n/);
    assert.ok(doc.includes(sample.storefront.displayName));
    assert.equal(doc.includes('<!DOCTYPE html'), false);

    const prefill = shortDocMod.buildPromptPrefillUrl(sample.id, 'grok-bot');
    assert.match(prefill, /^grokbot:\/\/app\/v1\/prompt\?text=/);
    assert.ok(prefill.length < 1000, `Grok Bot prefill URL exceeded 1,000-char cap (${prefill.length})`);

    const claudePrefill = shortDocMod.buildPromptPrefillUrl(sample.id, 'claude');
    assert.match(claudePrefill, /^claude:\/\/claude\.ai\/new\?q=/);

    const verbatim = shortDocMod.renderShortAbilityDocument(sample, '# Verbatim Skill\n\nExact content.\r\n');
    assert.equal(verbatim, '# Verbatim Skill\n\nExact content.\n');

    // When dist/ is built, verify every published ability produced extensionless dist/s/<id>
    const distShortDir = path.join(webRoot, 'dist/s');
    if (fs.existsSync(distShortDir)) {
      for (const item of catalog.items) {
        const outFile = path.join(distShortDir, item.id);
        assert.equal(fs.existsSync(outFile), true, `Missing built /s/${item.id}`);
        assert.equal(fs.statSync(outFile).isFile(), true, `/s/${item.id} must be an extensionless file`);
        const body = fs.readFileSync(outFile, 'utf8');
        assert.equal(body.includes('<html'), false, `/s/${item.id} must serve raw Markdown, not HTML`);
      }
    }
  });
});
