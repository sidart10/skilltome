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
      'src/components/AbilitySheet.tsx',
      'src/components/ActionToast.tsx',
      'src/components/GrokbotHub.tsx',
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
        assert.equal(
          /^\s*(?:<!doctype html|<html)/i.test(body),
          false,
          `/s/${item.id} must serve raw Markdown, not HTML`
        );
      }
    }
  });

  it('implements verified 7-app 1-click actions, zero Copy card labels, remote-mcp badge, /grokbot hub, daily-grokbot-kit, and lifecycle badges (Ticket 22)', async () => {
    const actionsMod = await import('../src/lib/install-actions.ts');
    const {
      ALL_AI_APPS,
      PRIMARY_AI_APPS,
      EXTRA_AI_APPS,
      appToCliTarget,
      buildCliCommand,
      buildMcpSnippet,
      getPrimaryAction,
      isRemoteMcp,
      isSafeActionHref,
      itemHasSkillMd,
      remoteHostBadgeLabel,
    } = actionsMod;

    assert.deepEqual([...PRIMARY_AI_APPS], ['Claude', 'ChatGPT', 'Antigravity', 'Codex', 'Grokbot']);
    assert.deepEqual([...EXTRA_AI_APPS], ['Cursor', 'VS Code']);
    assert.equal(ALL_AI_APPS.length, 7);
    assert.equal(appToCliTarget('Grokbot'), 'grok-build');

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

    // Outcome verbs only — zero "Copy" labels across all 7 apps & item types
    for (const app of ALL_AI_APPS) {
      for (const item of [skillItem, pluginItem, botTemplateItem, routineItem, remoteMcpItem, mcpbItem]) {
        const action = getPrimaryAction(item, app, { grokMode: 'cloud', inKit: false });
        assert.equal(/\bcopy\b/i.test(action.label), false, `Forbidden Copy verb on ${app}/${item.id}: ${action.label}`);
        if (action.href) {
          assert.equal(isSafeActionHref(action.href), true, `Unsafe href on ${app}/${item.id}: ${action.href}`);
        }
      }
    }

    // Specific verified protocol checks
    const grokSkill = getPrimaryAction(skillItem, 'Grokbot', { grokMode: 'cloud' });
    assert.equal(grokSkill.label, 'Open');
    assert.match(grokSkill.href, /^grokbot:\/\/app\/v1\/prompt\?text=/);
    assert.ok(grokSkill.href.includes('%2Fs%2Fmorning-brief'));
    assert.ok(grokSkill.href.length < 1000);

    const grokCli = getPrimaryAction(skillItem, 'Grokbot', { grokMode: 'cli' });
    assert.equal(grokCli.label, 'Install');
    assert.equal(grokCli.command, 'npx skilltome add morning-brief --agent grok-build');

    assert.equal(getPrimaryAction(pluginItem, 'Grokbot').href, 'https://x.ai/bot/plugin/plg_123');
    assert.equal(getPrimaryAction(botTemplateItem, 'Grokbot').label, 'Use Bot');
    assert.equal(getPrimaryAction(botTemplateItem, 'Grokbot').href, 'https://x.ai/bot/bot_abc');

    assert.equal(getPrimaryAction(mcpbItem, 'Claude').label, 'Install');
    assert.equal(getPrimaryAction(mcpbItem, 'Claude').href, '/bundles/local-tool-mcp.mcpb');
    assert.equal(itemHasSkillMd(mcpbItem), false);
    assert.equal(itemHasSkillMd(remoteMcpItem), false);
    assert.equal(itemHasSkillMd(pluginItem), false);
    assert.equal(itemHasSkillMd({ type: 'skill' }), false, 'itemHasSkillMd must fail closed when install.hasSkillMd is omitted');
    assert.match(getPrimaryAction(skillItem, 'Claude').href, /^claude:\/\/claude\.ai\/new\?q=/);
    // Claude only opens SKILL.md skills, never plugins/agents/teams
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
      buildCliCommand(remoteMcpItem, 'Grokbot', 'cli'),
      'grok mcp add --transport http acme-remote-mcp https://mcp.acme.example/mcp'
    );

    // buildMcpSnippet produces TOML for Codex/Grokbot and serverUrl JSON for Antigravity
    const codexSnippet = buildMcpSnippet([remoteMcpItem], 'Codex');
    assert.equal(codexSnippet.format, 'toml');
    assert.match(codexSnippet.code, /^\[mcp_servers\.acme-remote-mcp\]/m);
    const grokSnippet = buildMcpSnippet([remoteMcpItem], 'Grokbot');
    assert.equal(grokSnippet.format, 'toml');
    const agSnippet = buildMcpSnippet([remoteMcpItem], 'Antigravity');
    assert.equal(agSnippet.format, 'json');
    assert.match(agSnippet.code, /"serverUrl": "https:\/\/mcp\.acme\.example\/mcp"/);

    // isSafeActionHref blocks traversal/query in /bundles/
    assert.equal(isSafeActionHref('/bundles/valid-item.skill'), true);
    assert.equal(isSafeActionHref('/bundles/../etc/passwd'), false);
    assert.equal(isSafeActionHref('/bundles/foo.skill?x=1'), false);

    // Grok Bot deep link clamps oversized titles under 1,000 encoded chars
    const hugeTitleItem = {
      ...skillItem,
      storefront: { ...skillItem.storefront, displayName: 'A'.repeat(1200) },
    };
    const hugeGrok = getPrimaryAction(hugeTitleItem, 'Grokbot', { grokMode: 'cloud' });
    assert.ok(hugeGrok.href.length <= 1000, `Grok Bot URL exceeded 1000 chars: ${hugeGrok.href.length}`);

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
    assert.equal(getPrimaryAction(routineItem, 'Codex').href, 'codex://automations');
    assert.match(
      getPrimaryAction(remoteMcpItem, 'Cursor').href,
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

    // Curated daily-grokbot-kit exists and resolves real catalog items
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
    }
    assert.match(setupSrc, /\.grok\/config\.toml/);
    assert.match(setupSrc, /\.gemini\/config\/mcp_config\.json/);
    assert.match(setupSrc, /load_ability/);

    // /grokbot hub, _headers, New & Rising sort, debounced search, More apps, and zero Copy text on cards
    const headers = fs.readFileSync(path.join(webRoot, 'public/_headers'), 'utf8');
    const gallerySrc = fs.readFileSync(path.join(webRoot, 'src/components/SkilltomeGallery.tsx'), 'utf8');
    const grokHubSrc = fs.readFileSync(path.join(webRoot, 'src/components/GrokbotHub.tsx'), 'utf8');
    const sheetSrc = fs.readFileSync(path.join(webRoot, 'src/components/AbilitySheet.tsx'), 'utf8');
    const lifecycleSrc = fs.readFileSync(path.join(webRoot, 'src/components/KitLifecycleBadge.tsx'), 'utf8');

    assert.equal(fs.existsSync(path.join(webRoot, 'src/pages/grokbot.astro')), true);
    assert.match(headers, /^\/grokbot$/m);
    assert.match(headers, /^\/grokbot\/\*$/m);
    assert.match(gallerySrc, /id: 'new-rising', label: 'New & Rising'/);
    assert.match(gallerySrc, /SEARCH_DEBOUNCE_MS/);
    assert.match(gallerySrc, /searchIndex/);
    assert.match(gallerySrc, /More apps/);
    assert.match(gallerySrc, /Open \/grokbot →/);
    assert.match(gallerySrc, /KitLifecycleBadge/);
    assert.match(grokHubSrc, /Grok Build CLI/);
    assert.match(grokHubSrc, /Routines/);
    assert.match(grokHubSrc, /fm-starter-strip/);
    assert.match(sheetSrc, /Install options/);
    assert.match(sheetSrc, /Details &amp; source/);
    assert.equal(/>\s*Copy(\s+URL|\s+CLI)?\s*</i.test(gallerySrc), false);
    assert.equal(/>\s*Copy(\s+URL|\s+CLI)?\s*</i.test(grokHubSrc), false);
    assert.equal(/>\s*Copy(\s+URL|\s+CLI)?\s*</i.test(sheetSrc), false);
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
    assert.equal(summary.totalScanned, catalog.items.length);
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
      for (const id of ['academy-learning-guide', 'ai-batch-jobs-guide']) {
        const apiPath = path.join(distDir, `api/v1/abilities/${id}.json`);
        assert.equal(fs.existsSync(apiPath), true, `Missing built API payload ${apiPath}`);
        const payload = JSON.parse(fs.readFileSync(apiPath, 'utf8'));
        assert.notEqual(payload.securityReport, null, `Expected non-null securityReport in dist API for ${id}`);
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
});
