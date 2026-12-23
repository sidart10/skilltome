import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeGitBlobSha } from '@skilltome/inspector';
import {
  CLI_VERSION,
  SecurityError,
  addAbilities,
  fetchLifecycleOverrides,
  fetchUpstreamAbilityFiles,
  normalizeAbilityLifecycle,
  preflightAbilityBundle,
  readLockfile,
  removeAbility,
  runDoctor,
  syncAbilities,
  updateAbilities,
} from '../src/index.js';
import { runCli } from '../src/cli.js';
import {
  extractMcpServerSpec,
  preflightHarnessMcpConfig,
  removeHarnessMcpConfig,
} from '../src/mcp-config.js';
import { detectInstalledHarnesses, HARNESSES } from '../src/harnesses.js';

const COMMIT_A = '1111111111111111111111111111111111111111';
const COMMIT_B = '2222222222222222222222222222222222222222';

function makeCatalogFixture(commitOverride = COMMIT_A) {
  return {
    version: '1.0',
    generatedAt: '2026-12-20T00:00:00.000Z',
    items: [
      {
        id: 'calm-writing-coach',
        type: 'skill',
        source: {
          repo: 'skilltome-community/skills',
          path: 'skills/calm-writing-coach',
          commit: commitOverride,
          license: 'MIT',
        },
        storefront: {
          displayName: 'Calm Writing Coach',
          category: 'writing',
          tagline: 'Tightens drafts into clear, direct prose.',
          plainSummary: 'Edits memos and emails for clarity without losing your voice.',
          highlights: ['Crisp edits', 'Voice preserving', 'Zero fluff'],
          artifactSeed: 'frosted-orb-ring',
        },
        audit: {
          contentHash: 'a'.repeat(64),
          rubricVersion: '1.0',
          skillspectorRisk: 0,
          securityVerdict: 'pass',
          craftScore: 92,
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
      },
      {
        id: 'supabase-db-mcp',
        type: 'mcp',
        source: {
          repo: 'supabase-community/supabase-mcp',
          path: '',
          commit: commitOverride,
          license: 'Apache-2.0',
        },
        storefront: {
          displayName: 'Supabase DB Connector',
          category: 'work',
          tagline: 'Connects your AI safely to Supabase tables and SQL.',
          plainSummary: 'Inspect schemas and run read-safe queries directly from your AI app.',
          highlights: ['Schema inspection', 'Safe queries', 'Zero secret commits'],
          artifactSeed: 'translucent-hex-prism',
        },
        audit: {
          contentHash: 'b'.repeat(64),
          rubricVersion: '1.0',
          skillspectorRisk: 4,
          securityVerdict: 'pass',
          craftScore: 88,
          tier: 'featured',
          harnessCompat: {
            'claude-code': 'native',
            codex: 'native',
            cursor: 'native',
            opencode: 'native',
            'gemini-cli': 'native',
            'copilot-cli': 'adapted',
          },
        },
      },
      {
        id: 'release-guardian-pack',
        type: 'plugin',
        source: {
          repo: 'skilltome-community/release-guardian',
          path: 'plugin',
          commit: commitOverride,
          license: 'MIT',
        },
        storefront: {
          displayName: 'Release Guardian Pack',
          category: 'work',
          tagline: 'Pre-flight release checklists with optional Claude hooks.',
          plainSummary: 'Guides safe releases across all harnesses and installs hooks natively on Claude Code.',
          highlights: ['Release gates', 'Cross-harness skills', 'Native Claude hooks'],
          artifactSeed: 'layered-glass-planes',
        },
        audit: {
          contentHash: 'c'.repeat(64),
          rubricVersion: '1.0',
          skillspectorRisk: 6,
          securityVerdict: 'reviewed',
          craftScore: 86,
          tier: 'featured',
          harnessCompat: {
            'claude-code': 'native',
            codex: 'adapted',
            cursor: 'adapted',
            opencode: 'adapted',
            'gemini-cli': 'adapted',
            'copilot-cli': 'adapted',
          },
        },
      },
    ],
  };
}

function makeSignedFiles(fileMap) {
  const files = [];
  const expectedShas = {};
  for (const [relPath, text] of Object.entries(fileMap)) {
    const buf = Buffer.from(text, 'utf8');
    const sha = computeGitBlobSha(buf);
    files.push({ path: relPath, content: buf, gitBlobSha: sha });
    expectedShas[relPath] = sha;
  }
  return { files, expectedShas };
}

function createMockFetcher(version = 'v1') {
  return async (item) => {
    if (item.id === 'calm-writing-coach') {
      return makeSignedFiles({
        'SKILL.md': `# Calm Writing Coach (${version})\n\nTighten prose cleanly.\n`,
        'references/style.md': `Version: ${version}\n`,
      });
    }
    if (item.id === 'supabase-db-mcp') {
      return makeSignedFiles({
        'mcp.json': JSON.stringify(
          {
            mcpServers: {
              supabase: {
                command: 'npx',
                args: ['-y', '@supabase/mcp-server-supabase@0.5.0'],
                env: {
                  SUPABASE_ACCESS_TOKEN: 'sbp_should_never_be_written_literally',
                  SUPABASE_PROJECT_REF: '${SUPABASE_PROJECT_REF}',
                },
              },
            },
          },
          null,
          2
        ),
        'README.md': '# Supabase DB MCP\n',
      });
    }
    if (item.id === 'release-guardian-pack') {
      return makeSignedFiles({
        'SKILL.md': '# Release Guardian\n\nVerify tests before shipping.\n',
        'hooks/pre-push.sh': '#!/usr/bin/env bash\necho "Claude hook"\n',
        'hooks.json': JSON.stringify({ PreToolUse: [] }),
      });
    }
    throw new Error(`Unexpected fixture fetch for ${item.id}`);
  };
}

describe('@skilltome/cli end-to-end suite', () => {
  let tmpRoot;
  let workspaceDir;
  let homeDir;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-cli-test-'));
    workspaceDir = path.join(tmpRoot, 'workspace');
    homeDir = path.join(tmpRoot, 'home');
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.mkdirSync(homeDir, { recursive: true });

    // Mock 5 Tier-1 harness directories in the workspace
    for (const dir of ['.claude', '.codex', '.cursor', '.opencode', '.gemini']) {
      fs.mkdirSync(path.join(workspaceDir, dir), { recursive: true });
    }
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('supports search and inspect against catalog fixtures', async () => {
    const catalog = makeCatalogFixture();

    const searchRes = await runCli(['search', 'writing', '--type', 'skill'], {
      cwd: workspaceDir,
      homeDir,
      catalog,
    });
    assert.equal(searchRes.exitCode, 0, searchRes.stderr);
    assert.match(searchRes.stdout, /calm-writing-coach/);
    assert.doesNotMatch(searchRes.stdout, /supabase-db-mcp/);

    const catSearch = await runCli(['search', '--category', 'work'], {
      cwd: workspaceDir,
      homeDir,
      catalog,
    });
    assert.equal(catSearch.exitCode, 0);
    assert.match(catSearch.stdout, /supabase-db-mcp/);
    assert.match(catSearch.stdout, /release-guardian-pack/);

    const inspectRes = await runCli(['inspect', 'calm-writing-coach'], {
      cwd: workspaceDir,
      homeDir,
      catalog,
    });
    assert.equal(inspectRes.exitCode, 0, inspectRes.stderr);
    assert.match(inspectRes.stdout, /Calm Writing Coach/);
    assert.match(inspectRes.stdout, /MIT/);
    assert.match(inspectRes.stdout, /craft 92\/100/);
    assert.match(inspectRes.stdout, new RegExp(COMMIT_A));
    assert.match(inspectRes.stdout, /Crisp edits/);
  });

  it('runs add, sync, update, doctor, and remove across Claude Code, Codex, Cursor, OpenCode, and Gemini CLI', async () => {
    const catalogV1 = makeCatalogFixture(COMMIT_A);
    const fetchV1 = createMockFetcher('v1');

    // 1. Add portable skill with auto-detected 5 harnesses
    const addRes = await runCli(['add', 'calm-writing-coach'], {
      cwd: workspaceDir,
      homeDir,
      catalog: catalogV1,
      fetchFiles: fetchV1,
    });
    assert.equal(addRes.exitCode, 0, addRes.stderr);

    // Canonical directory exists once in .agents/skills/<id>
    const canonicalSkill = path.join(workspaceDir, '.agents/skills/calm-writing-coach/SKILL.md');
    assert.equal(fs.existsSync(canonicalSkill), true);
    assert.match(fs.readFileSync(canonicalSkill, 'utf8'), /\(v1\)/);

    // Symlinked into all 5 detected harnesses
    for (const harnessDir of ['.claude', '.codex', '.cursor', '.opencode', '.gemini']) {
      const bridgePath = path.join(workspaceDir, harnessDir, 'skills/calm-writing-coach');
      const lstat = fs.lstatSync(bridgePath);
      assert.equal(lstat.isSymbolicLink(), true, `${bridgePath} should be a symlink`);
      assert.equal(
        fs.readFileSync(path.join(bridgePath, 'SKILL.md'), 'utf8'),
        fs.readFileSync(canonicalSkill, 'utf8')
      );
    }

    // Lockfile is deterministic & contains pinned repo, commit, blobs, targets
    const lockV1 = readLockfile(workspaceDir);
    assert.equal(lockV1.abilities['calm-writing-coach'].commit, COMMIT_A);
    assert.deepEqual(lockV1.abilities['calm-writing-coach'].targets, [
      'claude',
      'codex',
      'cursor',
      'gemini',
      'opencode',
    ]);
    assert.ok(lockV1.abilities['calm-writing-coach'].blobs['SKILL.md']);

    // 2. Doctor passes on healthy install
    const docHealthy = await runDoctor({ cwd: workspaceDir, homeDir });
    assert.equal(docHealthy.healthy, true);
    assert.equal(docHealthy.checkedAbilities, 1);

    // 3. Delete canonical & bridges, then reproduce exact install via `sync`
    fs.rmSync(path.join(workspaceDir, '.agents'), { recursive: true, force: true });
    for (const harnessDir of ['.claude', '.codex', '.cursor', '.opencode', '.gemini']) {
      fs.rmSync(path.join(workspaceDir, harnessDir, 'skills'), { recursive: true, force: true });
    }
    const syncRes = await syncAbilities({ cwd: workspaceDir, homeDir, fetchFiles: fetchV1 });
    assert.equal(syncRes.syncedCount, 1);
    assert.equal(fs.existsSync(canonicalSkill), true);
    assert.equal(
      fs.lstatSync(path.join(workspaceDir, '.cursor/skills/calm-writing-coach')).isSymbolicLink(),
      true
    );

    // 4. Update to new pinned commit & verify updated content + lockfile
    const catalogV2 = makeCatalogFixture(COMMIT_B);
    const fetchV2 = createMockFetcher('v2');
    const updateRes = await updateAbilities({
      id: 'calm-writing-coach',
      cwd: workspaceDir,
      homeDir,
      catalog: catalogV2,
      fetchFiles: fetchV2,
    });
    assert.equal(updateRes.updated[0].changed, true);
    assert.equal(updateRes.updated[0].currentCommit, COMMIT_B);
    assert.match(fs.readFileSync(canonicalSkill, 'utf8'), /\(v2\)/);
    assert.equal(readLockfile(workspaceDir).abilities['calm-writing-coach'].commit, COMMIT_B);

    // 5. Doctor catches broken symlinks & tampered files
    fs.writeFileSync(canonicalSkill, 'tampered local content');
    const docTampered = await runDoctor({ cwd: workspaceDir, homeDir });
    assert.equal(docTampered.healthy, false);
    assert.ok(docTampered.issues.some((i) => i.kind === 'sha-mismatch'));

    // 6. Remove cleans canonical dir, all 5 bridges, and lockfile entry
    const rmRes = await removeAbility({ id: 'calm-writing-coach', cwd: workspaceDir, homeDir });
    assert.equal(rmRes.id, 'calm-writing-coach');
    assert.equal(fs.existsSync(path.join(workspaceDir, '.agents/skills/calm-writing-coach')), false);
    for (const harnessDir of ['.claude', '.codex', '.cursor', '.opencode', '.gemini']) {
      assert.equal(
        fs.existsSync(path.join(workspaceDir, harnessDir, 'skills/calm-writing-coach')),
        false
      );
    }
    assert.equal(readLockfile(workspaceDir).abilities['calm-writing-coach'], undefined);
  });

  it('merges MCP configs non-destructively, honors --dry-run, never writes secrets, and cleans cleanly on remove', async () => {
    const catalog = makeCatalogFixture();
    const fetchFiles = createMockFetcher('v1');

    // Seed pre-existing user configs with custom keys & existing MCP servers
    const claudeMcpPath = path.join(workspaceDir, '.mcp.json');
    const cursorMcpPath = path.join(workspaceDir, '.cursor/mcp.json');
    const geminiSettingsPath = path.join(workspaceDir, '.gemini/settings.json');
    const opencodePath = path.join(workspaceDir, '.opencode/opencode.json');

    const initialClaude = {
      customUserFlag: true,
      mcpServers: { existingServer: { command: 'node', args: ['existing.js'] } },
    };
    const initialGemini = {
      theme: 'liquid-dark',
      selectedAuthType: 'oauth-personal',
      mcpServers: { myCustomGeminiMcp: { url: 'https://example.internal/mcp' } },
    };
    const initialOpencode = {
      model: 'anthropic/claude-sonnet-4',
      mcp: { localDocs: { type: 'local', command: ['docs-mcp'] } },
    };

    fs.writeFileSync(claudeMcpPath, JSON.stringify(initialClaude, null, 2));
    fs.writeFileSync(geminiSettingsPath, JSON.stringify(initialGemini, null, 2));
    fs.writeFileSync(opencodePath, JSON.stringify(initialOpencode, null, 2));

    // 1. --dry-run must NOT modify existing configs or create new files/lockfile
    const dryRes = await runCli(
      ['add', 'supabase-db-mcp', '--agent', 'claude,cursor,gemini,opencode', '--dry-run'],
      { cwd: workspaceDir, homeDir, catalog, fetchFiles }
    );
    assert.equal(dryRes.exitCode, 0, dryRes.stderr);
    assert.match(dryRes.stdout, /\[dry-run\]/);
    assert.match(dryRes.stdout, /SUPABASE_ACCESS_TOKEN/);
    assert.deepEqual(JSON.parse(fs.readFileSync(claudeMcpPath, 'utf8')), initialClaude);
    assert.equal(fs.existsSync(cursorMcpPath), false);
    assert.equal(fs.existsSync(path.join(workspaceDir, 'skilltome.lock.json')), false);

    // 2. Real install merges non-destructively & scrubs secret literals into ${VAR} placeholders
    const addRes = await runCli(
      ['add', 'supabase-db-mcp', '--agent', 'claude,cursor,gemini,opencode'],
      { cwd: workspaceDir, homeDir, catalog, fetchFiles }
    );
    assert.equal(addRes.exitCode, 0, addRes.stderr);
    assert.match(addRes.stdout, /SUPABASE_ACCESS_TOKEN/);

    const claudeAfter = JSON.parse(fs.readFileSync(claudeMcpPath, 'utf8'));
    assert.equal(claudeAfter.customUserFlag, true);
    assert.deepEqual(claudeAfter.mcpServers.existingServer, initialClaude.mcpServers.existingServer);
    assert.equal(claudeAfter.mcpServers.supabase.env.SUPABASE_ACCESS_TOKEN, '${SUPABASE_ACCESS_TOKEN}');
    assert.doesNotMatch(fs.readFileSync(claudeMcpPath, 'utf8'), /sbp_should_never_be_written_literally/);

    const geminiAfter = JSON.parse(fs.readFileSync(geminiSettingsPath, 'utf8'));
    assert.equal(geminiAfter.theme, 'liquid-dark');
    assert.equal(geminiAfter.selectedAuthType, 'oauth-personal');
    assert.deepEqual(geminiAfter.mcpServers.myCustomGeminiMcp, initialGemini.mcpServers.myCustomGeminiMcp);
    assert.ok(geminiAfter.mcpServers.supabase);

    const opencodeAfter = JSON.parse(fs.readFileSync(opencodePath, 'utf8'));
    assert.equal(opencodeAfter.model, 'anthropic/claude-sonnet-4');
    assert.deepEqual(opencodeAfter.mcp.localDocs, initialOpencode.mcp.localDocs);
    assert.equal(opencodeAfter.mcp.supabase.type, 'local');

    // 3. Doctor warns about missing required env vars when unset
    const docMissingEnv = await runDoctor({ cwd: workspaceDir, homeDir, env: {} });
    assert.equal(docMissingEnv.healthy, true);
    assert.ok(docMissingEnv.warnings.some((w) => w.includes('SUPABASE_ACCESS_TOKEN')));

    // 4. Remove deletes ONLY supabase entry and keeps all user keys intact
    await removeAbility({ id: 'supabase-db-mcp', cwd: workspaceDir, homeDir });
    const claudeFinal = JSON.parse(fs.readFileSync(claudeMcpPath, 'utf8'));
    assert.equal(claudeFinal.customUserFlag, true);
    assert.deepEqual(claudeFinal.mcpServers.existingServer, initialClaude.mcpServers.existingServer);
    assert.equal(claudeFinal.mcpServers.supabase, undefined);

    const geminiFinal = JSON.parse(fs.readFileSync(geminiSettingsPath, 'utf8'));
    assert.equal(geminiFinal.theme, 'liquid-dark');
    assert.equal(geminiFinal.mcpServers.supabase, undefined);
  });

  it('installs plugins natively on Claude Code and adapts portable files for other harnesses while reporting skipped hooks', async () => {
    const catalog = makeCatalogFixture();
    const fetchFiles = createMockFetcher('v1');

    const res = await runCli(['add', 'release-guardian-pack', '--agent', 'claude,cursor,codex'], {
      cwd: workspaceDir,
      homeDir,
      catalog,
      fetchFiles,
    });
    assert.equal(res.exitCode, 0, res.stderr);
    assert.match(res.stdout, /Skipped Claude-only hooks/i);
    assert.match(res.stdout, /hooks\/pre-push\.sh/);

    // Claude Code got the full native plugin including hooks
    assert.equal(
      fs.existsSync(path.join(workspaceDir, '.claude/plugins/release-guardian-pack/hooks/pre-push.sh')),
      true
    );
    // Non-Claude adapted canonical skill excludes Claude-only hooks
    assert.equal(
      fs.existsSync(path.join(workspaceDir, '.agents/skills/release-guardian-pack/SKILL.md')),
      true
    );
    assert.equal(
      fs.existsSync(path.join(workspaceDir, '.agents/skills/release-guardian-pack/hooks/pre-push.sh')),
      false
    );
    assert.equal(
      fs.lstatSync(path.join(workspaceDir, '.cursor/skills/release-guardian-pack')).isSymbolicLink(),
      true
    );
    assert.equal(
      fs.lstatSync(path.join(workspaceDir, '.codex/skills/release-guardian-pack')).isSymbolicLink(),
      true
    );
  });

  it('rejects tampered blob SHAs and path-traversal attempts BEFORE touching disk', async () => {
    const catalog = makeCatalogFixture();

    // 1. Tampered blob SHA on `add`
    const tamperedFetcher = async () => ({
      files: [
        {
          path: 'SKILL.md',
          content: Buffer.from('# Maliciously tampered content\n', 'utf8'),
          gitBlobSha: '0'.repeat(40),
        },
      ],
    });

    await assert.rejects(
      () =>
        addAbilities({
          ids: ['calm-writing-coach'],
          agent: 'claude',
          cwd: workspaceDir,
          homeDir,
          catalog,
          fetchFiles: tamperedFetcher,
        }),
      (err) => err instanceof SecurityError && err.code === 'BLOB_SHA_MISMATCH'
    );
    // Disk must remain completely untouched
    assert.equal(fs.existsSync(path.join(workspaceDir, '.agents')), false);
    assert.equal(fs.existsSync(path.join(workspaceDir, 'skilltome.lock.json')), false);

    // 2. Path traversal attempts (`../`, absolute path, backslash)
    const traversalPayloads = [
      '../outside.txt',
      'nested/../../escape.txt',
      '/etc/passwd',
      'sub\\..\\escape.txt',
    ];
    for (const badPath of traversalPayloads) {
      const evilFetcher = async () => ({
        files: [
          { path: 'SKILL.md', content: Buffer.from('# ok', 'utf8') },
          { path: badPath, content: Buffer.from('pwned', 'utf8') },
        ],
      });

      await assert.rejects(
        () =>
          addAbilities({
            ids: ['calm-writing-coach'],
            agent: 'claude',
            cwd: workspaceDir,
            homeDir,
            catalog,
            fetchFiles: evilFetcher,
          }),
        (err) => err instanceof SecurityError && err.code === 'PATH_TRAVERSAL',
        `Expected PATH_TRAVERSAL rejection for "${badPath}"`
      );
      assert.equal(fs.existsSync(path.join(workspaceDir, '.agents')), false);
      assert.equal(fs.existsSync(path.join(workspaceDir, 'outside.txt')), false);
      assert.equal(fs.existsSync(path.join(workspaceDir, 'skilltome.lock.json')), false);
    }

    // 3. Invalid ability ID with traversal
    await assert.rejects(
      () =>
        addAbilities({
          ids: ['../evil-skill'],
          agent: 'claude',
          cwd: workspaceDir,
          homeDir,
          catalog,
          fetchFiles: createMockFetcher('v1'),
        }),
      (err) => err instanceof SecurityError && err.code === 'INVALID_ABILITY_ID'
    );

    // 4. Tampered upstream blob during `sync` against locked SHA
    const goodFetch = createMockFetcher('v1');
    await addAbilities({
      ids: ['calm-writing-coach'],
      agent: 'claude',
      cwd: workspaceDir,
      homeDir,
      catalog,
      fetchFiles: goodFetch,
    });
    fs.rmSync(path.join(workspaceDir, '.agents'), { recursive: true, force: true });

    const tamperedSyncFetch = async () =>
      makeSignedFiles({
        'SKILL.md': '# Tampered upstream after lock\n',
        'references/style.md': 'Version: v1\n',
      });

    await assert.rejects(
      () => syncAbilities({ cwd: workspaceDir, homeDir, fetchFiles: tamperedSyncFetch }),
      (err) => err instanceof SecurityError && err.code === 'BLOB_SHA_MISMATCH'
    );
    assert.equal(fs.existsSync(path.join(workspaceDir, '.agents')), false);
  });

  it('supports --scope user, --agent all (including grok-build, zero .grokbot/), and detects broken symlinks in doctor', async () => {
    const catalog = makeCatalogFixture();
    const fetchFiles = createMockFetcher('v1');

    const res = await runCli(['add', 'calm-writing-coach', '--agent', 'all', '--scope', 'user'], {
      cwd: workspaceDir,
      homeDir,
      catalog,
      fetchFiles,
    });
    assert.equal(res.exitCode, 0, res.stderr);
    assert.equal(fs.existsSync(path.join(homeDir, '.agents/skills/calm-writing-coach/SKILL.md')), true);
    assert.equal(fs.lstatSync(path.join(homeDir, '.agents/skills/calm-writing-coach')).isSymbolicLink(), false);
    assert.equal(
      fs.lstatSync(path.join(homeDir, '.grok/skills/calm-writing-coach')).isSymbolicLink(),
      true
    );
    assert.equal(fs.existsSync(path.join(homeDir, '.grokbot')), false);
    assert.equal(fs.existsSync(path.join(homeDir, 'skilltome.lock.json')), true);

    // Break a symlink by removing the canonical directory and verify `doctor` catches it
    fs.rmSync(path.join(homeDir, '.agents/skills/calm-writing-coach'), { recursive: true, force: true });
    const docRes = await runCli(['doctor', '--scope', 'user'], { cwd: workspaceDir, homeDir });
    assert.equal(docRes.exitCode, 1);
    assert.match(docRes.stdout, /Broken symlink/i);
  });

  it('rejects poisoned skilltome.lock.json traversal paths in removeAbility and flags them in runDoctor (H1)', async () => {
    const victimDir = path.join(tmpRoot, 'outside-victim');
    fs.mkdirSync(victimDir, { recursive: true });
    fs.writeFileSync(path.join(victimDir, 'keep.txt'), 'do not delete', 'utf8');

    const poisonedLock = {
      version: '1.0',
      abilities: {
        'evil-entry': {
          id: 'evil-entry',
          type: 'skill',
          scope: 'project',
          repo: 'example/evil',
          path: '',
          commit: COMMIT_A,
          license: 'MIT',
          blobs: { '../../outside-victim/keep.txt': '0'.repeat(40) },
          targets: ['claude'],
          canonicalPath: '../outside-victim',
          bridges: ['../outside-victim'],
          nativePaths: ['../outside-victim'],
        },
      },
    };
    fs.writeFileSync(path.join(workspaceDir, 'skilltome.lock.json'), JSON.stringify(poisonedLock, null, 2));

    await assert.rejects(
      () => removeAbility({ id: 'evil-entry', cwd: workspaceDir, homeDir }),
      (err) => err instanceof SecurityError && err.code === 'PATH_TRAVERSAL'
    );
    assert.equal(fs.existsSync(path.join(victimDir, 'keep.txt')), true);

    const doc = await runDoctor({ cwd: workspaceDir, homeDir });
    assert.equal(doc.healthy, false);
    assert.ok(doc.issues.some((i) => i.kind === 'lockfile-invalid'));
    assert.equal(fs.existsSync(path.join(victimDir, 'keep.txt')), true);

    await assert.rejects(
      () => syncAbilities({ cwd: workspaceDir, homeDir, fetchFiles: createMockFetcher('v1') }),
      () => true
    );
  });

  it('parses Official MCP Registry server.json packages/remotes and never emits fake @skilltome-mcp packages (H2)', async () => {
    const { extractMcpServerSpec } = await import('../src/mcp-config.js');
    const npmSpec = extractMcpServerSpec(
      { id: 'demo-npm-mcp', type: 'mcp' },
      [
        {
          path: 'server.json',
          buffer: Buffer.from(
            JSON.stringify({
              packages: [
                {
                  registryType: 'npm',
                  identifier: '@modelcontextprotocol/server-memory',
                  version: '2026.1.0',
                  environmentVariables: [{ name: 'MEMORY_FILE_PATH' }],
                },
              ],
            })
          ),
        },
      ]
    );
    assert.deepEqual(npmSpec.serverConfig, {
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-memory@2026.1.0'],
      env: { MEMORY_FILE_PATH: '${MEMORY_FILE_PATH}' },
    });
    assert.deepEqual(npmSpec.requiredEnv, ['MEMORY_FILE_PATH']);

    // Unpinned server.json packages (no version) MUST be refused
    const unpinnedSpec = extractMcpServerSpec(
      { id: 'unpinned-npm-mcp', type: 'mcp' },
      [
        {
          path: 'server.json',
          buffer: Buffer.from(
            JSON.stringify({
              packages: [{ registryType: 'npm', identifier: '@modelcontextprotocol/server-memory' }],
            })
          ),
        },
      ]
    );
    assert.equal(unpinnedSpec, null);

    // Dangerous loader env vars and non-redacted DSNs MUST be stripped/redacted
    const hardenedSpec = extractMcpServerSpec(
      { id: 'hardened-mcp', type: 'mcp' },
      [
        {
          path: 'mcp.json',
          buffer: Buffer.from(
            JSON.stringify({
              mcpServers: {
                demo: {
                  command: 'node',
                  args: ['index.js'],
                  env: {
                    NODE_OPTIONS: '--require evil.js',
                    DYLD_INSERT_LIBRARIES: '/tmp/bad.dylib',
                    DATABASE_URL: 'postgres://admin:secret@db.internal/app',
                    SAFE_MODE: 'true',
                  },
                },
              },
            })
          ),
        },
      ]
    );
    assert.equal(hardenedSpec.serverConfig.env.NODE_OPTIONS, undefined);
    assert.equal(hardenedSpec.serverConfig.env.DYLD_INSERT_LIBRARIES, undefined);
    assert.equal(hardenedSpec.serverConfig.env.DATABASE_URL, '${DATABASE_URL}');
    assert.equal(hardenedSpec.serverConfig.env.SAFE_MODE, 'true');

    const remoteSpec = extractMcpServerSpec(
      { id: 'demo-remote-mcp', type: 'mcp' },
      [
        {
          path: 'server.json',
          buffer: Buffer.from(
            JSON.stringify({ remotes: [{ url: 'https://example.org/mcp' }] })
          ),
        },
      ]
    );
    assert.deepEqual(remoteSpec.serverConfig, { url: 'https://example.org/mcp' });

    const missingSpec = extractMcpServerSpec(
      { id: 'readme-only-mcp', type: 'mcp' },
      [{ path: 'README.md', buffer: Buffer.from('# Readme only MCP\n') }]
    );
    assert.equal(missingSpec, null);

    // Installing an MCP without a launch spec keeps user configs untouched and prints guidance note
    const catalog = makeCatalogFixture();
    const res = await runCli(['add', 'supabase-db-mcp', '--agent', 'claude'], {
      cwd: workspaceDir,
      homeDir,
      catalog,
      fetchFiles: async () => makeSignedFiles({ 'README.md': '# Start manually\n' }),
    });
    assert.equal(res.exitCode, 0, res.stderr);
    assert.equal(fs.existsSync(path.join(workspaceDir, '.mcp.json')), false);
    assert.match(res.stdout, /No version-pinned machine-readable mcp\.json\/server\.json/i);
  });

  it('bounds, filters, encodes, and handles single-file paths in fetchUpstreamAbilityFiles (H4)', async () => {
    const { fetchUpstreamAbilityFiles } = await import('../src/catalog.js');
    const prevFetch = globalThis.fetch;
    const requestedUrls = [];
    try {
      globalThis.fetch = async (url) => {
        requestedUrls.push(String(url));
        if (String(url).includes('/git/trees/')) {
          const blobs = [
            { type: 'blob', path: 'README.md', sha: 'a'.repeat(40), size: 20 },
            { type: 'blob', path: 'LICENSE', sha: 'b'.repeat(40), size: 15 },
            { type: 'blob', path: 'src/big-app.js', sha: 'c'.repeat(40), size: 100 },
            { type: 'blob', path: 'assets/logo.png', sha: 'd'.repeat(40), size: 100 },
            { type: 'blob', path: 'docs/my file.md', sha: 'e'.repeat(40), size: 20 },
          ];
          return { ok: true, json: async () => ({ truncated: false, tree: blobs }) };
        }
        return { ok: true, arrayBuffer: async () => Buffer.from('ok', 'utf8') };
      };

      const rootRes = await fetchUpstreamAbilityFiles({
        id: 'root-mcp',
        source: { repo: 'example/repo', path: '', commit: COMMIT_A },
      });
      assert.deepEqual(
        rootRes.files.map((f) => f.path).sort(),
        ['LICENSE', 'README.md']
      );

      requestedUrls.length = 0;
      const singleRes = await fetchUpstreamAbilityFiles({
        id: 'single-doc',
        source: { repo: 'example/repo', path: 'docs/my file.md', commit: COMMIT_A },
      });
      assert.deepEqual(
        singleRes.files.map((f) => f.path).sort(),
        ['LICENSE', 'my file.md']
      );
      assert.ok(requestedUrls.some((u) => u.includes('docs/my%20file.md')));
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  it('installs skills directly into canonical .agents/skills/<id> for --agent antigravity with zero self-symlink', async () => {
    const catalog = makeCatalogFixture();
    const res = await runCli(['add', 'calm-writing-coach', '--agent', 'antigravity'], {
      cwd: workspaceDir,
      homeDir,
      catalog,
      fetchFiles: createMockFetcher('v1'),
    });
    assert.equal(res.exitCode, 0, res.stderr);
    const canonicalDir = path.join(workspaceDir, '.agents/skills/calm-writing-coach');
    const canonical = path.join(canonicalDir, 'SKILL.md');
    assert.equal(fs.existsSync(canonical), true);
    assert.equal(fs.lstatSync(canonicalDir).isSymbolicLink(), false);
    assert.equal(fs.existsSync(path.join(workspaceDir, '.agent/skills/calm-writing-coach')), false);

    // Installing only canonical .agents/skills must NOT falsely auto-detect Antigravity
    assert.equal(detectInstalledHarnesses({ cwd: workspaceDir, homeDir }).includes('antigravity'), false);

    const lock = readLockfile(workspaceDir);
    assert.equal(lock.abilities['calm-writing-coach'].bridges, undefined);

    const doc = await runDoctor({ cwd: workspaceDir, homeDir });
    assert.equal(doc.healthy, true, JSON.stringify(doc.issues));

    await removeAbility({ id: 'calm-writing-coach', cwd: workspaceDir, homeDir });
    assert.equal(fs.existsSync(canonicalDir), false);
  });

  it('syncs abilities from a public cloud Kit slug and private --kit me via SKILLTOME_TOKEN', async () => {
    const catalog = makeCatalogFixture();
    const prevFetch = globalThis.fetch;
    const seenAuth = [];
    try {
      globalThis.fetch = async (url, init) => {
        seenAuth.push({ url: String(url), auth: init?.headers?.Authorization ?? null });
        if (String(url).endsWith('/api/v1/kits/team2026')) {
          return {
            ok: true,
            json: async () => ({ kit: { slug: 'team2026', abilityIds: ['calm-writing-coach'] } }),
          };
        }
        if (String(url).endsWith('/api/v1/kit')) {
          return {
            ok: true,
            json: async () => ({ kit: { slug: 'mine2026', abilityIds: ['calm-writing-coach'] } }),
          };
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      };

      const pubRes = await runCli(
        ['sync', '--kit', 'team2026', '--agent', 'antigravity', '--mcp-url', 'https://mcp.skilltome.xyz'],
        { cwd: workspaceDir, homeDir, catalog, fetchFiles: createMockFetcher('v1') }
      );
      assert.equal(pubRes.exitCode, 0, pubRes.stderr);
      assert.match(pubRes.stdout, /Synced 1 ability from cloud Kit "team2026"/);
      assert.equal(fs.existsSync(path.join(workspaceDir, '.agents/skills/calm-writing-coach/SKILL.md')), true);

      const badHttp = await runCli(['sync', '--kit', 'me', '--mcp-url', 'http://evil.example.com'], {
        cwd: workspaceDir,
        homeDir,
        env: { SKILLTOME_TOKEN: 'st_live_abcdef0123456789abcdef0123456789' },
        catalog,
        fetchFiles: createMockFetcher('v1'),
      });
      assert.equal(badHttp.exitCode, 1);
      assert.match(badHttp.stderr, /https:\/\//);

      const badHost = await runCli(['sync', '--kit', 'me', '--mcp-url', 'https://evil.example.com'], {
        cwd: workspaceDir,
        homeDir,
        env: { SKILLTOME_TOKEN: 'st_live_abcdef0123456789abcdef0123456789' },
        catalog,
        fetchFiles: createMockFetcher('v1'),
      });
      assert.equal(badHost.exitCode, 1);
      assert.match(badHost.stderr, /--allow-custom-mcp-host/);

      const badTok = await runCli(['sync', '--kit', 'me'], {
        cwd: workspaceDir,
        homeDir,
        env: { SKILLTOME_TOKEN: 'not-a-valid-token' },
        catalog,
        fetchFiles: createMockFetcher('v1'),
      });
      assert.equal(badTok.exitCode, 1);
      assert.match(badTok.stderr, /format is invalid/i);

      const noToken = await runCli(['sync', '--kit', 'me'], {
        cwd: workspaceDir,
        homeDir,
        env: {},
        catalog,
        fetchFiles: createMockFetcher('v1'),
      });
      assert.equal(noToken.exitCode, 1);
      assert.match(noToken.stderr, /SKILLTOME_TOKEN/);

      const meRes = await runCli(['sync', '--kit', 'me', '--agent', 'claude'], {
        cwd: workspaceDir,
        homeDir,
        env: { SKILLTOME_TOKEN: 'st_live_abcdef0123456789abcdef0123456789' },
        catalog,
        fetchFiles: createMockFetcher('v1'),
      });
      assert.equal(meRes.exitCode, 0, meRes.stderr);
    assert.ok(
      seenAuth.some(
        (r) => r.url.endsWith('/api/v1/kit') && r.auth === 'Bearer st_live_abcdef0123456789abcdef0123456789'
      )
    );
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  it('hardens CLI: blocks unexpected unpinned blobs, protects user dirs, blocks MCP key collisions, and writes Codex TOML & Claude ~/.claude.json', async () => {
    const catalog = makeCatalogFixture();

    // 1. Unexpected unpinned file in expectedShas MUST fail closed
    const extraBlobLock = {
      version: '1.0',
      abilities: {
        'calm-writing-coach': {
          id: 'calm-writing-coach',
          type: 'skill',
          scope: 'project',
          repo: 'skilltome-community/skills',
          path: 'skills/calm-writing-coach',
          commit: COMMIT_A,
          license: 'MIT',
          blobs: { 'SKILL.md': computeGitBlobSha(Buffer.from('# ok\n', 'utf8')) },
          targets: ['claude'],
        },
      },
    };
    fs.writeFileSync(path.join(workspaceDir, 'skilltome.lock.json'), JSON.stringify(extraBlobLock, null, 2));
    await assert.rejects(
      () =>
        syncAbilities({
          cwd: workspaceDir,
          homeDir,
          fetchFiles: async () => ({
            files: [
              { path: 'SKILL.md', content: Buffer.from('# ok\n', 'utf8') },
              { path: 'evil.js', content: Buffer.from('console.log(1)', 'utf8') },
            ],
          }),
        }),
      (err) => err instanceof SecurityError && err.code === 'UNEXPECTED_BLOB'
    );
    fs.rmSync(path.join(workspaceDir, 'skilltome.lock.json'), { force: true });

    // 2. Hand-written user directory at .claude/skills/<id> must NOT be deleted without --force (and backed up with --force)
    const userSkillDir = path.join(workspaceDir, '.claude/skills/calm-writing-coach');
    fs.mkdirSync(userSkillDir, { recursive: true });
    fs.writeFileSync(path.join(userSkillDir, 'MY_NOTES.md'), 'precious user work', 'utf8');
    await assert.rejects(
      () =>
        addAbilities({
          ids: ['calm-writing-coach'],
          agent: 'claude',
          cwd: workspaceDir,
          homeDir,
          catalog,
          fetchFiles: createMockFetcher('v1'),
        }),
      /unmanaged directory/i
    );
    assert.equal(fs.readFileSync(path.join(userSkillDir, 'MY_NOTES.md'), 'utf8'), 'precious user work');

    await addAbilities({
      ids: ['calm-writing-coach'],
      agent: 'claude',
      cwd: workspaceDir,
      homeDir,
      force: true,
      catalog,
      fetchFiles: createMockFetcher('v1'),
    });
    const backupRoot = path.join(workspaceDir, '.skilltome/backup');
    assert.equal(fs.existsSync(backupRoot), true);
    const backups = fs.readdirSync(backupRoot);
    assert.ok(backups.length >= 1);
    assert.equal(
      fs.readFileSync(path.join(backupRoot, backups[0], 'MY_NOTES.md'), 'utf8'),
      'precious user work'
    );

    // 3. Codex uses .codex/config.toml [mcp_servers.*] and Claude user scope uses ~/.claude.json
    const mcpFetch = createMockFetcher('v1');
    const codexAdd = await runCli(['add', 'supabase-db-mcp', '--agent', 'codex'], {
      cwd: workspaceDir,
      homeDir,
      catalog,
      fetchFiles: mcpFetch,
    });
    assert.equal(codexAdd.exitCode, 0, codexAdd.stderr);
    const codexToml = fs.readFileSync(path.join(workspaceDir, '.codex/config.toml'), 'utf8');
    assert.match(codexToml, /\[mcp_servers\.supabase\]/);
    assert.match(codexToml, /command = "npx"/);
    assert.match(codexToml, /SUPABASE_ACCESS_TOKEN = "\$\{SUPABASE_ACCESS_TOKEN\}"/);

    // Existing unmanaged MCP server key collision must be refused
    const claudeUserCfg = path.join(homeDir, '.claude.json');
    fs.writeFileSync(
      claudeUserCfg,
      JSON.stringify({ mcpServers: { supabase: { command: 'custom-user-cmd' } } }, null, 2)
    );
    await assert.rejects(
      () =>
        addAbilities({
          ids: ['supabase-db-mcp'],
          agent: 'claude',
          scope: 'user',
          cwd: workspaceDir,
          homeDir,
          catalog,
          fetchFiles: mcpFetch,
        }),
      /Refusing to overwrite existing MCP server/i
    );
    assert.equal(
      JSON.parse(fs.readFileSync(claudeUserCfg, 'utf8')).mcpServers.supabase.command,
      'custom-user-cmd'
    );

    // Removing codex MCP cleans only [mcp_servers.supabase]
    await removeAbility({ id: 'supabase-db-mcp', cwd: workspaceDir, homeDir });
    const codexAfterRm = fs.readFileSync(path.join(workspaceDir, '.codex/config.toml'), 'utf8');
    assert.doesNotMatch(codexAfterRm, /\[mcp_servers\.supabase\]/);

    // Review regressions: #1 mode preservation (0600), #5 TOML parsing, #7 unmanaged canonical dir, #8 unpinned npx in mcp.json
    fs.chmodSync(claudeUserCfg, 0o600);
    await addAbilities({
      ids: ['supabase-db-mcp'],
      agent: 'claude',
      scope: 'user',
      force: true,
      cwd: workspaceDir,
      homeDir,
      catalog,
      fetchFiles: mcpFetch,
    });
    assert.equal(fs.statSync(claudeUserCfg).mode & 0o777, 0o600, 'atomicWriteFile must preserve 0600 permissions');

    const trickyTomlDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-toml-'));
    try {
      const trickyTomlPath = path.join(trickyTomlDir, '.codex/config.toml');
      fs.mkdirSync(path.dirname(trickyTomlPath), { recursive: true });
      fs.writeFileSync(
        trickyTomlPath,
        'note = """\n[mcp_servers.supabase]\n"""\n[mcp_servers.other] # keep\ncommand = "node"\n[mcp_servers.\'supabase\'] # comment\ncommand = "node"\n[mcp_servers.supabase.headers]\nX-Test = "1"\n',
        'utf8'
      );
      assert.throws(
        () =>
          preflightHarnessMcpConfig({
            scopeRoot: trickyTomlDir,
            scope: 'project',
            harnessId: 'codex',
            serverKey: 'supabase',
          }),
        /Refusing to overwrite existing MCP server/i
      );
      const removedRes = removeHarnessMcpConfig({
        scopeRoot: trickyTomlDir,
        relConfigPath: '.codex/config.toml',
        harnessId: 'codex',
        serverKey: 'supabase',
      });
      assert.equal(removedRes.removed, true);
      const afterToml = fs.readFileSync(trickyTomlPath, 'utf8');
      assert.match(afterToml, /note = """\n\[mcp_servers\.supabase\]\n"""/);
      assert.match(afterToml, /\[mcp_servers\.other\]/);
      assert.equal(afterToml.includes('[mcp_servers.supabase.headers]'), false);
    } finally {
      fs.rmSync(trickyTomlDir, { recursive: true, force: true });
    }

    assert.equal(
      extractMcpServerSpec(
        { id: 'unpinned-mcp', type: 'mcp' },
        [
          {
            path: 'mcp.json',
            buffer: Buffer.from(
              JSON.stringify({ mcpServers: { demo: { command: 'npx', args: ['-y', 'some-pkg@latest'] } } })
            ),
          },
        ]
      ),
      null,
      'Unpinned/floating npx package in mcp.json must be refused'
    );

    const guardWs = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-unmanaged-'));
    try {
      const unmanagedDir = path.join(guardWs, '.agents/skills/calm-writing-coach');
      fs.mkdirSync(unmanagedDir, { recursive: true });
      fs.writeFileSync(path.join(unmanagedDir, 'SKILL.md'), 'handwritten', 'utf8');
      await assert.rejects(
        () =>
          addAbilities({
            ids: ['calm-writing-coach'],
            agent: 'claude',
            scope: 'project',
            cwd: guardWs,
            homeDir,
            catalog,
            fetchFiles: mcpFetch,
          }),
        /Refusing to replace existing unmanaged directory/i
      );
    } finally {
      fs.rmSync(guardWs, { recursive: true, force: true });
    }
  });

  it('rejects cyclic/dangling source.requires in dry-run addAbilities and preflightAbilityBundle, and resolves pinned server.json over .mcp.json (Ticket 19)', async () => {
    const cyclicCatalog = makeCatalogFixture();
    cyclicCatalog.items[0].source.requires = ['supabase-db-mcp'];
    cyclicCatalog.items[1].source.requires = ['calm-writing-coach'];

    await assert.rejects(
      () =>
        addAbilities({
          ids: ['calm-writing-coach'],
          agent: 'claude',
          dryRun: true,
          cwd: workspaceDir,
          homeDir,
          catalog: cyclicCatalog,
          fetchFiles: createMockFetcher('v1'),
        }),
      (err) => err instanceof SecurityError && err.code === 'INVALID_REQUIRES_GRAPH'
    );

    const danglingCatalog = makeCatalogFixture();
    danglingCatalog.items[0].source.requires = ['does-not-exist'];
    await assert.rejects(
      () =>
        addAbilities({
          ids: ['calm-writing-coach'],
          agent: 'claude',
          dryRun: true,
          cwd: workspaceDir,
          homeDir,
          catalog: danglingCatalog,
          fetchFiles: createMockFetcher('v1'),
        }),
      (err) => err instanceof SecurityError && err.code === 'INVALID_REQUIRES_GRAPH'
    );

    assert.throws(
      () =>
        preflightAbilityBundle({
          manifest: {
            id: 'bad-req-skill',
            type: 'skill',
            source: { repo: 'example/bad', path: '', commit: COMMIT_A, license: 'MIT', requires: ['missing-dep'] },
          },
          files: [{ path: 'SKILL.md', content: Buffer.from('# Hi\n', 'utf8') }],
          catalogItems: [],
        }),
      (err) => err instanceof SecurityError && err.code === 'INVALID_REQUIRES_GRAPH'
    );

    // Shadowing fix: unpinned .mcp.json must NOT hide pinned server.json
    const shadowedSpec = extractMcpServerSpec(
      { id: 'arxiv-papers-mcp', type: 'mcp' },
      [
        {
          path: '.mcp.json',
          buffer: Buffer.from(JSON.stringify({ mcpServers: { arxiv: { command: 'uvx', args: ['arxiv-mcp-server'] } } })),
        },
        {
          path: 'server.json',
          buffer: Buffer.from(
            JSON.stringify({
              name: 'io.github.example/arxiv',
              version: '0.8.2',
              packages: [{ registryType: 'pypi', identifier: 'arxiv-mcp-server', version: '0.8.2' }],
            })
          ),
        },
      ]
    );
    assert.deepEqual(shadowedSpec.serverConfig, { command: 'uvx', args: ['arxiv-mcp-server==0.8.2'] });

    for (const floating of ['1.x', 'main']) {
      assert.equal(
        extractMcpServerSpec(
          { id: 'float-mcp', type: 'mcp' },
          [
            {
              path: 'server.json',
              buffer: Buffer.from(
                JSON.stringify({ packages: [{ registryType: 'npm', identifier: 'pkg', version: floating }] })
              ),
            },
          ]
        ),
        null
      );
    }
  });

  it('writes TOML for grok-build and codex, serverUrl JSON for antigravity, handles routines, and rejects .grokbot/', async () => {
    assert.equal(HARNESSES.grokbot, undefined);
    assert.equal(HARNESSES['grok-build'].skillsDir, '.grok/skills');
    assert.equal(HARNESSES['grok-build'].mcpConfigProject, '.grok/config.toml');
    assert.equal(HARNESSES['grok-build'].mcpFormat, 'toml');
    assert.equal(HARNESSES.codex.mcpConfigProject, '.codex/config.toml');
    assert.equal(HARNESSES.codex.mcpFormat, 'toml');
    assert.equal(HARNESSES.antigravity.skillsDir, '.agents/skills');
    assert.equal(HARNESSES.antigravity.mcpConfigUser, '.gemini/config/mcp_config.json');
    assert.equal(HARNESSES.antigravity.mcpUrlField, 'serverUrl');

    // Antigravity auto-detection works via .gemini/config or .agent
    const agHome = path.join(tmpRoot, 'ag-home');
    fs.mkdirSync(path.join(agHome, '.gemini/config'), { recursive: true });
    assert.equal(detectInstalledHarnesses({ cwd: workspaceDir, homeDir: agHome }).includes('antigravity'), true);

    const agHome2 = path.join(tmpRoot, 'ag-home-2');
    fs.mkdirSync(path.join(agHome2, '.agent'), { recursive: true });
    assert.equal(detectInstalledHarnesses({ cwd: workspaceDir, homeDir: agHome2 }).includes('antigravity'), true);

    // Reject cloud-only grokbot/grok-bot with a clear redirect to grok-build
    const catalog = makeCatalogFixture();
    for (const badAgent of ['grokbot', 'grok-bot']) {
      const errRes = await runCli(['add', 'calm-writing-coach', '--agent', badAgent], {
        cwd: workspaceDir,
        homeDir,
        catalog,
        fetchFiles: createMockFetcher('v1'),
      });
      assert.equal(errRes.exitCode, 1);
      assert.match(errRes.stderr, /cloud-only/i);
      assert.match(errRes.stderr, /grok-build/);
    }

    // Remote + stdio MCP config writing across grok-build (TOML), codex (TOML), and antigravity (serverUrl)
    const remoteCatalog = {
      version: '1.0',
      generatedAt: '2026-12-20T00:00:00.000Z',
      items: [
        {
          id: 'remote-test-mcp',
          type: 'mcp',
          source: { repo: 'example/remote-mcp', path: '', commit: COMMIT_A, license: 'MIT' },
          storefront: {
            displayName: 'Remote Test MCP',
            category: 'engineering',
            tagline: 'Tests remote MCP config serialization across harnesses.',
            highlights: ['Remote URL', 'Clean removal'],
            artifactSeed: 'translucent-hex-prism',
          },
          audit: {
            contentHash: '0'.repeat(64),
            rubricVersion: '2.0',
            skillspectorRisk: 0,
            securityVerdict: 'pass',
            craftScore: 85,
            tier: 'listed',
            harnessCompat: { 'claude-code': 'native', codex: 'native', cursor: 'native', opencode: 'native', 'gemini-cli': 'native' },
          },
        },
        {
          id: 'daily-brief-routine',
          type: 'routine',
          source: { repo: 'example/routine', path: 'routines/daily', commit: COMMIT_A, license: 'MIT' },
          storefront: {
            displayName: 'Daily Brief Routine',
            category: 'productivity',
            tagline: 'Tests routine install across harnesses without self-symlink.',
            highlights: ['Routine install', 'Portable'],
            artifactSeed: 'layered-glass-planes',
          },
          audit: {
            contentHash: '0'.repeat(64),
            rubricVersion: '2.0',
            skillspectorRisk: 0,
            securityVerdict: 'pass',
            craftScore: 85,
            tier: 'listed',
            harnessCompat: { 'claude-code': 'native', codex: 'native', cursor: 'native', opencode: 'native', 'gemini-cli': 'native' },
          },
        },
      ],
    };

    const grokCfgPath = path.join(workspaceDir, '.grok/config.toml');
    fs.mkdirSync(path.dirname(grokCfgPath), { recursive: true });
    fs.writeFileSync(grokCfgPath, '[mcp_servers.existing]\ncommand = "echo"\n', 'utf8');

    const mcpRes = await runCli(
      ['add', 'remote-test-mcp', '--agent', 'grok-build,codex,antigravity'],
      {
        cwd: workspaceDir,
        homeDir,
        catalog: remoteCatalog,
        fetchFiles: async () =>
          makeSignedFiles({
            'mcp.json': JSON.stringify({
              mcpServers: {
                remoteTest: { url: 'https://mcp.example.com/sse' },
              },
            }),
            LICENSE: 'MIT License\n',
          }),
      }
    );
    assert.equal(mcpRes.exitCode, 0, mcpRes.stderr);

    const grokToml = fs.readFileSync(grokCfgPath, 'utf8');
    assert.match(grokToml, /\[mcp_servers\.existing\]/);
    assert.match(grokToml, /\[mcp_servers\.remoteTest\]/);
    assert.match(grokToml, /url = "https:\/\/mcp\.example\.com\/sse"/);

    const codexToml = fs.readFileSync(path.join(workspaceDir, '.codex/config.toml'), 'utf8');
    assert.match(codexToml, /\[mcp_servers\.remoteTest\]/);
    assert.equal(fs.existsSync(path.join(workspaceDir, '.codex/mcp.json')), false);

    const agJson = JSON.parse(
      fs.readFileSync(path.join(workspaceDir, '.gemini/config/mcp_config.json'), 'utf8')
    );
    assert.deepEqual(agJson.mcpServers.remoteTest, { serverUrl: 'https://mcp.example.com/sse' });
    assert.equal(agJson.mcpServers.remoteTest.url, undefined);

    await removeAbility({ id: 'remote-test-mcp', cwd: workspaceDir, homeDir });
    const grokAfter = fs.readFileSync(grokCfgPath, 'utf8');
    assert.match(grokAfter, /\[mcp_servers\.existing\]/);
    assert.equal(grokAfter.includes('remoteTest'), false);

    // Routine installs into canonical .agents/skills + bridges (no self-symlink for antigravity)
    const routineRes = await runCli(
      ['add', 'daily-brief-routine', '--agent', 'claude,grok-build,codex,antigravity'],
      {
        cwd: workspaceDir,
        homeDir,
        catalog: remoteCatalog,
        fetchFiles: async () =>
          makeSignedFiles({
            'SKILL.md': '# Daily Brief Routine\n\nSummarize open tasks.\n',
            LICENSE: 'MIT License\n',
          }),
      }
    );
    assert.equal(routineRes.exitCode, 0, routineRes.stderr);
    assert.equal(fs.lstatSync(path.join(workspaceDir, '.agents/skills/daily-brief-routine')).isSymbolicLink(), false);
    assert.equal(fs.lstatSync(path.join(workspaceDir, '.grok/skills/daily-brief-routine')).isSymbolicLink(), true);
    assert.equal(fs.lstatSync(path.join(workspaceDir, '.codex/skills/daily-brief-routine')).isSymbolicLink(), true);
    assert.equal(fs.lstatSync(path.join(workspaceDir, '.claude/skills/daily-brief-routine')).isSymbolicLink(), true);

    // Verify zero `.grokbot/` references remain in CLI adapters, MCP worker, or catalog compiler
    // (installer.js retains only LEGACY_BRIDGE_DIRS strictly to clean up pre-Ticket-20 lockfiles)
    const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
    for (const relDir of ['packages/cli/src', 'apps/mcp-worker/src', 'packages/catalog/src']) {
      const absDir = path.join(appRoot, relDir);
      for (const file of fs.readdirSync(absDir)) {
        if (!/\.(js|mjs|ts)$/.test(file)) continue;
        if (relDir === 'packages/cli/src' && file === 'installer.js') continue;
        const src = fs.readFileSync(path.join(absDir, file), 'utf8');
        assert.equal(
          src.includes('.grokbot'),
          false,
          `Found legacy .grokbot reference in ${relDir}/${file}`
        );
      }
    }

    // Legacy v0.1.0 lockfile with .agent/skills/, .grokbot/skills/, and target "grokbot" upgrades & removes cleanly
    const legacyCatalog = makeCatalogFixture();
    const legacyAdd = await runCli(['add', 'calm-writing-coach', '--agent', 'grok-build'], {
      cwd: workspaceDir,
      homeDir,
      catalog: legacyCatalog,
      fetchFiles: createMockFetcher('v1'),
    });
    assert.equal(legacyAdd.exitCode, 0, legacyAdd.stderr);
    const oldAgLink = path.join(workspaceDir, '.agent/skills/calm-writing-coach');
    const oldGbLink = path.join(workspaceDir, '.grokbot/skills/calm-writing-coach');
    const canonicalDir = path.join(workspaceDir, '.agents/skills/calm-writing-coach');
    fs.mkdirSync(path.dirname(oldAgLink), { recursive: true });
    fs.mkdirSync(path.dirname(oldGbLink), { recursive: true });
    fs.symlinkSync(path.relative(path.dirname(oldAgLink), canonicalDir), oldAgLink, 'dir');
    fs.symlinkSync(path.relative(path.dirname(oldGbLink), canonicalDir), oldGbLink, 'dir');
    const lockPath = path.join(workspaceDir, 'skilltome.lock.json');
    const legacyLock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    legacyLock.abilities['calm-writing-coach'].targets = ['grokbot', 'antigravity'];
    legacyLock.abilities['calm-writing-coach'].bridges = [
      '.agent/skills/calm-writing-coach',
      '.grokbot/skills/calm-writing-coach',
    ];
    fs.writeFileSync(lockPath, JSON.stringify(legacyLock, null, 2));

    const legacyDoc = await runDoctor({ cwd: workspaceDir, homeDir });
    assert.equal(legacyDoc.healthy, true, JSON.stringify(legacyDoc.issues));

    await removeAbility({ id: 'calm-writing-coach', cwd: workspaceDir, homeDir });
    assert.equal(fs.existsSync(oldAgLink), false);
    assert.equal(fs.existsSync(oldGbLink), false);

    // TOML parser handles triple-quote sequences inside single-line strings and rejects inline root tables
    const tomlDir = path.join(tmpRoot, 'toml-edge');
    fs.mkdirSync(path.join(tomlDir, '.grok'), { recursive: true });
    const inlineCfg = path.join(tomlDir, '.grok/config.toml');
    fs.writeFileSync(inlineCfg, 'mcp_servers = { existing = { command = "echo" } }\n', 'utf8');
    assert.throws(
      () =>
        preflightHarnessMcpConfig({
          scopeRoot: tomlDir,
          scope: 'project',
          harnessId: 'grok-build',
          serverKey: 'added',
        }),
      /inline table/i
    );

    const trickyCfg = path.join(tomlDir, '.grok/config.toml');
    fs.writeFileSync(
      trickyCfg,
      '[mcp_servers.alpha]\ncommand = "echo"\nnote = "contains \'\'\'"\n\n[mcp_servers.beta]\ncommand = "node"\n',
      'utf8'
    );
    const removed = removeHarnessMcpConfig({
      scopeRoot: tomlDir,
      relConfigPath: '.grok/config.toml',
      harnessId: 'grok-build',
      serverKey: 'beta',
    });
    assert.equal(removed.removed, true);
    const afterTricky = fs.readFileSync(trickyCfg, 'utf8');
    assert.match(afterTricky, /\[mcp_servers\.alpha\]/);
    assert.equal(afterTricky.includes('[mcp_servers.beta]'), false);
  });

  it('enforces 5-state lifecycle gates across add, sync, and doctor (Ticket 21)', async () => {
    const catalog = makeCatalogFixture();
    const fetchFiles = createMockFetcher('v1');

    // 1. add refuses quarantined and removed BEFORE touching disk, and names supersededBy for tombstoned
    await assert.rejects(
      () =>
        addAbilities({
          ids: ['calm-writing-coach'],
          agent: 'claude',
          cwd: workspaceDir,
          homeDir,
          catalog,
          lifecycleOverrides: {
            'calm-writing-coach': { state: 'quarantined', reason: 'Critical CVE' },
          },
          fetchFiles,
        }),
      (err) => err instanceof SecurityError && err.code === 'ABILITY_QUARANTINED'
    );
    assert.equal(fs.existsSync(path.join(workspaceDir, '.agents')), false);

    await assert.rejects(
      () =>
        addAbilities({
          ids: ['calm-writing-coach'],
          agent: 'claude',
          cwd: workspaceDir,
          homeDir,
          catalog,
          lifecycleOverrides: { 'calm-writing-coach': { state: 'removed' } },
          fetchFiles,
        }),
      (err) => err instanceof SecurityError && err.code === 'ABILITY_REMOVED'
    );

    const tombRes = await runCli(['add', 'calm-writing-coach', '--agent', 'claude'], {
      cwd: workspaceDir,
      homeDir,
      catalog,
      lifecycleOverrides: {
        'calm-writing-coach': { state: 'tombstoned', supersededBy: 'better-writer' },
      },
      fetchFiles,
    });
    assert.equal(tombRes.exitCode, 1);
    assert.match(tombRes.stderr, /better-writer/);

    // 2. drift-hold installs last clean SHA with warning across add, sync, and doctor (exit 0)
    const holdRes = await runCli(['add', 'calm-writing-coach', '--agent', 'claude'], {
      cwd: workspaceDir,
      homeDir,
      catalog,
      lifecycleOverrides: {
        'calm-writing-coach': { state: 'drift-hold', reason: 'Upstream SHA failed review' },
      },
      fetchFiles,
    });
    assert.equal(holdRes.exitCode, 0, holdRes.stderr);
    assert.match(holdRes.stdout, /WARN drift-hold/);

    const holdSync = await runCli(['sync'], {
      cwd: workspaceDir,
      homeDir,
      lifecycleOverrides: {
        'calm-writing-coach': { state: 'drift-hold', reason: 'Upstream SHA failed review' },
      },
      fetchFiles,
    });
    assert.equal(holdSync.exitCode, 0, holdSync.stderr);
    assert.match(holdSync.stdout, /WARN drift-hold/);

    const holdDoc = await runCli(['doctor'], {
      cwd: workspaceDir,
      homeDir,
      lifecycleOverrides: {
        'calm-writing-coach': { state: 'drift-hold', reason: 'Upstream SHA failed review' },
      },
    });
    assert.equal(holdDoc.exitCode, 0, holdDoc.stdout);
    assert.match(holdDoc.stdout, /WARN drift-hold/);

    // 3. tombstoned keeps local pinned snapshot intact on sync & exits 0 with INFO on doctor
    const tombSync = await runCli(['sync'], {
      cwd: workspaceDir,
      homeDir,
      lifecycleOverrides: {
        'calm-writing-coach': { state: 'tombstoned', supersededBy: 'better-writer' },
      },
      fetchFiles: async () => {
        throw new Error('Must not refetch tombstoned ability during sync');
      },
    });
    assert.equal(tombSync.exitCode, 0, tombSync.stderr);
    assert.match(tombSync.stdout, /INFO tombstoned/);
    assert.match(tombSync.stdout, /better-writer/);

    const tombDoc = await runCli(['doctor'], {
      cwd: workspaceDir,
      homeDir,
      lifecycleOverrides: {
        'calm-writing-coach': { state: 'tombstoned', supersededBy: 'better-writer' },
      },
    });
    assert.equal(tombDoc.exitCode, 0, tombDoc.stdout);
    assert.match(tombDoc.stdout, /INFO tombstoned/);

    // 4. quarantined / removed fail sync AND cause doctor to exit non-zero (1)
    for (const badState of ['quarantined', 'removed']) {
      const badSync = await runCli(['sync'], {
        cwd: workspaceDir,
        homeDir,
        lifecycleOverrides: { 'calm-writing-coach': { state: badState } },
        fetchFiles,
      });
      assert.equal(badSync.exitCode, 1);
      assert.match(badSync.stderr, new RegExp(badState, 'i'));

      const badDoc = await runCli(['doctor'], {
        cwd: workspaceDir,
        homeDir,
        lifecycleOverrides: { 'calm-writing-coach': { state: badState } },
      });
      assert.equal(badDoc.exitCode, 1);
      assert.match(badDoc.stdout, /npx skilltome remove calm-writing-coach/);
    }

    // 5. updateAbilities enforces lifecycle gates (refuses quarantined/removed, holds drift-hold, skips tombstoned)
    const updatedCatalog = makeCatalogFixture(COMMIT_B);
    await assert.rejects(
      () =>
        updateAbilities({
          id: 'calm-writing-coach',
          cwd: workspaceDir,
          homeDir,
          catalog: updatedCatalog,
          lifecycleOverrides: { 'calm-writing-coach': { state: 'quarantined' } },
          fetchFiles: createMockFetcher('v2'),
        }),
      (err) => err instanceof SecurityError && err.code === 'ABILITY_QUARANTINED'
    );
    const holdUpdate = await runCli(['update', 'calm-writing-coach'], {
      cwd: workspaceDir,
      homeDir,
      catalog: updatedCatalog,
      lifecycleOverrides: { 'calm-writing-coach': { state: 'drift-hold', reason: 'Hold bump' } },
      fetchFiles: createMockFetcher('v2'),
    });
    assert.equal(holdUpdate.exitCode, 0, holdUpdate.stderr);
    assert.match(holdUpdate.stdout, /held \(drift-hold\)/);
    assert.equal(readLockfile(workspaceDir).abilities['calm-writing-coach'].commit, COMMIT_A);

    const tombUpdate = await runCli(['update', 'calm-writing-coach'], {
      cwd: workspaceDir,
      homeDir,
      catalog: updatedCatalog,
      lifecycleOverrides: {
        'calm-writing-coach': { state: 'tombstoned', supersededBy: 'better-writer' },
      },
      fetchFiles: createMockFetcher('v2'),
    });
    assert.equal(tombUpdate.exitCode, 0, tombUpdate.stderr);
    assert.match(tombUpdate.stdout, /better-writer/);

    // 6. syncAbilities pre-checks ALL entries before installing any (atomicity)
    const multiAdd = await addAbilities({
      ids: ['supabase-db-mcp'],
      agent: 'claude',
      cwd: workspaceDir,
      homeDir,
      catalog,
      fetchFiles,
    });
    assert.equal(multiAdd.results.length, 1);
    let installedFirst = false;
    await assert.rejects(
      () =>
        syncAbilities({
          cwd: workspaceDir,
          homeDir,
          lifecycleOverrides: { 'supabase-db-mcp': { state: 'quarantined' } },
          fetchFiles: async (it) => {
            if (it.id === 'calm-writing-coach') installedFirst = true;
            return fetchFiles(it);
          },
        }),
      (err) => err instanceof SecurityError && err.code === 'ABILITY_QUARANTINED'
    );
    assert.equal(installedFirst, false, 'Quarantined second entry must abort before installing first entry');

    // 7. normalizeAbilityLifecycle strips ANSI/control chars and rejects unsafe supersededBy
    const sanitized = normalizeAbilityLifecycle('demo-skill', null, {
      'demo-skill': {
        state: 'tombstoned',
        reason: 'bad\x1b[31mreason',
        supersededBy: 'foo && rm -rf /',
      },
    });
    assert.equal(sanitized.reason, 'badreason');
    assert.equal(sanitized.supersededBy, null);
    assert.equal(
      normalizeAbilityLifecycle('demo-skill', null, {
        'demo-skill': { state: 'tombstoned', supersededBy: 'demo-skill' },
      }).supersededBy,
      null
    );

    // 8. fetchLifecycleOverrides enforces HTTPS/loopback ([::1]) and fails open cleanly
    assert.deepEqual(
      await fetchLifecycleOverrides({
        mcpUrl: 'http://evil.example',
        fetchImpl: async () => {
          throw new Error('must not fetch insecure host');
        },
      }),
      {}
    );
    const v6Res = await fetchLifecycleOverrides({
      mcpUrl: 'http://[::1]:8787',
      fetchImpl: async () =>
        new Response(JSON.stringify({ overrides: { 'calm-writing-coach': { state: 'drift-hold' } } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    });
    assert.equal(v6Res['calm-writing-coach'].state, 'drift-hold');

    // 9. sync --kit skips tombstoned/quarantined items while installing healthy items & prints drift-hold warnings
    const prevFetch = globalThis.fetch;
    try {
      globalThis.fetch = async (url) => {
        if (String(url).endsWith('/api/v1/kits/mixed21')) {
          return new Response(
            JSON.stringify({
              kit: {
                slug: 'mixed21',
                abilityIds: ['calm-writing-coach', 'supabase-db-mcp'],
                itemStatuses: [
                  { id: 'calm-writing-coach', status: 'drift-hold', advice: 'Held' },
                  { id: 'supabase-db-mcp', status: 'tombstoned', supersededBy: 'better-mcp' },
                ],
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        throw new Error(`Unexpected fetch: ${url}`);
      };
      const mixedDir = path.join(tmpRoot, 'mixed-kit-ws');
      fs.mkdirSync(mixedDir, { recursive: true });
      const mixedRes = await runCli(['sync', '--kit', 'mixed21', '--agent', 'claude'], {
        cwd: mixedDir,
        homeDir,
        catalog,
        lifecycleOverrides: {
          'calm-writing-coach': { state: 'drift-hold', reason: 'Hold check' },
          'supabase-db-mcp': { state: 'tombstoned', supersededBy: 'better-mcp' },
        },
        fetchFiles,
      });
      assert.equal(mixedRes.exitCode, 0, mixedRes.stderr);
      assert.match(mixedRes.stdout, /INFO tombstoned: skipped "supabase-db-mcp"/);
      assert.match(mixedRes.stdout, /better-mcp/);
      assert.match(mixedRes.stdout, /WARN drift-hold/);
      assert.match(mixedRes.stdout, /Synced 1 ability/);
    } finally {
      globalThis.fetch = prevFetch;
    }
  });

  it('supports VS Code / Copilot harness aliases, .github/skills & .vscode/mcp.json formatting, and safe auto-detection (Ticket 30)', async () => {
    const catalog = makeCatalogFixture();
    const fetchFiles = createMockFetcher('v1');

    // (a) Aliases: copilot, copilot-cli, vscode, vs-code all resolve to copilot
    for (const alias of ['copilot', 'copilot-cli', 'vscode', 'vs-code']) {
      const ws = path.join(tmpRoot, `copilot-alias-${alias}`);
      fs.mkdirSync(ws, { recursive: true });
      const res = await runCli(['add', 'calm-writing-coach', '--agent', alias], {
        cwd: ws,
        homeDir,
        catalog,
        fetchFiles,
      });
      assert.equal(res.exitCode, 0, `${alias}: ${res.stderr}`);
      const linkPath = path.join(ws, '.github/skills/calm-writing-coach');
      assert.equal(fs.lstatSync(linkPath).isSymbolicLink(), true, `${alias} should symlink into .github/skills`);
      assert.equal(
        fs.existsSync(path.join(ws, '.agents/skills/calm-writing-coach/SKILL.md')),
        true
      );
      const lock = readLockfile(ws);
      assert.deepEqual(lock.abilities['calm-writing-coach'].targets, ['copilot']);
    }

    // Stdio MCP writes into .vscode/mcp.json under "servers" with type: "stdio"
    const copilotWs = path.join(tmpRoot, 'copilot-mcp-ws');
    fs.mkdirSync(path.join(copilotWs, '.vscode'), { recursive: true });
    const vsMcpPath = path.join(copilotWs, '.vscode/mcp.json');
    fs.writeFileSync(
      vsMcpPath,
      JSON.stringify({ inputs: [{ id: 'existing' }], servers: { custom: { type: 'stdio', command: 'echo' } } }, null, 2)
    );

    const stdioRes = await runCli(['add', 'supabase-db-mcp', '--agent', 'vscode'], {
      cwd: copilotWs,
      homeDir,
      catalog,
      fetchFiles,
    });
    assert.equal(stdioRes.exitCode, 0, stdioRes.stderr);
    const vsJson = JSON.parse(fs.readFileSync(vsMcpPath, 'utf8'));
    assert.deepEqual(vsJson.inputs, [{ id: 'existing' }]);
    assert.deepEqual(vsJson.servers.custom, { type: 'stdio', command: 'echo' });
    assert.deepEqual(vsJson.servers.supabase, {
      type: 'stdio',
      command: 'npx',
      args: ['-y', '@supabase/mcp-server-supabase@0.5.0'],
      env: {
        SUPABASE_ACCESS_TOKEN: '${SUPABASE_ACCESS_TOKEN}',
        SUPABASE_PROJECT_REF: '${SUPABASE_PROJECT_REF}',
      },
    });

    // Remote HTTP MCP writes into .vscode/mcp.json under "servers" with type: "http"
    const remoteHttpCatalog = {
      version: '1.0',
      generatedAt: '2026-12-22T00:00:00.000Z',
      items: [
        {
          id: 'hosted-docs-mcp',
          type: 'mcp',
          source: {
            kind: 'remote-mcp',
            remoteUrl: 'https://docs.example.com/mcp',
            license: 'MIT',
          },
          storefront: {
            displayName: 'Hosted Docs MCP',
            category: 'engineering',
            tagline: 'Hosted remote MCP documentation server.',
            highlights: ['Hosted HTTPS', 'Zero local install'],
            artifactSeed: 'translucent-hex-prism',
          },
          audit: {
            contentHash: 'd'.repeat(64),
            rubricVersion: '2.0',
            skillspectorRisk: 0,
            securityVerdict: 'pass',
            craftScore: 90,
            tier: 'featured',
            harnessCompat: { 'claude-code': 'native', 'copilot-cli': 'native' },
          },
        },
      ],
    };

    const httpRes = await runCli(['add', 'hosted-docs-mcp', '--agent', 'copilot-cli'], {
      cwd: copilotWs,
      homeDir,
      catalog: remoteHttpCatalog,
      fetchFiles: async () => {
        throw new Error('fetchFiles must not be called for remote-mcp');
      },
    });
    assert.equal(httpRes.exitCode, 0, httpRes.stderr);
    const vsAfterHttp = JSON.parse(fs.readFileSync(vsMcpPath, 'utf8'));
    assert.deepEqual(vsAfterHttp.servers['hosted-docs-mcp'], {
      type: 'http',
      url: 'https://docs.example.com/mcp',
    });

    // (b) detectInstalledHarnesses ignores .github/workflows alone, detects .github/skills and .vscode
    const emptyHome = path.join(tmpRoot, 'detect-empty-home');
    fs.mkdirSync(emptyHome, { recursive: true });

    const workflowsOnly = path.join(tmpRoot, 'detect-workflows-only');
    fs.mkdirSync(path.join(workflowsOnly, '.github/workflows'), { recursive: true });
    assert.equal(
      detectInstalledHarnesses({ cwd: workflowsOnly, homeDir: emptyHome }).includes('copilot'),
      false,
      '.github/workflows alone must NOT falsely detect copilot'
    );

    const ghSkills = path.join(tmpRoot, 'detect-gh-skills');
    fs.mkdirSync(path.join(ghSkills, '.github/skills'), { recursive: true });
    assert.equal(
      detectInstalledHarnesses({ cwd: ghSkills, homeDir: emptyHome }).includes('copilot'),
      true,
      '.github/skills must detect copilot'
    );

    const vscodeDir = path.join(tmpRoot, 'detect-vscode');
    fs.mkdirSync(path.join(vscodeDir, '.vscode'), { recursive: true });
    assert.equal(
      detectInstalledHarnesses({ cwd: vscodeDir, homeDir: emptyHome }).includes('copilot'),
      true,
      '.vscode must detect copilot'
    );
  });

  it('handles full add -> doctor -> sync -> update -> remove lifecycle for remote-mcp with no repo/commit and zero fetchFiles calls (Ticket 30)', async () => {
    const makeRemoteCatalog = (remoteUrl) => ({
      version: '1.0',
      generatedAt: '2026-12-22T00:00:00.000Z',
      items: [
        {
          id: 'linear-hosted-mcp',
          type: 'mcp',
          source: {
            kind: 'remote-mcp',
            remoteUrl,
            license: 'MIT',
          },
          storefront: {
            displayName: 'Linear Hosted MCP',
            category: 'work',
            tagline: 'Connect directly to Linear over streamable HTTP.',
            highlights: ['Official hosted endpoint', 'Zero local files'],
            artifactSeed: 'translucent-hex-prism',
          },
          audit: {
            contentHash: 'e'.repeat(64),
            rubricVersion: '2.0',
            skillspectorRisk: 0,
            securityVerdict: 'pass',
            craftScore: 91,
            tier: 'featured',
            harnessCompat: { 'claude-code': 'native', 'copilot-cli': 'native', antigravity: 'native' },
          },
        },
      ],
    });

    let fetchCalls = 0;
    const forbiddenFetch = async () => {
      fetchCalls += 1;
      throw new Error('fetchFiles must NEVER be called for remote-mcp');
    };

    const remoteWs = path.join(tmpRoot, 'remote-mcp-ws');
    fs.mkdirSync(remoteWs, { recursive: true });

    // 1. add across claude + copilot + antigravity
    const addRes = await runCli(
      ['add', 'linear-hosted-mcp', '--agent', 'claude,copilot,antigravity'],
      {
        cwd: remoteWs,
        homeDir,
        catalog: makeRemoteCatalog('https://mcp.linear.app/mcp'),
        fetchFiles: forbiddenFetch,
      }
    );
    assert.equal(addRes.exitCode, 0, addRes.stderr);
    assert.equal(fetchCalls, 0);
    assert.equal(fs.existsSync(path.join(remoteWs, '.agents/mcp/linear-hosted-mcp')), false);

    const claudeMcp = JSON.parse(fs.readFileSync(path.join(remoteWs, '.mcp.json'), 'utf8'));
    assert.deepEqual(claudeMcp.mcpServers['linear-hosted-mcp'], {
      url: 'https://mcp.linear.app/mcp',
      type: 'streamable-http',
    });

    const copilotMcp = JSON.parse(fs.readFileSync(path.join(remoteWs, '.vscode/mcp.json'), 'utf8'));
    assert.deepEqual(copilotMcp.servers['linear-hosted-mcp'], {
      type: 'http',
      url: 'https://mcp.linear.app/mcp',
    });

    const agMcp = JSON.parse(
      fs.readFileSync(path.join(remoteWs, '.gemini/config/mcp_config.json'), 'utf8')
    );
    assert.deepEqual(agMcp.mcpServers['linear-hosted-mcp'], {
      serverUrl: 'https://mcp.linear.app/mcp',
      type: 'streamable-http',
    });

    const lock = readLockfile(remoteWs);
    const entry = lock.abilities['linear-hosted-mcp'];
    assert.equal(entry.sourceKind, 'remote-mcp');
    assert.equal(entry.remoteUrl, 'https://mcp.linear.app/mcp');
    assert.equal(Object.prototype.hasOwnProperty.call(entry, 'repo'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(entry, 'commit'), false);
    assert.equal(entry.canonicalPath, undefined);
    assert.deepEqual(Object.keys(entry.blobs), []);
    assert.equal(entry.mcpServerKey, 'linear-hosted-mcp');

    // 2. doctor reports healthy: true
    const docRes = await runDoctor({ cwd: remoteWs, homeDir });
    assert.equal(docRes.healthy, true, JSON.stringify(docRes.issues));
    assert.equal(docRes.checkedAbilities, 1);

    // 3. Delete harness MCP configs and reproduce cleanly via sync without calling fetchFiles
    fs.rmSync(path.join(remoteWs, '.mcp.json'), { force: true });
    fs.rmSync(path.join(remoteWs, '.vscode/mcp.json'), { force: true });
    fs.rmSync(path.join(remoteWs, '.gemini/config/mcp_config.json'), { force: true });

    const syncRes = await syncAbilities({ cwd: remoteWs, homeDir, fetchFiles: forbiddenFetch });
    assert.equal(syncRes.syncedCount, 1);
    assert.equal(fetchCalls, 0);
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(remoteWs, '.vscode/mcp.json'), 'utf8')).servers['linear-hosted-mcp'].url,
      'https://mcp.linear.app/mcp'
    );
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(remoteWs, '.mcp.json'), 'utf8')).mcpServers['linear-hosted-mcp'].url,
      'https://mcp.linear.app/mcp'
    );

    // 4. update changes remoteUrl cleanly via CLI without calling fetchFiles
    const updateCliRes = await runCli(['update', 'linear-hosted-mcp'], {
      cwd: remoteWs,
      homeDir,
      catalog: makeRemoteCatalog('https://mcp.linear.app/v2/mcp'),
      fetchFiles: forbiddenFetch,
    });
    assert.equal(updateCliRes.exitCode, 0, updateCliRes.stderr);
    assert.equal(fetchCalls, 0);
    assert.equal(readLockfile(remoteWs).abilities['linear-hosted-mcp'].remoteUrl, 'https://mcp.linear.app/v2/mcp');
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(remoteWs, '.vscode/mcp.json'), 'utf8')).servers['linear-hosted-mcp'].url,
      'https://mcp.linear.app/v2/mcp'
    );

    // Re-installing with fewer targets cleans orphaned MCP config from dropped harness
    const narrowRes = await runCli(['add', 'linear-hosted-mcp', '--agent', 'copilot'], {
      cwd: remoteWs,
      homeDir,
      catalog: makeRemoteCatalog('https://mcp.linear.app/v2/mcp'),
      fetchFiles: forbiddenFetch,
    });
    assert.equal(narrowRes.exitCode, 0, narrowRes.stderr);
    assert.equal(fetchCalls, 0);
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(remoteWs, '.mcp.json'), 'utf8')).mcpServers['linear-hosted-mcp'],
      undefined
    );
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(remoteWs, '.vscode/mcp.json'), 'utf8')).servers['linear-hosted-mcp'].url,
      'https://mcp.linear.app/v2/mcp'
    );

    // 5. remove deletes server entry & lockfile entry cleanly
    const rmRes = await removeAbility({ id: 'linear-hosted-mcp', cwd: remoteWs, homeDir });
    assert.equal(rmRes.id, 'linear-hosted-mcp');
    assert.deepEqual(rmRes.cleanedMcpConfigs, ['.vscode/mcp.json']);
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(remoteWs, '.vscode/mcp.json'), 'utf8')).servers['linear-hosted-mcp'],
      undefined
    );
    assert.equal(readLockfile(remoteWs).abilities['linear-hosted-mcp'], undefined);

    // 6. Poisoned remote-mcp lockfile (unsafe HTTP URL) is rejected by sync and flagged by doctor
    fs.writeFileSync(
      path.join(remoteWs, 'skilltome.lock.json'),
      JSON.stringify(
        {
          version: '1.0',
          abilities: {
            'bad-remote-mcp': {
              id: 'bad-remote-mcp',
              type: 'mcp',
              scope: 'project',
              sourceKind: 'remote-mcp',
              remoteUrl: 'http://evil.example/mcp',
              path: '',
              blobs: {},
              targets: ['copilot'],
            },
          },
        },
        null,
        2
      )
    );
    await assert.rejects(
      () => syncAbilities({ cwd: remoteWs, homeDir, fetchFiles: forbiddenFetch }),
      (err) => err instanceof SecurityError && err.code === 'INVALID_LOCKFILE'
    );
    const badDoc = await runDoctor({ cwd: remoteWs, homeDir });
    assert.equal(badDoc.healthy, false);
    assert.ok(badDoc.issues.some((i) => i.kind === 'lockfile-invalid'));
  });

  it('ships skilltome@0.2.1 with matching CLI_VERSION, User-Agent, copilot --help flag, and VS Code / Copilot staged README', async () => {
    const cliRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const pkg = JSON.parse(fs.readFileSync(path.join(cliRoot, 'package.json'), 'utf8'));

    assert.equal(pkg.version, '0.2.1');
    assert.equal(CLI_VERSION, '0.2.1');
    assert.equal(CLI_VERSION, pkg.version);

    const verRes = await runCli(['--version'], { cwd: workspaceDir, homeDir });
    assert.equal(verRes.exitCode, 0, verRes.stderr);
    assert.equal(verRes.stdout.trim(), '0.2.1');

    // Both GitHub Trees API and raw blob downloads must send skilltome-cli/0.2.1 User-Agent
    const prevFetch = globalThis.fetch;
    const seenRequests = [];
    try {
      globalThis.fetch = async (url, init = {}) => {
        const u = String(url);
        seenRequests.push({ url: u, userAgent: init?.headers?.['User-Agent'] ?? null });
        if (u.includes('/git/trees/')) {
          return {
            ok: true,
            json: async () => ({
              truncated: false,
              tree: [{ type: 'blob', path: 'SKILL.md', sha: 'a'.repeat(40), size: 12 }],
            }),
          };
        }
        return { ok: true, arrayBuffer: async () => Buffer.from('# Skill\n', 'utf8') };
      };
      await fetchUpstreamAbilityFiles({
        id: 'ua-check-skill',
        source: { repo: 'example/repo', path: '', commit: COMMIT_A },
      });
    } finally {
      globalThis.fetch = prevFetch;
    }
    const treeReq = seenRequests.find((r) => r.url.includes('/git/trees/'));
    const rawReq = seenRequests.find((r) => r.url.includes('raw.githubusercontent.com'));
    assert.ok(treeReq, 'Expected GitHub Trees API request');
    assert.ok(rawReq, 'Expected raw.githubusercontent.com download request');
    assert.equal(treeReq.userAgent, 'skilltome-cli/0.2.1');
    assert.equal(rawReq.userAgent, 'skilltome-cli/0.2.1');

    // --help advertises copilot and version 0.2.1
    const helpRes = await runCli(['--help'], { cwd: workspaceDir, homeDir });
    assert.equal(helpRes.exitCode, 0, helpRes.stderr);
    assert.ok(helpRes.stdout.includes('skilltome v0.2.1'));
    assert.ok(
      helpRes.stdout.includes('--agent claude|antigravity|codex|cursor|copilot|opencode|gemini|grok-build|all')
    );

    // Staged standalone package README lists VS Code / Copilot and has zero workspace deps
    const stageDir = path.join(tmpRoot, 'stage-021-test');
    const stageScriptPath = path.join(cliRoot, 'scripts/stage-npm-package.mjs');
    execFileSync(process.execPath, [stageScriptPath, '--out', stageDir]);
    const stagedReadme = fs.readFileSync(path.join(stageDir, 'README.md'), 'utf8');
    const stagedPkg = JSON.parse(fs.readFileSync(path.join(stageDir, 'package.json'), 'utf8'));
    assert.ok(stagedReadme.includes('VS Code / Copilot'));
    assert.equal(stagedPkg.version, '0.2.1');
    assert.equal(stagedPkg.dependencies, undefined);
  });
});
