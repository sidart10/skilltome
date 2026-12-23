import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Supported multi-agent harness adapters for the Skilltome CLI.
 * Each harness defines its native detection directory, skills bridge directory,
 * MCP JSON configuration path + root key, and native plugin/agent support.
 */
export const HARNESSES = Object.freeze({
  claude: {
    id: 'claude',
    compatKey: 'claude-code',
    label: 'Claude Code',
    detectDir: '.claude',
    skillsDir: '.claude/skills',
    mcpConfigProject: '.mcp.json',
    mcpConfigUser: '.claude.json',
    mcpRootKey: 'mcpServers',
    pluginsDir: '.claude/plugins',
    agentsDir: '.claude/agents',
    nativeHooks: true,
    nativePlugins: true,
  },
  codex: {
    id: 'codex',
    compatKey: 'codex',
    label: 'Codex',
    detectDir: '.codex',
    skillsDir: '.codex/skills',
    mcpConfigProject: '.codex/config.toml',
    mcpConfigUser: '.codex/config.toml',
    mcpRootKey: 'mcp_servers',
    mcpFormat: 'toml',
    pluginsDir: null,
    agentsDir: '.codex/agents',
    nativeHooks: false,
    nativePlugins: false,
  },
  cursor: {
    id: 'cursor',
    compatKey: 'cursor',
    label: 'Cursor',
    detectDir: '.cursor',
    skillsDir: '.cursor/skills',
    mcpConfigProject: '.cursor/mcp.json',
    mcpConfigUser: '.cursor/mcp.json',
    mcpRootKey: 'mcpServers',
    pluginsDir: null,
    agentsDir: '.cursor/agents',
    nativeHooks: false,
    nativePlugins: false,
  },
  opencode: {
    id: 'opencode',
    compatKey: 'opencode',
    label: 'OpenCode',
    detectDir: '.opencode',
    skillsDir: '.opencode/skills',
    mcpConfigProject: '.opencode/opencode.json',
    mcpConfigUser: '.opencode/opencode.json',
    mcpRootKey: 'mcp',
    pluginsDir: null,
    agentsDir: '.opencode/agents',
    nativeHooks: false,
    nativePlugins: false,
  },
  gemini: {
    id: 'gemini',
    compatKey: 'gemini-cli',
    label: 'Gemini CLI',
    detectDir: '.gemini',
    skillsDir: '.gemini/skills',
    mcpConfigProject: '.gemini/settings.json',
    mcpConfigUser: '.gemini/settings.json',
    mcpRootKey: 'mcpServers',
    pluginsDir: null,
    agentsDir: '.gemini/agents',
    nativeHooks: false,
    nativePlugins: false,
  },
  'grok-build': {
    id: 'grok-build',
    compatKey: 'grok-build',
    label: 'Grok Build CLI',
    detectDir: '.grok',
    skillsDir: '.grok/skills',
    mcpConfigProject: '.grok/config.toml',
    mcpConfigUser: '.grok/config.toml',
    mcpRootKey: 'mcp_servers',
    mcpFormat: 'toml',
    pluginsDir: '.grok/plugins',
    agentsDir: '.grok/agents',
    nativeHooks: false,
    nativePlugins: false,
  },
  antigravity: {
    id: 'antigravity',
    compatKey: 'antigravity',
    label: 'Antigravity',
    detectDir: '.gemini/config',
    extraDetectDirs: ['.agent'],
    skillsDir: '.agents/skills',
    mcpConfigProject: '.gemini/config/mcp_config.json',
    mcpConfigUser: '.gemini/config/mcp_config.json',
    mcpRootKey: 'mcpServers',
    mcpUrlField: 'serverUrl',
    pluginsDir: null,
    agentsDir: '.agents/agents',
    nativeHooks: false,
    nativePlugins: false,
  },
  copilot: {
    id: 'copilot',
    compatKey: 'copilot-cli',
    label: 'VS Code / Copilot',
    detectDir: '.github/skills',
    extraDetectDirs: ['.vscode'],
    skillsDir: '.github/skills',
    mcpConfigProject: '.vscode/mcp.json',
    mcpConfigUser: '.vscode/mcp.json',
    mcpRootKey: 'servers',
    pluginsDir: null,
    agentsDir: '.github/agents',
    nativeHooks: false,
    nativePlugins: false,
  },
});

export const HARNESS_NAMES = Object.freeze(Object.keys(HARNESSES));

const AGENT_ALIASES = Object.freeze({
  claude: 'claude',
  'claude-code': 'claude',
  codex: 'codex',
  cursor: 'cursor',
  opencode: 'opencode',
  gemini: 'gemini',
  'gemini-cli': 'gemini',
  'grok-build': 'grok-build',
  grok: 'grok-build',
  antigravity: 'antigravity',
  copilot: 'copilot',
  'copilot-cli': 'copilot',
  vscode: 'copilot',
  'vs-code': 'copilot',
});

/**
 * Resolves the root directory for the given scope (`project` or `user`).
 * @param {{ scope?: 'project' | 'user', cwd?: string, homeDir?: string }} options
 */
export function resolveScopeRoot({ scope = 'project', cwd = process.cwd(), homeDir = os.homedir() } = {}) {
  if (scope !== 'project' && scope !== 'user') {
    throw new Error(`Invalid scope "${scope}". Expected "project" or "user".`);
  }
  const root = scope === 'user' ? homeDir : cwd;
  if (!root) {
    throw new Error(`Cannot resolve ${scope} root directory.`);
  }
  return path.resolve(root);
}

/**
 * Detects harnesses that already have a directory in the workspace or home directory.
 * @param {{ cwd?: string, homeDir?: string }} options
 * @returns {string[]}
 */
export function detectInstalledHarnesses({ cwd = process.cwd(), homeDir = os.homedir() } = {}) {
  const detected = [];
  for (const name of HARNESS_NAMES) {
    const h = HARNESSES[name];
    const dirs = [h.detectDir, ...(h.extraDetectDirs || [])];
    const found = dirs.some(
      (d) => (cwd && fs.existsSync(path.join(cwd, d))) || (homeDir && fs.existsSync(path.join(homeDir, d)))
    );
    if (found) {
      detected.push(name);
    }
  }
  return detected;
}

/**
 * Resolves the `--agent` flag into a validated list of harness ids.
 * When omitted or `'auto'`, auto-detects installed harnesses (falling back to `['claude']`).
 * @param {string | string[] | undefined} agentArg
 * @param {{ cwd?: string, homeDir?: string }} options
 * @returns {string[]}
 */
export function resolveTargetHarnesses(agentArg, { cwd = process.cwd(), homeDir = os.homedir() } = {}) {
  if (!agentArg || agentArg === 'auto') {
    const detected = detectInstalledHarnesses({ cwd, homeDir });
    return detected.length > 0 ? detected : ['claude'];
  }

  const rawTokens = Array.isArray(agentArg)
    ? agentArg.flatMap((v) => String(v).split(','))
    : String(agentArg).split(',');

  const tokens = rawTokens.map((t) => t.trim().toLowerCase()).filter(Boolean);
  if (tokens.length === 0) {
    const detected = detectInstalledHarnesses({ cwd, homeDir });
    return detected.length > 0 ? detected : ['claude'];
  }

  if (tokens.includes('all')) {
    return [...HARNESS_NAMES];
  }

  const resolved = [];
  for (const token of tokens) {
    if (token === 'grokbot' || token === 'grok-bot') {
      throw new Error(
        'Grok Bot is cloud-only and does not use a local config directory. Use "--agent grok-build" for Grok Build CLI, or connect Grok Bot via https://skilltome.xyz/s/<id> or MCP.'
      );
    }
    const canonical = AGENT_ALIASES[token];
    if (!canonical) {
      throw new Error(
        `Unknown agent "${token}". Supported agents: ${HARNESS_NAMES.join(', ')}, all.`
      );
    }
    if (!resolved.includes(canonical)) {
      resolved.push(canonical);
    }
  }
  return resolved;
}

/**
 * Returns the MCP config file path relative to the scope root for a harness.
 * @param {string} harnessId
 * @param {'project' | 'user'} scope
 */
export function getHarnessMcpConfigRelPath(harnessId, scope = 'project') {
  const h = HARNESSES[harnessId];
  if (!h) throw new Error(`Unknown harness: ${harnessId}`);
  return scope === 'user' ? h.mcpConfigUser : h.mcpConfigProject;
}
