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
      'src/lib/install-actions.ts',
      'src/lib/bundle-meta.ts',
      'src/lib/catalog-index.ts',
      'src/lib/security-reports.ts',
      'src/lib/llms-feeds.ts',
      'src/lib/share.ts',
      'src/components/AbilityCard.tsx',
      'src/components/AbilityModal.tsx',
      'src/components/ActionGlyphs.tsx',
      'src/components/ActionToast.tsx',
      'src/components/HeaderControls.tsx',
      'src/components/KitLifecycleBadge.tsx',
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
      'src/hooks/useKitSync.ts',
      'src/pages/privacy.astro',
      'src/pages/terms.astro',
      'src/pages/links.astro',
      'src/pages/kits.astro',
      'src/pages/grokbot.astro',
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

  it('ability pages show in-app steps, never a terminal command or the old Claude path', async () => {
    const src = fs.readFileSync(path.join(webRoot, 'src/components/InstallPopover.tsx'), 'utf8');
    assert.equal(/npx |buildCliCommand|CLI command|claude plugin install/i.test(src), false);
    assert.equal(src.includes('Settings → Capabilities → Skills'), false);
    assert.match(src, /Plugins → Add → Upload plugin/);

    const { renderShortAbilityDocument } = await import('../src/lib/short-doc.ts');
    const catalog = JSON.parse(fs.readFileSync(path.join(webRoot, 'src/data/catalog.json'), 'utf8'));
    for (const item of catalog.items) {
      assert.equal(renderShortAbilityDocument(item).includes('npx '), false, `Terminal command in /s/${item.id}`);
    }
  });

  it('no public page or feed recommends a terminal command', () => {
    for (const file of [
      'src/components/SetupGuide.tsx',
      'src/components/StarterKitsGallery.tsx',
      'src/components/SharedKitView.tsx',
      'src/components/AccountDashboard.tsx',
      'src/components/OAuthConsent.tsx',
      'src/pages/links.astro',
      'src/pages/setup.astro',
      'src/lib/llms-feeds.ts',
    ]) {
      const src = fs.readFileSync(path.join(webRoot, file), 'utf8');
      assert.equal(/\bnpx\b|claude mcp add|sync CLI|CLI command/i.test(src), false, `Terminal command in ${file}`);
    }
  });

  it('security-reports.json includes real NVIDIA SkillSpector reports for source-scanned Git abilities (excluding hosted pointers)', () => {
    const catalog = JSON.parse(fs.readFileSync(path.join(webRoot, 'src/data/catalog.json'), 'utf8'));
    const gitItems = catalog.items.filter((i) => (i.source?.kind ?? 'git') === 'git');
    const secPath = path.join(webRoot, 'src/data/security-reports.json');
    assert.equal(fs.existsSync(secPath), true, 'Expected security-reports.json to be generated');
    const sec = JSON.parse(fs.readFileSync(secPath, 'utf8'));
    assert.equal(sec.totalScanned, gitItems.length);
    assert.equal(sec.reports['grok-bot-engineer'], undefined);
    assert.equal(sec.reports['supabase-data-mcp'], undefined);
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

    assert.match(legalSrc, /LEGAL_OPERATOR\s*=\s*'Skilltome'/);
    assert.match(legalSrc, /LEGAL_LAST_UPDATED\s*=\s*'December 24, 2026'/);
    assert.match(legalSrc, /LEGAL_LAST_UPDATED_ISO\s*=\s*'2026-12-24'/);
    for (const [name, doc] of [
      ['Layout.astro', layout],
      ['legal.ts', legalSrc],
      ['privacy.astro', privacy],
      ['terms.astro', terms],
    ]) {
      assert.equal(/sid dani/i.test(doc), false, `${name} must not include personal name`);
      assert.equal(/operated by/i.test(doc), false, `${name} must not include "Operated by"`);
      assert.equal(/managed by agents/i.test(doc), false, `${name} must not mention agents managing the site`);
    }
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
      'remote_mcp_health',
      'budget_ledger',
      'quota_counters',
      'scheduler_runs',
      'abilities_mirror',
      'abilities_fts',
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
    const kitSyncSrc = fs.readFileSync(path.join(webRoot, 'src/hooks/useKitSync.ts'), 'utf8');
    assert.match(kitSyncSrc, /sharedPreviewIds/);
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
    assert.match(readme, /docs\/assets\/skilltome-github-readme\.png/);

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
    const abilityCardSrc = fs.readFileSync(path.join(webRoot, 'src/components/AbilityCard.tsx'), 'utf8');
    assert.match(abilityCardSrc, /Verified by NVIDIA SkillSpector/);
    assert.match(gallery, /MIN_POPULARITY_DISPLAY/);
    assert.match(gallery, /BULK_KIT_MAX/);
    assert.match(gallery, /bulkAddIds/);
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
        assert.equal(
          /^\s*(?:<!doctype html|<html)/i.test(body),
          false,
          `/s/${item.id} must serve raw Markdown, not HTML`
        );
      }
    }
  });

  it('implements unified 7-app reliable actions (Grok Build + Cursor merged), zero Copy labels, single persistent header, Explore app filtering + type tabs, unified AbilityModal, and /grokbot redirect (Phase 1)', async () => {
    const actionsMod = await import('../src/lib/install-actions.ts');
    const {
      ALL_AI_APPS,
      PRIMARY_AI_APPS,
      EXTRA_AI_APPS,
      appToCliTarget,
      buildCliCommand,
      buildMcpSnippet,
      formatCompatPills,
      getPrimaryAction,
      isRemoteMcp,
      isSafeActionHref,
      itemHasSkillMd,
      remoteHostBadgeLabel,
    } = actionsMod;

    assert.deepEqual([...PRIMARY_AI_APPS], ['Claude', 'ChatGPT', 'Antigravity', 'Codex', 'Grokbot']);
    assert.deepEqual([...EXTRA_AI_APPS], ['Grok Build', 'VS Code']);
    assert.equal(ALL_AI_APPS.length, 7);
    assert.equal(appToCliTarget('Grokbot'), 'grok-build');
    assert.equal(appToCliTarget('Grok Build'), 'grok-build');

    const skillItem = {
      id: 'morning-brief',
      type: 'skill',
      source: { repo: 'acme/skills', path: 'skills/morning-brief', commit: 'a'.repeat(40), license: 'MIT' },
      install: { hasSkillMd: true },
      storefront: {
        displayName: 'Morning Brief',
        category: 'everyday',
        tagline: 'Daily summary.',
        highlights: ['Fast'],
        artifactSeed: 'layered-glass-planes',
      },
      audit: { tier: 'featured', craftScore: 90, securityVerdict: 'pass' },
    };

    const pluginItem = {
      ...skillItem,
      id: 'sample-plugin',
      type: 'plugin',
      install: {
        hasSkillMd: false,
        marketplaceIds: {
          'grok-bot': 'plg_123',
          'chatgpt': 'gpt_plg',
          'antigravity': 'ag-plg',
          'codex': 'cdx-plg',
          'codex-marketplace': 'official',
        },
      },
    };

    const botTemplateItem = {
      ...skillItem,
      id: 'analyst-bot',
      type: 'agent',
      install: { hasSkillMd: false, marketplaceIds: { 'grok-bot-template': 'bot_abc' } },
    };

    const routineItem = {
      ...skillItem,
      id: 'daily-standup',
      type: 'routine',
      install: { hasSkillMd: false },
    };

    const remoteMcpItem = {
      ...skillItem,
      id: 'acme-remote-mcp',
      type: 'mcp',
      source: { kind: 'remote-mcp', remoteUrl: 'https://mcp.acme.example/mcp', vendor: 'Acme', license: 'MIT' },
      install: { hasSkillMd: false, remoteUrl: 'https://mcp.acme.example/mcp' },
    };

    const mcpbItem = {
      ...skillItem,
      id: 'local-tool-mcp',
      type: 'mcp',
      install: { hasSkillMd: false, mcpbUrl: 'https://github.com/acme/tool/releases/download/v1.0.0/tool.mcpb' },
    };

    // Outcome verbs only — zero "Copy" labels and zero unverified prompt schemes across all 7 apps
    for (const app of ALL_AI_APPS) {
      for (const item of [skillItem, pluginItem, botTemplateItem, routineItem, remoteMcpItem, mcpbItem]) {
        const action = getPrimaryAction(item, app, { grokMode: 'cloud', inKit: false });
        assert.equal(/\bcopy\b/i.test(action.label), false, `Forbidden Copy verb on ${app}/${item.id}: ${action.label}`);
        if (action.href) {
          assert.equal(isSafeActionHref(action.href), true, `Unsafe href on ${app}/${item.id}: ${action.href}`);
          assert.equal(/^(?:claude|claude-cli|grokbot):/i.test(action.href), false, `Unverified OS scheme on ${app}/${item.id}: ${action.href}`);
        }
      }
    }

    // Verified official deep links & MCP fallback actions
    const grokSkill = getPrimaryAction(skillItem, 'Grokbot', { grokMode: 'cloud' });
    assert.equal(grokSkill.kind, 'kit');

    const grokCli = getPrimaryAction(skillItem, 'Grokbot', { grokMode: 'cli' });
    assert.equal(grokCli.label, 'Install');
    assert.equal(grokCli.command, 'npx skilltome add morning-brief --agent grok-build');

    assert.equal(getPrimaryAction(pluginItem, 'Grokbot').label, 'Add in Grok Bot ↗');
    assert.equal(getPrimaryAction(pluginItem, 'Grokbot').href, 'https://x.ai/bot/plugin/plg_123');
    assert.equal(getPrimaryAction(botTemplateItem, 'Grokbot').label, 'Add Bot in Grok Bot ↗');
    assert.equal(getPrimaryAction(botTemplateItem, 'Grokbot').href, 'https://x.ai/bot/bot_abc');

    assert.equal(getPrimaryAction(mcpbItem, 'Claude').label, 'Install .mcpb');
    assert.equal(getPrimaryAction(mcpbItem, 'Claude').href, '/bundles/local-tool-mcp.mcpb');

    // Verify ChatGPT, Codex, Antigravity, Grok Build, and VS Code native marketplace/registry links
    const multiPlatform = {
      ...pluginItem,
      install: {
        hasSkillMd: false,
        marketplaceIds: {
          'grok-bot': '408',
          'grok-marketplace': 'stripe/stripe',
          chatgpt: 'asdk_app_6983c208e5f8819196b7511519f97993',
          codex: 'stripe',
          'codex-marketplace': 'openai-curated',
          antigravity: 'stripe',
          'claude-official': 'stripe',
        },
      },
    };
    assert.equal(getPrimaryAction(multiPlatform, 'Grokbot').href, 'https://x.ai/bot/plugin/408');
    assert.equal(getPrimaryAction(multiPlatform, 'Grok Build').href, 'https://grok.com/marketplace/plugins/stripe/stripe');
    assert.equal(getPrimaryAction(multiPlatform, 'ChatGPT').href, 'https://chatgpt.com/plugins/asdk_app_6983c208e5f8819196b7511519f97993?open_in_app');
    assert.equal(getPrimaryAction(multiPlatform, 'Codex').href, 'codex://plugins/install/stripe?marketplace=openai-curated');
    assert.equal(getPrimaryAction(multiPlatform, 'Antigravity').href, 'antigravity://plugin/stripe');
    assert.equal(buildCliCommand(multiPlatform, 'Claude'), 'claude plugin install stripe@claude-plugins-official');

    const regMcp = {
      ...remoteMcpItem,
      install: { ...remoteMcpItem.install, marketplaceIds: { 'mcp-registry': 'com.supabase/mcp' } },
    };
    assert.equal(
      getPrimaryAction(regMcp, 'VS Code').href,
      'https://vscode.dev/redirect?url=vscode%3Amcp%2Fby-name%2Fcom.supabase%2Fmcp'
    );

    // Zero-flicker + full-card click contracts
    const themeJs = fs.readFileSync(path.join(webRoot, 'public/theme.js'), 'utf8');
    assert.match(themeJs, /astro:before-swap/);
    assert.match(themeJs, /toHexColor/);
    assert.match(themeJs, /getImageData/);
    assert.match(themeJs, /data-pending-app/);
    const paramSetMatch = themeJs.match(/NON_CLAUDE_APP_PARAMS\s*=\s*new Set\(\[([\s\S]*?)\]\)/);
    assert.ok(paramSetMatch, 'Expected NON_CLAUDE_APP_PARAMS Set in theme.js');
    const themeAppParams = [...paramSetMatch[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
    assert.ok(themeAppParams.includes('openai'), 'theme.js NON_CLAUDE_APP_PARAMS must include openai');
    assert.ok(themeAppParams.includes('grokbuild'), 'theme.js NON_CLAUDE_APP_PARAMS must include grokbuild');
    assert.equal(themeAppParams.includes('grok'), false, 'theme.js NON_CLAUDE_APP_PARAMS must omit invalid grok alias');
    for (const slug of themeAppParams) {
      const resolvedApp = actionsMod.parseAppQueryParam(slug);
      assert.ok(resolvedApp && resolvedApp !== 'Claude', `theme.js slug "${slug}" must resolve to a non-Claude app, got ${resolvedApp}`);
    }
    const appCssSrc = fs.readFileSync(path.join(webRoot, 'src/styles/app.css'), 'utf8');
    assert.match(appCssSrc, /html\[data-pending-app\]/);
    const layoutAstro = fs.readFileSync(path.join(webRoot, 'src/layouts/Layout.astro'), 'utf8');
    assert.match(layoutAstro, /transition:animate="none"/);
    const kitCss = fs.readFileSync(path.join(webRoot, '../../packages/design-kit/kit.css'), 'utf8');
    assert.match(kitCss, /scrollbar-gutter:\s*stable/);
    assert.match(kitCss, /background-attachment:\s*fixed/);
    const cardTsx = fs.readFileSync(path.join(webRoot, 'src/components/AbilityCard.tsx'), 'utf8');
    assert.match(cardTsx, /fm-plinth-interactive/);
    assert.match(cardTsx, /onClick=\{\(\) => onOpen\(item\)\}/);
    assert.match(cardTsx, /prefetchAbilityDetail/);
    const popoverTsx = fs.readFileSync(path.join(webRoot, 'src/components/InstallPopover.tsx'), 'utf8');
    assert.match(popoverTsx, /activeApp !== 'Grokbot'/);
    assert.match(popoverTsx, /activeApp !== 'ChatGPT'/);
    assert.equal(itemHasSkillMd(mcpbItem), false);
    assert.equal(itemHasSkillMd(remoteMcpItem), false);
    assert.equal(itemHasSkillMd(pluginItem), false);
    assert.equal(itemHasSkillMd({ type: 'skill' }), false, 'itemHasSkillMd must fail closed when install.hasSkillMd is omitted');
    assert.equal(getPrimaryAction(skillItem, 'Claude').kind, 'kit');
    const pluginWithSkillMd = { ...pluginItem, install: { hasSkillMd: true } };
    assert.equal(getPrimaryAction(pluginWithSkillMd, 'Claude').kind, 'kit');

    // Local stdio MCP never points at Skilltome's own catalog MCP endpoint
    const localStdioMcp = {
      ...skillItem,
      id: 'local-stdio-mcp',
      type: 'mcp',
      install: { hasSkillMd: false },
    };
    const localMcpAction = getPrimaryAction(localStdioMcp, 'ChatGPT');
    assert.equal(localMcpAction.label, 'Install');
    assert.equal(localMcpAction.uriPreview.includes('mcp.skilltome.xyz'), false);
    assert.match(localMcpAction.command ?? localMcpAction.uriPreview, /npx skilltome add local-stdio-mcp/);

    // Grok Build CLI uses `grok mcp add --transport http` for remote MCPs
    assert.equal(
      buildCliCommand(remoteMcpItem, 'Grok Build', 'cli'),
      'grok mcp add --transport http acme-remote-mcp https://mcp.acme.example/mcp'
    );

    // buildMcpSnippet produces TOML for Codex/Grok Build/Grokbot and serverUrl JSON for Antigravity
    const codexSnippet = buildMcpSnippet([remoteMcpItem], 'Codex');
    assert.equal(codexSnippet.format, 'toml');
    assert.match(codexSnippet.code, /^\[mcp_servers\.acme-remote-mcp\]/m);
    const grokSnippet = buildMcpSnippet([remoteMcpItem], 'Grok Build');
    assert.equal(grokSnippet.format, 'toml');
    const agSnippet = buildMcpSnippet([remoteMcpItem], 'Antigravity');
    assert.equal(agSnippet.format, 'json');
    assert.match(agSnippet.code, /"serverUrl": "https:\/\/mcp\.acme\.example\/mcp"/);

    // formatCompatPills deduplicates legacy grokbot & merges grok-build + cursor
    const pills = formatCompatPills({
      'claude-code': 'native',
      chatgpt: 'adapted',
      antigravity: 'native',
      codex: 'native',
      'grok-bot': 'unsupported',
      grokbot: 'native',
      'grok-build': 'native',
      cursor: 'adapted',
    });
    assert.equal(pills.filter((p) => /grok/i.test(p.label)).length, 2);
    assert.equal(pills.find((p) => p.key === 'grok-bot')?.state, 'unsupported');
    assert.equal(pills.find((p) => p.key === 'grok-build')?.label, 'Grok Build (Cursor)');
    assert.equal(pills.find((p) => p.key === 'grok-build')?.state, 'native');
    assert.equal(pills.some((p) => p.key === 'cursor' || p.key === 'grokbot'), false);

    // isSafeActionHref blocks traversal/query in /bundles/
    assert.equal(isSafeActionHref('/bundles/valid-item.skill'), true);
    assert.equal(isSafeActionHref('/bundles/../etc/passwd'), false);
    assert.equal(isSafeActionHref('/bundles/foo.skill?x=1'), false);

    assert.equal(
      getPrimaryAction(pluginItem, 'ChatGPT').href,
      'https://chatgpt.com/plugins/gpt_plg?open_in_app'
    );
    assert.equal(
      getPrimaryAction(pluginItem, 'Antigravity').href,
      'antigravity://plugin/ag-plg'
    );
    assert.equal(
      getPrimaryAction(pluginItem, 'Codex').href,
      'codex://plugins/install/cdx-plg?marketplace=official'
    );
    assert.match(
      getPrimaryAction(remoteMcpItem, 'Grok Build').href,
      /^cursor:\/\/anysphere\.cursor-deeplink\/mcp\/install\?name=acme-remote-mcp&config=/
    );
    assert.match(
      getPrimaryAction(remoteMcpItem, 'VS Code').href,
      /^https:\/\/vscode\.dev\/redirect\?url=vscode%3Amcp%2Finstall/
    );

    // Remote MCP honest hosting label
    assert.equal(isRemoteMcp(remoteMcpItem), true);
    assert.equal(remoteHostBadgeLabel(remoteMcpItem), 'Hosted by Acme (Remote)');
    assert.equal(isRemoteMcp(skillItem), false);
    assert.equal(remoteHostBadgeLabel(skillItem), null);

    // Curated daily-grokbot-kit exists
    const dailyKit = STARTER_KITS.find((k) => k.slug === 'daily-grokbot-kit');
    assert.ok(dailyKit, 'Expected daily-grokbot-kit in STARTER_KITS');
    assert.ok(dailyKit.abilityIds.length >= 4);

    // Zero stale harness config paths in SetupGuide & InstallPopover
    const setupSrc = fs.readFileSync(path.join(webRoot, 'src/components/SetupGuide.tsx'), 'utf8');
    const popoverSrc = fs.readFileSync(path.join(webRoot, 'src/components/InstallPopover.tsx'), 'utf8');
    for (const [name, src] of [['SetupGuide.tsx', setupSrc], ['InstallPopover.tsx', popoverSrc]]) {
      assert.equal(src.includes('.grokbot/'), false, `Stale .grokbot/ path in ${name}`);
      assert.equal(src.includes('.agent/skills/'), false, `Stale .agent/skills/ path in ${name}`);
      assert.equal(src.includes('.codex/mcp.json'), false, `Stale .codex/mcp.json path in ${name}`);
      assert.equal(src.includes('antigravity/mcp_config.json'), false, `Stale antigravity/mcp_config.json in ${name}`);
      assert.equal(src.includes('claude-cli://open'), false, `Stale claude-cli://open in ${name}`);
    }
    assert.match(setupSrc, /\.grok\/config\.toml/);
    assert.match(setupSrc, /\.gemini\/config\/mcp_config\.json/);
    assert.match(setupSrc, /load_ability/);

    // Persistent single header, ClientRouter, theme-color, /grokbot redirect, Explore filtering & unified modal
    const layoutSrc = fs.readFileSync(path.join(webRoot, 'src/layouts/Layout.astro'), 'utf8');
    const grokRedirectSrc = fs.readFileSync(path.join(webRoot, 'src/pages/grokbot.astro'), 'utf8');
    const headers = fs.readFileSync(path.join(webRoot, 'public/_headers'), 'utf8');
    const gallerySrc = fs.readFileSync(path.join(webRoot, 'src/components/SkilltomeGallery.tsx'), 'utf8');
    const modalSrc = fs.readFileSync(path.join(webRoot, 'src/components/AbilityModal.tsx'), 'utf8');
    const cardSrc = fs.readFileSync(path.join(webRoot, 'src/components/AbilityCard.tsx'), 'utf8');
    const lifecycleSrc = fs.readFileSync(path.join(webRoot, 'src/components/KitLifecycleBadge.tsx'), 'utf8');

    assert.match(layoutSrc, /<ClientRouter\s*\/>/);
    assert.match(layoutSrc, /name="theme-color"/);
    assert.match(layoutSrc, /transition:persist="header-controls"/);
    assert.equal(layoutSrc.includes('href="/grokbot"'), false, 'Grokbot must be removed from shared header and footer');
    assert.match(grokRedirectSrc, /url=\/\?app=grokbot/);
    assert.equal(fs.existsSync(path.join(webRoot, 'src/components/GrokbotHub.tsx')), false);
    assert.equal(fs.existsSync(path.join(webRoot, 'src/components/AbilitySheet.tsx')), false);

    assert.match(headers, /^\/grokbot$/m);
    assert.match(headers, /^\/grokbot\/\*$/m);
    assert.match(gallerySrc, /id: 'new-rising', label: 'New & Rising'/);
    assert.match(gallerySrc, /SEARCH_DEBOUNCE_MS/);
    assert.match(gallerySrc, /searchAbilities/);
    assert.match(gallerySrc, /More apps/);
    assert.match(gallerySrc, /appCompatibleItems/);
    assert.match(gallerySrc, /availableTypeTabs/);
    assert.match(gallerySrc, /parseAppQueryParam/);
    assert.equal(gallerySrc.includes('Open /grokbot'), false);
    assert.match(gallerySrc, /removeAttribute\('data-pending-app'\)/);
    assert.match(gallerySrc, /isLoadingSelectedApp/);
    assert.match(gallerySrc, /!catalogLoaded\s*&&\s*!indexFailed/);
    assert.match(gallerySrc, /KitLifecycleBadge/);
    assert.match(modalSrc, /Details &amp; source/);
    assert.match(modalSrc, /formatCompatPills/);
    assert.equal(/>\s*Copy(\s+URL|\s+CLI)?\s*</i.test(gallerySrc), false);
    assert.equal(/>\s*Copy(\s+URL|\s+CLI)?\s*</i.test(cardSrc), false);
    assert.equal(/>\s*Copy(\s+URL|\s+CLI)?\s*</i.test(modalSrc), false);
    assert.equal(/>\s*Copy(\s+URL|\s+CLI)?\s*</i.test(popoverSrc), false);

    for (const status of ['drift-hold', 'quarantined', 'tombstoned', 'removed']) {
      assert.ok(lifecycleSrc.includes(status), `KitLifecycleBadge missing status ${status}`);
    }
  });

  it('uses split security reports, decouples index.html to 18 SSR cards + slim catalog-index.json, and emits sharded llms-*.txt feeds (Ticket 27)', async () => {
    for (const rel of [
      'src/pages/trust.astro',
      'src/pages/ability/[id].astro',
      'src/pages/api/v1/abilities/[id].json.ts',
    ]) {
      const src = fs.readFileSync(path.join(webRoot, rel), 'utf8');
      assert.equal(
        src.includes("data/security-reports.json"),
        false,
        `${rel} must not import monolithic security-reports.json directly`
      );
    }

    assert.equal(fs.existsSync(path.join(webRoot, 'src/data/security-summary.json')), true);
    const summary = JSON.parse(fs.readFileSync(path.join(webRoot, 'src/data/security-summary.json'), 'utf8'));
    const catalog = JSON.parse(fs.readFileSync(path.join(webRoot, 'src/data/catalog.json'), 'utf8'));
    const gitCount = catalog.items.filter((i) => (i.source?.kind ?? 'git') === 'git').length;
    assert.equal(summary.totalScanned, gitCount);
    assert.ok(fs.statSync(path.join(webRoot, 'src/data/security-summary.json')).size < 25_000);

    const headers = fs.readFileSync(path.join(webRoot, 'public/_headers'), 'utf8');
    assert.match(headers, /^\/llms-\*\.txt$/m);

    const llmsMod = await import('../src/lib/llms-feeds.ts');
    const compactOut = llmsMod.renderCompactLlmsTxt(
      {
        version: '1.0',
        generatedAt: '2026-12-22T00:00:00.000Z',
        items: Array.from({ length: 450 }, (_, idx) => ({
          id: `item-${idx}`,
          type: 'skill',
          source: { kind: 'git', repo: 'acme/skills', commit: 'a'.repeat(40), license: 'MIT' },
          storefront: { displayName: `Item ${idx}`, category: 'engineering', tagline: 'Test item.', highlights: ['Fast'] },
          audit: { tier: idx < 5 ? 'featured' : 'listed', craftScore: 85, harnessCompat: {} },
        })),
      },
      [],
      { compactThreshold: 400 }
    );
    assert.match(compactOut, /Compact Mode/);
    assert.match(compactOut, /\/llms-skills\.txt/);
    assert.match(compactOut, /\/llms-routines\.txt/);
    assert.equal(compactOut.includes('Item 449'), false, 'Compact mode should omit non-featured tail items');

    // When dist/ is built, verify decoupled index.html, minified catalog-index.json, and 6 llms shards
    const distDir = path.join(webRoot, 'dist');
    if (fs.existsSync(path.join(distDir, 'index.html'))) {
      const indexHtml = fs.readFileSync(path.join(distDir, 'index.html'), 'utf8');
      const cardMatches = indexHtml.match(/class="fm-clean-card-top"/g) || [];
      assert.equal(cardMatches.length, 18, `Expected exactly 18 SSR cards in dist/index.html, got ${cardMatches.length}`);
      assert.equal(
        indexHtml.includes('plainSummary'),
        false,
        'dist/index.html must not embed full monolithic catalog plainSummary data'
      );

      const slimRaw = fs.readFileSync(path.join(distDir, 'api/v1/catalog-index.json'), 'utf8');
      assert.equal(slimRaw.includes('\n'), false, 'catalog-index.json must be minified');
      const slim = JSON.parse(slimRaw);
      assert.equal(slim.totalCount, catalog.items.length);
      assert.equal(slim.items.length, catalog.items.length);

      for (const shard of ['skills', 'plugins', 'mcps', 'agents', 'teams', 'routines']) {
        const shardPath = path.join(distDir, `llms-${shard}.txt`);
        assert.equal(fs.existsSync(shardPath), true, `Missing built /llms-${shard}.txt`);
      }

      // Regression: marketplace-listing items never emit 404 .zip links, false [Permissive], License: undefined, or synthetic securityReports
      const botJson = JSON.parse(fs.readFileSync(path.join(distDir, 'api/v1/abilities/grok-bot-engineer.json'), 'utf8'));
      assert.equal(botJson.downloads.zip, null);
      assert.equal(botJson.downloads.skill, null);
      assert.equal(botJson.links.upstream, 'https://x.ai/bot/SxqbG1NT5qEw7ggmHqQu_');
      assert.equal(botJson.ability.audit.sourceScanned, false);
      assert.equal(botJson.securityReport, null);

      const remoteMcpJson = JSON.parse(fs.readFileSync(path.join(distDir, 'api/v1/abilities/supabase-data-mcp.json'), 'utf8'));
      assert.equal(remoteMcpJson.securityReport, null);

      for (const feedName of ['llms.txt', 'llms-agents.txt', 'llms-full.txt']) {
        const txt = fs.readFileSync(path.join(distDir, feedName), 'utf8');
        assert.equal(/\/bundles\/grok-bot-/.test(txt), false, `${feedName} leaked 404 bundle URL for grok-bot-*`);
        assert.equal(txt.includes('License: undefined'), false, `${feedName} emitted License: undefined`);
        assert.match(txt, /\[Hosted on xAI Marketplace\]|Hosting: xAI Marketplace/);
      }

      const linksSrc = fs.readFileSync(path.join(webRoot, 'src/pages/links.astro'), 'utf8');
      assert.equal(linksSrc.includes("href: '/grokbot'"), false, 'links.astro must not link stale /grokbot hub');
    }
  });

  it('resolves security reports at build time, renders truthful /trust counts, and uses clean scan UI badges (Ticket 28)', async () => {
    const secMod = await import('../src/lib/security-reports.ts');
    const summary = secMod.loadSecuritySummary();
    assert.ok(summary.totalScanned > 0, `Expected totalScanned > 0, got ${summary.totalScanned}`);
    assert.equal(summary.cleanCount + summary.observedCount, summary.totalScanned);

    const cleanReport = secMod.loadSecurityReportById('academy-learning-guide');
    assert.notEqual(cleanReport, null, 'Expected non-null security report for academy-learning-guide');

    const observedReport = secMod.loadSecurityReportById('ai-batch-jobs-guide');
    assert.notEqual(observedReport, null, 'Expected non-null security report for ai-batch-jobs-guide');
    assert.ok(observedReport.riskScore > 0, `Expected ai-batch-jobs-guide riskScore > 0, got ${observedReport.riskScore}`);
    assert.ok(
      observedReport.observationCount > 0,
      `Expected ai-batch-jobs-guide observationCount > 0, got ${observedReport.observationCount}`
    );

    const distDir = path.join(webRoot, 'dist');
    if (fs.existsSync(path.join(distDir, 'index.html'))) {
      const catalog = JSON.parse(fs.readFileSync(path.join(webRoot, 'src/data/catalog.json'), 'utf8'));
      const gitItems = catalog.items.filter((item) => (item.source?.kind ?? 'git') === 'git');
      assert.ok(gitItems.length > 0, 'Expected git-backed items in catalog.json');
      for (const item of gitItems) {
        const apiPath = path.join(distDir, `api/v1/abilities/${item.id}.json`);
        assert.equal(fs.existsSync(apiPath), true, `Missing built API payload ${apiPath}`);
        const payload = JSON.parse(fs.readFileSync(apiPath, 'utf8'));
        const split = secMod.loadSecurityReportById(item.id);
        assert.notEqual(payload.securityReport, null, `Expected non-null securityReport in dist API for ${item.id}`);
        assert.notEqual(split, null, `Expected non-null split security report for ${item.id}`);
        assert.equal(payload.securityReport.riskScore, split.riskScore, `riskScore mismatch for ${item.id}`);
        assert.equal(
          payload.securityReport.observationCount,
          split.observationCount,
          `observationCount mismatch for ${item.id}`
        );
        assert.equal(
          payload.securityReport.scannerVersion,
          split.scannerVersion,
          `scannerVersion mismatch for ${item.id}`
        );
      }

      const trustHtml = fs.readFileSync(path.join(distDir, 'trust/index.html'), 'utf8');
      assert.ok(trustHtml.includes('Live Scan Example:'), 'Expected Live Scan Example: in dist/trust/index.html');
      assert.equal(trustHtml.includes('0 Clean (0%)'), false, 'dist/trust/index.html must not contain 0 Clean (0%)');
      assert.equal(
        trustHtml.includes('0 Reviewed (max 0/100)'),
        false,
        'dist/trust/index.html must not contain 0 Reviewed (max 0/100)'
      );
      assert.equal(trustHtml.includes('20 Rejected'), false, 'dist/trust/index.html must not contain 20 Rejected');
      assert.equal(
        trustHtml.includes('20 quarantined'),
        false,
        'dist/trust/index.html must not contain 20 quarantined'
      );

      const cleanAbilityHtml = fs.readFileSync(
        path.join(distDir, 'ability/academy-learning-guide/index.html'),
        'utf8'
      );
      assert.match(
        cleanAbilityHtml,
        /id="fm-tab-security"[\s\S]*?<span class="fm-tab-badge">Clean<\/span>/,
        'Expected Clean badge on Security scan tab for academy-learning-guide'
      );
      assert.equal(
        /id="fm-tab-security"[\s\S]*?<span class="fm-tab-badge">0<\/span>/.test(cleanAbilityHtml),
        false,
        'Security scan tab must not render bare >0< badge'
      );
    }
  });

  it('implements mobile phone layout invariants, viewport-fit, touch scroll bg, and detail My Kit action', () => {
    const layoutSrc = fs.readFileSync(path.join(webRoot, 'src/layouts/Layout.astro'), 'utf8');
    const kitCss = fs.readFileSync(path.join(webRoot, '../../packages/design-kit/kit.css'), 'utf8');
    const appCss = fs.readFileSync(path.join(webRoot, 'src/styles/app.css'), 'utf8');
    const tabsSrc = fs.readFileSync(path.join(webRoot, 'src/components/AbilityDetailTabs.tsx'), 'utf8');
    const glyphsSrc = fs.readFileSync(path.join(webRoot, 'src/components/ActionGlyphs.tsx'), 'utf8');
    const popoverSrc = fs.readFileSync(path.join(webRoot, 'src/components/InstallPopover.tsx'), 'utf8');

    assert.match(layoutSrc, /viewport-fit=cover/);
    assert.match(kitCss, /@media \(hover: none\) and \(pointer: coarse\)[\s\S]*background-attachment:\s*scroll/);
    assert.match(appCss, /\.fm-detail-tabs\s*\{[\s\S]*?flex-wrap:\s*nowrap/);
    assert.match(appCss, /\.fm-install-apps\s*\{[\s\S]*?flex-wrap:\s*nowrap/);
    assert.match(appCss, /\.fm-modal-backdrop\s*\{[\s\S]*?align-items:\s*flex-end/);
    assert.match(appCss, /font-size:\s*16px/);
    assert.match(tabsSrc, /onToggleKit=/);
    assert.match(glyphsSrc, /export function DownloadGlyph\(/);
    assert.ok(popoverSrc.includes('Download .skill'), 'Expected Download .skill label in InstallPopover.tsx');
    assert.ok(popoverSrc.includes('Download .zip'), 'Expected Download .zip label in InstallPopover.tsx');
    assert.ok(
      popoverSrc.includes('<span>More options</span>'),
      'Expected More options disclosure label in InstallPopover.tsx'
    );
    const popoverIdx = tabsSrc.indexOf('<InstallPopover');
    const logoStripIdx = tabsSrc.indexOf('fm-logo-strip');
    assert.ok(
      popoverIdx !== -1 && logoStripIdx !== -1 && popoverIdx < logoStripIdx,
      'Expected <InstallPopover to appear before fm-logo-strip in AbilityDetailTabs.tsx'
    );
    const shareSrc = fs.readFileSync(path.join(webRoot, 'src/lib/share.ts'), 'utf8');
    const actionsSrc = fs.readFileSync(path.join(webRoot, 'src/lib/install-actions.ts'), 'utf8');
    const useKitSrc = fs.readFileSync(path.join(webRoot, 'src/hooks/useKitSync.ts'), 'utf8');
    const accountDashSrc = fs.readFileSync(path.join(webRoot, 'src/components/AccountDashboard.tsx'), 'utf8');
    assert.match(glyphsSrc, /export function ShareGlyph\(/);
    assert.match(shareSrc, /navigator\.share/);
    assert.match(popoverSrc, /ShareGlyph/);
    assert.equal(popoverSrc.includes('Local MCP config file: .mcp.json'), false);
    assert.equal(/>\s*Copy(\s+URL|\s+CLI)?\s*</i.test(popoverSrc), false);
    assert.match(actionsSrc, /case 'ChatGPT':[\s\S]*?Settings → Apps & Connectors/);
    assert.match(tabsSrc, /<ActionToast/);
    assert.match(useKitSrc, /Saved to Cloud Kit/);
    assert.match(accountDashSrc, /skilltome-my-kit/);
    assert.match(accountDashSrc, /Share Kit/);

    const cardSrc = fs.readFileSync(path.join(webRoot, 'src/components/AbilityCard.tsx'), 'utf8');
    const gallerySrc = fs.readFileSync(path.join(webRoot, 'src/components/SkilltomeGallery.tsx'), 'utf8');
    assert.match(cardSrc, /getPrimaryAction/);
    assert.match(cardSrc, /stopPropagation/);
    assert.match(gallerySrc, /directLaunchRank/);
    assert.ok(gallerySrc.includes('Bots & Agents'), 'Expected Bots & Agents tab label for Grokbot');
    assert.ok(gallerySrc.includes('Connectors (MCP)'), 'Expected Connectors (MCP) tab label for Grokbot');
    assert.match(popoverSrc, /singleCompatState === 'unsupported'/);
    assert.ok(popoverSrc.includes('Browse Grokbot Bots & Plugins →'));
    assert.ok(popoverSrc.includes('Open blueprint ↗'));
  });

  it('keeps /setup aligned with VS Code / Copilot, Antigravity personal MCP, legacy Cursor path, and generic copy feedback', () => {
    const setupSrc = fs.readFileSync(path.join(webRoot, 'src/components/SetupGuide.tsx'), 'utf8');

    // VS Code / Copilot tab with .vscode/mcp.json, .github/skills/, and servers schema
    assert.match(
      setupSrc,
      /id:\s*'vscode'[\s\S]*?label:\s*'VS Code \/ Copilot'[\s\S]*?path:\s*'\.vscode\/mcp\.json \(local skills: \.github\/skills\/\)'[\s\S]*?servers:\s*\{[\s\S]*?skilltome:\s*\{[\s\S]*?type:\s*'http'[\s\S]*?url:\s*MCP_URL[\s\S]*?'skilltome-personal':\s*\{[\s\S]*?type:\s*'http'[\s\S]*?url:\s*PERSONAL_MCP_URL/
    );
    assert.match(
      setupSrc,
      /<PlatformLogo\s+platform=\{c\.id === 'claude-code' \? 'claude' : c\.id\}/
    );

    // Antigravity includes both public and personal serverUrl entries
    assert.match(
      setupSrc,
      /id:\s*'antigravity'[\s\S]*?mcpServers:\s*\{[\s\S]*?skilltome:\s*\{[\s\S]*?serverUrl:\s*MCP_URL[\s\S]*?'skilltome-personal':\s*\{[\s\S]*?serverUrl:\s*PERSONAL_MCP_URL/
    );

    // Antigravity explains the one-time code its sign-in ends on
    assert.match(setupSrc, /id:\s*'antigravity'[\s\S]*?signInSteps:[\s\S]*?one-time code\. Paste it back into Antigravity[\s\S]*?id:\s*'codex'/);
    assert.match(setupSrc, /current\.signInSteps\.map/);

    // Grok Build clarifies legacy Cursor config path
    assert.match(
      setupSrc,
      /id:\s*'grok-build'[\s\S]*?path:\s*'\.grok\/config\.toml \(legacy Cursor: \.cursor\/mcp\.json\)'/
    );

    // Copy button feedback works for both JSON and TOML
    assert.ok(setupSrc.includes("'Copied config'"), "Expected 'Copied config' feedback in SetupGuide.tsx");
    assert.equal(setupSrc.includes('Copied JSON config'), false, "Found stale 'Copied JSON config' in SetupGuide.tsx");
  });

  it('delivers verified plugins, remote MCP connectors, universal Connectors (MCP) tab, and direct card CTAs across all 7 apps', () => {
    const catalog = JSON.parse(fs.readFileSync(path.join(webRoot, 'src/data/catalog.json'), 'utf8'));
    const items = catalog.items;
    const isCompat = (item, key) => ['native', 'adapted'].includes(item.audit?.harnessCompat?.[key]);
    const isRemote = (item) =>
      item.type === 'mcp' && Boolean(item.source?.remoteUrl || item.install?.remoteUrl);

    assert.ok(items.filter((i) => isCompat(i, 'chatgpt') && i.install?.marketplaceIds?.chatgpt).length >= 12);
    assert.ok(items.filter((i) => isCompat(i, 'chatgpt') && isRemote(i)).length >= 20);
    assert.ok(items.filter((i) => isCompat(i, 'codex') && i.install?.marketplaceIds?.codex).length >= 19);
    assert.ok(
      items.filter((i) => isCompat(i, 'grok-build') && i.type === 'plugin' && i.install?.marketplaceIds?.['grok-marketplace']).length >= 3
    );
    assert.ok(items.filter((i) => isCompat(i, 'grok-build') && isRemote(i)).length >= 20);
    assert.ok(
      items.filter((i) => isCompat(i, 'copilot-cli') && i.type === 'mcp' && (i.install?.marketplaceIds?.['mcp-registry'] || isRemote(i))).length >= 20
    );
    // Temporarily 9 while chrome-devtools-plugin is removed (#49) and 3 claude-official listings are withheld (<70 craft)
    assert.ok(items.filter((i) => isCompat(i, 'claude-code') && i.install?.marketplaceIds?.['claude-official']).length >= 9);
    assert.ok(items.filter((i) => isCompat(i, 'claude-code') && i.type === 'mcp').length >= 20);
    assert.ok(items.filter((i) => i.audit?.harnessCompat?.antigravity === 'native' && i.type === 'plugin').length >= 4);
    assert.ok(items.filter((i) => isCompat(i, 'antigravity') && i.type === 'mcp').length >= 20);
    assert.ok(
      items.filter((i) => isCompat(i, 'grok-bot') && (i.install?.marketplaceIds?.['grok-bot'] || i.install?.marketplaceIds?.['grok-bot-template'])).length >= 15
    );
    assert.ok(items.filter((i) => isCompat(i, 'grok-bot') && isRemote(i)).length >= 20);

    const gallerySrc = fs.readFileSync(path.join(webRoot, 'src/components/SkilltomeGallery.tsx'), 'utf8');
    const cardSrc = fs.readFileSync(path.join(webRoot, 'src/components/AbilityCard.tsx'), 'utf8');
    const actionsSrc = fs.readFileSync(path.join(webRoot, 'src/lib/install-actions.ts'), 'utf8');
    assert.match(gallerySrc, /\{\s*id:\s*'mcp',\s*label:\s*'Connectors \(MCP\)'\s*\}/);
    assert.match(cardSrc, /primaryAction\.kind === 'download'/);
    assert.match(cardSrc, /primaryAction\.label === 'Connect'/);
    assert.ok(actionsSrc.includes('Official OpenAI Plugin'));
    assert.equal(/>\s*Copy(\s+URL|\s+CLI)?\s*</i.test(cardSrc), false);
    assert.equal(/#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\(/.test(cardSrc), false);
  });
});
