#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CLI_VERSION,
  addAbilities,
  fetchLifecycleOverrides,
  findCatalogItem,
  formatInspectReport,
  loadCatalog,
  removeAbility,
  runDoctor,
  searchCatalog,
  syncAbilities,
  updateAbilities,
} from './index.js';

const HELP_TEXT = `skilltome v${CLI_VERSION} — Multi-agent CLI package manager for Skilltome abilities

Usage:
  skilltome search [query] [--category <cat>] [--type <type>] [--catalog <path>]
  skilltome inspect <id> [--catalog <path>]
  skilltome add <id...> [--agent claude|antigravity|codex|cursor|copilot|opencode|gemini|grok-build|all] [--scope project|user] [--dry-run]
  skilltome update [id] [--scope project|user] [--dry-run]
  skilltome remove <id> [--scope project|user]
  skilltome sync [--kit <slug|me>] [--agent <list>] [--scope project|user] [--dry-run]
  skilltome doctor [--scope project|user]

Options:
  --agent <list>     Target agent(s) (comma-separated or "all"). Defaults to auto-detected harnesses.
  --kit <slug|me>          Sync abilities from a shared Skilltome cloud Kit (use SKILLTOME_TOKEN for "me")
  --mcp-url <url>          Override Skilltome API/MCP origin (defaults to https://mcp.skilltome.xyz)
  --allow-custom-mcp-host  Allow sending SKILLTOME_TOKEN to a non-default HTTPS --mcp-url host
  --scope <scope>    "project" (default) or "user"
  --dry-run          Preview changes without writing to disk
  --force            Replace unmanaged dirs (backed up to .skilltome/backup/) or existing MCP keys
  --catalog <path>   Path or URL to a Catalog API v1 JSON file
  -h, --help         Show this help message
  -v, --version      Show version
`;

/**
 * Parses CLI argv into `{ command, positionals, flags }`.
 * @param {string[]} argv
 */
export function parseArgs(argv) {
  const positionals = [];
  const flags = {
    agent: undefined,
    scope: 'project',
    dryRun: false,
    force: false,
    category: '',
    type: '',
    catalogPath: undefined,
    kit: undefined,
    mcpUrl: 'https://mcp.skilltome.xyz',
    allowCustomMcpHost: false,
    help: false,
    version: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      flags.help = true;
    } else if (arg === '-v' || arg === '--version') {
      flags.version = true;
    } else if (arg === '--dry-run') {
      flags.dryRun = true;
    } else if (arg === '--force') {
      flags.force = true;
    } else if (arg === '--allow-custom-mcp-host') {
      flags.allowCustomMcpHost = true;
    } else if (arg === '--agent') {
      if (i + 1 >= argv.length || argv[i + 1].startsWith('-')) {
        throw new Error('Missing value for --agent');
      }
      const next = argv[++i];
      flags.agent = flags.agent ? `${flags.agent},${next}` : next;
    } else if (arg.startsWith('--agent=')) {
      const next = arg.slice('--agent='.length);
      flags.agent = flags.agent ? `${flags.agent},${next}` : next;
    } else if (arg === '--scope') {
      if (i + 1 >= argv.length || argv[i + 1].startsWith('-')) {
        throw new Error('Missing value for --scope');
      }
      flags.scope = argv[++i];
    } else if (arg.startsWith('--scope=')) {
      flags.scope = arg.slice('--scope='.length);
    } else if (arg === '--category') {
      if (i + 1 >= argv.length || argv[i + 1].startsWith('-')) {
        throw new Error('Missing value for --category');
      }
      flags.category = argv[++i];
    } else if (arg.startsWith('--category=')) {
      flags.category = arg.slice('--category='.length);
    } else if (arg === '--type') {
      if (i + 1 >= argv.length || argv[i + 1].startsWith('-')) {
        throw new Error('Missing value for --type');
      }
      flags.type = argv[++i];
    } else if (arg.startsWith('--type=')) {
      flags.type = arg.slice('--type='.length);
    } else if (arg === '--catalog') {
      if (i + 1 >= argv.length || argv[i + 1].startsWith('-')) {
        throw new Error('Missing value for --catalog');
      }
      flags.catalogPath = argv[++i];
    } else if (arg.startsWith('--catalog=')) {
      flags.catalogPath = arg.slice('--catalog='.length);
    } else if (arg === '--kit') {
      if (i + 1 >= argv.length || argv[i + 1].startsWith('-')) {
        throw new Error('Missing value for --kit');
      }
      flags.kit = argv[++i];
    } else if (arg.startsWith('--kit=')) {
      flags.kit = arg.slice('--kit='.length);
    } else if (arg === '--mcp-url') {
      if (i + 1 >= argv.length || argv[i + 1].startsWith('-')) {
        throw new Error('Missing value for --mcp-url');
      }
      flags.mcpUrl = argv[++i];
    } else if (arg.startsWith('--mcp-url=')) {
      flags.mcpUrl = arg.slice('--mcp-url='.length);
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      positionals.push(arg);
    }
  }

  return {
    command: positionals[0] || '',
    positionals: positionals.slice(1),
    flags,
  };
}

/**
 * Executes a parsed CLI invocation, returning `{ exitCode, stdout, stderr }`.
 * Accepts optional overrides (`cwd`, `homeDir`, `env`, `catalog`, `fetchFiles`) for testing.
 */
export async function runCli(argv, options = {}) {
  const out = [];
  const err = [];
  const log = (line = '') => out.push(String(line));
  const logErr = (line = '') => err.push(String(line));

  try {
    const { command, positionals, flags } = parseArgs(argv);

    if (flags.version) {
      log(CLI_VERSION);
      return { exitCode: 0, stdout: out.join('\n') + '\n', stderr: '' };
    }

    if (flags.help || !command) {
      log(HELP_TEXT.trimEnd());
      return { exitCode: 0, stdout: out.join('\n') + '\n', stderr: '' };
    }

    const shouldFetchLiveLifecycle =
      options.lifecycleOverrides === undefined &&
      options.catalog === undefined &&
      !flags.catalogPath &&
      (options.env?.SKILLTOME_OFFLINE ?? process.env.SKILLTOME_OFFLINE) !== '1' &&
      (command === 'add' || command === 'sync' || command === 'update' || command === 'doctor');
    const lifecycleOverrides =
      options.lifecycleOverrides !== undefined
        ? options.lifecycleOverrides
        : shouldFetchLiveLifecycle
          ? await fetchLifecycleOverrides({ mcpUrl: flags.mcpUrl })
          : null;

    const common = {
      scope: flags.scope,
      cwd: options.cwd || process.cwd(),
      homeDir: options.homeDir || os.homedir(),
      dryRun: flags.dryRun,
      force: flags.force,
      catalog: options.catalog,
      catalogPath: flags.catalogPath,
      lifecycleOverrides,
      fetchFiles: options.fetchFiles,
    };

    if (command === 'search') {
      const catalog = await loadCatalog(common);
      const query = positionals.join(' ');
      const matches = searchCatalog(catalog, {
        query,
        category: flags.category,
        type: flags.type,
      });
      if (matches.length === 0) {
        log(`No abilities matched${query ? ` "${query}"` : ''}.`);
      } else {
        log(`Found ${matches.length} ${matches.length === 1 ? 'ability' : 'abilities'}:`);
        for (const item of matches) {
          log(
            `  ${item.id.padEnd(28)} [${item.type}] (${item.storefront.category}) — ${item.storefront.tagline}`
          );
        }
      }
      return { exitCode: 0, stdout: out.join('\n') + '\n', stderr: '' };
    }

    if (command === 'inspect') {
      const id = positionals[0];
      if (!id) throw new Error('Usage: skilltome inspect <id>');
      const catalog = await loadCatalog(common);
      const item = findCatalogItem(catalog, id);
      if (!item) throw new Error(`Ability "${id}" not found in catalog.`);
      log(formatInspectReport(item));
      return { exitCode: 0, stdout: out.join('\n') + '\n', stderr: '' };
    }

    if (command === 'add') {
      if (positionals.length === 0) throw new Error('Usage: skilltome add <id...>');
      const res = await addAbilities({
        ...common,
        ids: positionals,
        agent: flags.agent,
      });
      const prefix = res.dryRun ? '[dry-run] ' : '';
      log(`${prefix}Target harnesses (${res.scope}): ${res.targets.join(', ')}`);
      for (const itemRes of res.results) {
        log(`${prefix}Installed ${itemRes.id} (${itemRes.type})`);
        if (itemRes.canonicalPath) {
          log(`  canonical: ${itemRes.canonicalPath}`);
        }
        if (itemRes.bridges.length > 0) {
          log(`  bridges:   ${itemRes.bridges.join(', ')}`);
        }
        if (itemRes.nativePaths.length > 0) {
          log(`  native:    ${itemRes.nativePaths.join(', ')}`);
        }
        if (itemRes.mcpConfigs.length > 0) {
          log(`  mcp:       ${itemRes.mcpConfigs.join(', ')}`);
        }
        if (itemRes.requiredEnv.length > 0) {
          log(`  env vars:  Set ${itemRes.requiredEnv.join(', ')} in your shell (never committed by Skilltome).`);
        }
        if (itemRes.skippedHooks.length > 0) {
          log(
            `  note:      Skipped Claude-only hooks for non-Claude harnesses: ${itemRes.skippedHooks.join(', ')}`
          );
        }
        if (itemRes.warnings?.length > 0) {
          for (const warning of itemRes.warnings) {
            log(`  note:      ${warning}`);
          }
        }
      }
      if (!res.dryRun) {
        log(`Updated ${res.lockfilePath}`);
      }
      return { exitCode: 0, stdout: out.join('\n') + '\n', stderr: '' };
    }

    if (command === 'update') {
      const res = await updateAbilities({
        ...common,
        id: positionals[0] || null,
      });
      const prefix = res.dryRun ? '[dry-run] ' : '';
      for (const w of res.warnings || []) {
        log(`  ${w}`);
      }
      for (const u of res.updated) {
        log(
          `${prefix}${u.id}: ${u.held ? 'held (drift-hold)' : u.changed ? `updated ${u.previousCommit.slice(0, 7)} -> ${u.currentCommit.slice(0, 7)}` : 'up to date'}`
        );
      }
      return { exitCode: 0, stdout: out.join('\n') + '\n', stderr: '' };
    }

    if (command === 'remove') {
      const id = positionals[0];
      if (!id) throw new Error('Usage: skilltome remove <id>');
      const res = await removeAbility({
        id,
        scope: flags.scope,
        cwd: common.cwd,
        homeDir: common.homeDir,
      });
      log(`Removed ${res.id} (${res.removedPaths.length} paths, ${res.cleanedMcpConfigs.length} MCP configs cleaned).`);
      return { exitCode: 0, stdout: out.join('\n') + '\n', stderr: '' };
    }

    if (command === 'sync') {
      if (flags.kit) {
        let parsedBase;
        try {
          parsedBase = new URL(flags.mcpUrl || 'https://mcp.skilltome.xyz');
        } catch {
          throw new Error(`Invalid --mcp-url "${flags.mcpUrl}".`);
        }
        const isLoopback =
          parsedBase.hostname === 'localhost' || parsedBase.hostname === '127.0.0.1';
        if (parsedBase.username || parsedBase.password) {
          throw new Error('--mcp-url must not include embedded credentials.');
        }
        if (parsedBase.search || parsedBase.hash || (parsedBase.pathname && parsedBase.pathname !== '/')) {
          throw new Error('--mcp-url must be a clean origin (scheme + host + optional port).');
        }
        if (parsedBase.protocol !== 'https:' && !(parsedBase.protocol === 'http:' && isLoopback)) {
          throw new Error('--mcp-url must use https:// (http:// is allowed only for localhost/127.0.0.1).');
        }
        const base = parsedBase.origin;
        const headers = { Accept: 'application/json' };
        let endpoint;
        let fetchOpts = { headers, signal: AbortSignal.timeout(15_000) };
        if (flags.kit === 'me') {
          const rawToken = options.env?.SKILLTOME_TOKEN ?? process.env.SKILLTOME_TOKEN ?? '';
          const token = String(rawToken).trim();
          if (!token) {
            throw new Error('Set SKILLTOME_TOKEN env var to sync your private cloud Kit (--kit me).');
          }
          if (!/^st_live_[a-f0-9]{24,64}$/.test(token)) {
            throw new Error('SKILLTOME_TOKEN format is invalid (expected st_live_... token).');
          }
          if (
            parsedBase.hostname !== 'mcp.skilltome.xyz' &&
            !isLoopback &&
            !flags.allowCustomMcpHost
          ) {
            throw new Error(
              `Refusing to send SKILLTOME_TOKEN to "${parsedBase.hostname}" without --allow-custom-mcp-host.`
            );
          }
          headers.Authorization = `Bearer ${token}`;
          endpoint = `${base}/api/v1/kit`;
          fetchOpts = { ...fetchOpts, redirect: 'error' };
        } else {
          if (!/^[a-z0-9-]{4,32}$/.test(flags.kit)) {
            throw new Error(`Invalid kit slug "${flags.kit}".`);
          }
          endpoint = `${base}/api/v1/kits/${encodeURIComponent(flags.kit)}`;
        }
        const kitRes = await fetch(endpoint, fetchOpts);
        if (!kitRes.ok) {
          throw new Error(`Failed to fetch Skilltome Kit "${flags.kit}" (HTTP ${kitRes.status}).`);
        }
        const kitJson = await kitRes.json();
        const rawIds = Array.from(
          new Set(
            (Array.isArray(kitJson?.kit?.abilityIds) ? kitJson.kit.abilityIds : [])
              .filter((x) => typeof x === 'string')
              .map((x) => x.trim())
              .filter(Boolean)
          )
        ).slice(0, 100);
        const statusById = new Map(
          (Array.isArray(kitJson?.kit?.itemStatuses) ? kitJson.kit.itemStatuses : [])
            .filter((s) => s && typeof s.id === 'string')
            .map((s) => [s.id, s])
        );
        const ids = [];
        for (const id of rawIds) {
          const st = statusById.get(id);
          if (st?.status === 'tombstoned') {
            const swap = st.supersededBy ? ` Replacement: "${st.supersededBy}".` : '';
            log(`  INFO tombstoned: skipped "${id}".${swap}`);
            continue;
          }
          if (st?.status === 'quarantined' || st?.status === 'removed') {
            log(`  WARN ${st.status}: skipped "${id}". Run "npx skilltome remove ${id}" if installed.`);
            continue;
          }
          ids.push(id);
        }
        if (ids.length === 0) {
          log(`Kit "${flags.kit}" has no installable active abilities — nothing to install.`);
          return { exitCode: 0, stdout: out.join('\n') + '\n', stderr: '' };
        }
        const addRes = await addAbilities({
          ...common,
          ids,
          agent: flags.agent,
        });
        const prefix = addRes.dryRun ? '[dry-run] ' : '';
        for (const itemRes of addRes.results) {
          for (const warning of itemRes.warnings || []) {
            log(`  ${warning}`);
          }
        }
        const noun = addRes.results.length === 1 ? 'ability' : 'abilities';
        log(`${prefix}Synced ${addRes.results.length} ${noun} from cloud Kit "${flags.kit}" into ${addRes.targets.join(', ')}.`);
        return { exitCode: 0, stdout: out.join('\n') + '\n', stderr: '' };
      }
      const res = await syncAbilities(common);
      const prefix = res.dryRun ? '[dry-run] ' : '';
      for (const w of res.warnings || []) {
        log(`  ${w}`);
      }
      log(`${prefix}Synced ${res.syncedCount} locked ${res.syncedCount === 1 ? 'ability' : 'abilities'} from skilltome.lock.json.`);
      return { exitCode: 0, stdout: out.join('\n') + '\n', stderr: '' };
    }

    if (command === 'doctor') {
      const res = await runDoctor({
        scope: flags.scope,
        cwd: common.cwd,
        homeDir: common.homeDir,
        env: options.env || process.env,
        catalog: options.catalog,
        catalogPath: flags.catalogPath,
        lifecycleOverrides,
      });
      log(`Harnesses detected: ${res.harnesses.length ? res.harnesses.join(', ') : 'none'}`);
      log(`Locked abilities checked: ${res.checkedAbilities}`);
      for (const w of res.warnings) {
        log(`  warn:  ${w}`);
      }
      for (const issue of res.issues) {
        log(`  issue: ${issue.message}`);
      }
      log(res.healthy ? 'Doctor check passed.' : `Doctor found ${res.issues.length} issue(s).`);
      return { exitCode: res.healthy ? 0 : 1, stdout: out.join('\n') + '\n', stderr: '' };
    }

    throw new Error(`Unknown command "${command}". Run "skilltome --help" for usage.`);
  } catch (e) {
    logErr(e instanceof Error ? e.message : String(e));
    return {
      exitCode: 1,
      stdout: out.length ? out.join('\n') + '\n' : '',
      stderr: err.join('\n') + '\n',
    };
  }
}

// Direct CLI execution guard (handles symlinks like /tmp -> /private/tmp and relative paths)
const isMain = (() => {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
})();

if (isMain) {
  runCli(process.argv.slice(2)).then(({ exitCode, stdout, stderr }) => {
    if (stdout) process.stdout.write(stdout);
    if (stderr) process.stderr.write(stderr);
    process.exit(exitCode);
  });
}
