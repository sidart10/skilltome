import fs from 'node:fs';
import path from 'node:path';
import { extractMcpServerSpec } from '@skilltome/schema';
import { HARNESSES, getHarnessMcpConfigRelPath } from './harnesses.js';
import { assertNoSymlinkEscape } from './security.js';

export { extractMcpServerSpec };

function isPlainObject(val) {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val));
}

/**
 * Formats a server entry into the harness's native MCP schema.
 * OpenCode uses `{ type: 'local'|'remote', command: [...], environment: {...} }`;
 * VS Code / Copilot uses `{ type: 'http', url, headers? }` or `{ type: 'stdio', command, args?, env? }`;
 * Codex and Grok Build CLI use TOML `[mcp_servers.<name>]`; Antigravity uses
 * `{ serverUrl }` for remote MCPs; Claude / Cursor / Gemini use `{ command, args, env }` or `{ url }`.
 */
function formatServerForHarness(harnessId, serverConfig) {
  const harness = HARNESSES[harnessId];
  if (harnessId === 'copilot') {
    if (serverConfig.url) {
      return {
        type: 'http',
        url: serverConfig.url,
        ...(serverConfig.headers ? { headers: { ...serverConfig.headers } } : {}),
      };
    }
    return {
      type: 'stdio',
      command: serverConfig.command,
      ...(serverConfig.args ? { args: [...serverConfig.args] } : {}),
      ...(serverConfig.env ? { env: { ...serverConfig.env } } : {}),
    };
  }

  if (harnessId === 'opencode') {
    if (serverConfig.url) {
      return {
        type: 'remote',
        url: serverConfig.url,
        enabled: true,
      };
    }
    const entry = {
      type: 'local',
      command: [serverConfig.command, ...(serverConfig.args || [])],
      enabled: true,
    };
    if (serverConfig.env) {
      entry.environment = { ...serverConfig.env };
    }
    return entry;
  }

  if (harness?.mcpUrlField && serverConfig.url) {
    const copy = { ...serverConfig };
    const url = copy.url;
    delete copy.url;
    copy[harness.mcpUrlField] = url;
    if (copy.headers) copy.headers = { ...copy.headers };
    if (copy.env) copy.env = { ...copy.env };
    if (copy.args) copy.args = [...copy.args];
    return copy;
  }

  const copy = { ...serverConfig };
  if (copy.env) copy.env = { ...copy.env };
  if (copy.args) copy.args = [...copy.args];
  return copy;
}

function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function tomlKey(key) {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : JSON.stringify(key);
}

function hasTomlInlineRootTable(content, rootKey) {
  const rootExpr = escapeRegExp(rootKey);
  return new RegExp(`^\\s*${rootExpr}\\s*=\\s*\\{`, 'm').test(content);
}

function hasTomlServerEntry(content, rootKey, serverKey) {
  const escaped = escapeRegExp(serverKey);
  const dblQuoted = escapeRegExp(JSON.stringify(serverKey));
  const sglQuoted = escapeRegExp(`'${serverKey}'`);
  const keyExpr = `(?:${escaped}|${dblQuoted}|${sglQuoted})`;
  const rootExpr = escapeRegExp(rootKey);
  const headerRe = new RegExp(
    `^\\s*\\[\\s*${rootExpr}\\s*\\.\\s*${keyExpr}(?:\\s*\\.[^\\]]*)?\\s*\\]\\s*(?:#.*)?$`,
    'm'
  );
  const dottedRe = new RegExp(
    `^\\s*${rootExpr}\\s*\\.\\s*${keyExpr}(?:\\s*\\.[A-Za-z0-9_."'-]+)?\\s*=`,
    'm'
  );
  return headerRe.test(content) || dottedRe.test(content);
}

function removeTomlServerBlocks(content, rootKey, serverKey) {
  const escaped = escapeRegExp(serverKey);
  const dblQuoted = escapeRegExp(JSON.stringify(serverKey));
  const sglQuoted = escapeRegExp(`'${serverKey}'`);
  const keyExpr = `(?:${escaped}|${dblQuoted}|${sglQuoted})`;
  const rootExpr = escapeRegExp(rootKey);
  const blockStartRe = new RegExp(
    `^\\s*\\[\\s*${rootExpr}\\s*\\.\\s*${keyExpr}(?:\\s*\\.[^\\]]*)?\\s*\\]\\s*(?:#.*)?$`
  );
  const dottedAssignRe = new RegExp(
    `^\\s*${rootExpr}\\s*\\.\\s*${keyExpr}(?:\\s*\\.[A-Za-z0-9_."'-]+)?\\s*=`
  );
  const lines = content.split(/\r?\n/);
  const out = [];
  let skipping = false;
  let removed = false;
  let multilineQuote = null;

  for (const line of lines) {
    if (!multilineQuote && /^\s*\[/.test(line)) {
      if (blockStartRe.test(line)) {
        skipping = true;
        removed = true;
        continue;
      }
      skipping = false;
    } else if (!multilineQuote && dottedAssignRe.test(line)) {
      removed = true;
      continue;
    }

    // Track single-line and triple-quoted TOML strings so `[...]` or `'''` inside strings
    // isn't mistaken for a table header or multiline string boundary.
    if (!skipping) {
      out.push(line);
    }
    let singleLineQuote = null;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (multilineQuote) {
        if (ch === '\\' && multilineQuote === '"""') {
          i += 1;
          continue;
        }
        if (line.slice(i, i + 3) === multilineQuote) {
          multilineQuote = null;
          i += 2;
        }
        continue;
      }
      if (singleLineQuote) {
        if (ch === '\\' && singleLineQuote === '"') {
          i += 1;
          continue;
        }
        if (ch === singleLineQuote) {
          singleLineQuote = null;
        }
        continue;
      }
      if (ch === '#') break;
      const tri = line.slice(i, i + 3);
      if (tri === '"""' || tri === "'''") {
        multilineQuote = tri;
        i += 2;
        continue;
      }
      if (ch === '"' || ch === "'") {
        singleLineQuote = ch;
      }
    }
  }
  const cleaned = out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd();
  return { content: cleaned ? `${cleaned}\n` : '', removed };
}

function formatTomlServerBlock(rootKey, serverKey, serverConfig) {
  const key = tomlKey(serverKey);
  const lines = [`[${rootKey}.${key}]`];
  if (serverConfig.url) {
    lines.push(`url = ${JSON.stringify(serverConfig.url)}`);
  } else {
    lines.push(`command = ${JSON.stringify(serverConfig.command)}`);
    if (Array.isArray(serverConfig.args)) {
      lines.push(`args = [${serverConfig.args.map((a) => JSON.stringify(a)).join(', ')}]`);
    }
  }
  if (serverConfig.env && Object.keys(serverConfig.env).length > 0) {
    lines.push('');
    lines.push(`[${rootKey}.${key}.env]`);
    for (const [k, v] of Object.entries(serverConfig.env)) {
      lines.push(`${tomlKey(k)} = ${JSON.stringify(v)}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

function atomicWriteFile(absConfigPath, text, { defaultMode = 0o600 } = {}) {
  fs.mkdirSync(path.dirname(absConfigPath), { recursive: true });
  let mode = defaultMode;
  try {
    mode = fs.statSync(absConfigPath).mode & 0o777;
  } catch (err) {
    if (err && err.code !== 'ENOENT') throw err;
  }
  const tmpPath = `${absConfigPath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmpPath, text, { encoding: 'utf8', mode });
  fs.chmodSync(tmpPath, mode);
  fs.renameSync(tmpPath, absConfigPath);
}

/**
 * Validates that an existing harness config can be safely parsed and does not
 * collide with an unmanaged MCP server key BEFORE writing canonical files.
 */
export function preflightHarnessMcpConfig({
  scopeRoot,
  scope,
  harnessId,
  serverKey,
  ownedServerKey = null,
  force = false,
}) {
  const harness = HARNESSES[harnessId];
  const relConfigPath = getHarnessMcpConfigRelPath(harnessId, scope);
  const absConfigPath = assertNoSymlinkEscape(scopeRoot, relConfigPath);
  const rootKey = harness.mcpRootKey;

  if (!fs.existsSync(absConfigPath)) {
    return { existed: false, relConfigPath, absConfigPath, existingText: '' };
  }

  const raw = fs.readFileSync(absConfigPath, 'utf8');
  if (harness.mcpFormat === 'toml') {
    if (hasTomlInlineRootTable(raw, rootKey)) {
      throw new Error(
        `Existing ${relConfigPath} defines "${rootKey}" as an inline table. Convert it to [${rootKey}.<name>] sections before adding "${serverKey}".`
      );
    }
    const hasKey = hasTomlServerEntry(raw, rootKey, serverKey);
    if (hasKey && serverKey !== ownedServerKey && !force) {
      throw new Error(
        `Refusing to overwrite existing MCP server "${serverKey}" in ${relConfigPath}. Pass --force to replace.`
      );
    }
    return { existed: true, relConfigPath, absConfigPath, existingText: raw };
  }

  const trimmed = raw.trim();
  if (!trimmed) {
    return { existed: true, relConfigPath, absConfigPath, existingText: '{}' };
  }
  const parsed = JSON.parse(trimmed);
  if (!isPlainObject(parsed)) {
    throw new Error(`Existing MCP config at ${relConfigPath} is not a JSON object.`);
  }
  const existingServers = isPlainObject(parsed[rootKey]) ? parsed[rootKey] : {};
  if (
    Object.prototype.hasOwnProperty.call(existingServers, serverKey) &&
    serverKey !== ownedServerKey &&
    !force
  ) {
    throw new Error(
      `Refusing to overwrite existing MCP server "${serverKey}" in ${relConfigPath}. Pass --force to replace.`
    );
  }
  return { existed: true, relConfigPath, absConfigPath, existingText: raw, parsed };
}

/**
 * Non-destructively merges an MCP server entry into a harness's JSON or TOML config file.
 * Preserves ALL existing user keys and other MCP server entries untouched.
 * Refuses symlinks and unmanaged server-key collisions unless `force: true`.
 */
export function mergeHarnessMcpConfig({
  scopeRoot,
  scope,
  harnessId,
  serverKey,
  serverConfig,
  ownedServerKey = null,
  force = false,
  dryRun = false,
}) {
  const harness = HARNESSES[harnessId];
  const rootKey = harness.mcpRootKey;
  const pre = preflightHarnessMcpConfig({
    scopeRoot,
    scope,
    harnessId,
    serverKey,
    ownedServerKey,
    force,
  });

  if (harness.mcpFormat === 'toml') {
    const withoutOld = removeTomlServerBlocks(pre.existingText, rootKey, serverKey).content;
    const block = formatTomlServerBlock(rootKey, serverKey, serverConfig);
    const mergedText = withoutOld ? `${withoutOld.trimEnd()}\n\n${block}` : block;
    if (!dryRun) {
      atomicWriteFile(pre.absConfigPath, mergedText);
    }
    return {
      harnessId,
      relConfigPath: pre.relConfigPath,
      absConfigPath: pre.absConfigPath,
      rootKey,
      serverKey,
      existed: pre.existed,
      dryRun,
      entry: serverConfig,
      previewJson: mergedText,
    };
  }

  const existing = pre.parsed || {};
  const existingServers = isPlainObject(existing[rootKey]) ? existing[rootKey] : {};
  const formattedEntry = formatServerForHarness(harnessId, serverConfig);
  const merged = {
    ...existing,
    [rootKey]: {
      ...existingServers,
      [serverKey]: formattedEntry,
    },
  };
  const mergedText = JSON.stringify(merged, null, 2) + '\n';

  if (!dryRun) {
    atomicWriteFile(pre.absConfigPath, mergedText);
  }

  return {
    harnessId,
    relConfigPath: pre.relConfigPath,
    absConfigPath: pre.absConfigPath,
    rootKey,
    serverKey,
    existed: pre.existed,
    dryRun,
    entry: formattedEntry,
    previewJson: JSON.stringify(merged, null, 2),
  };
}

/**
 * Removes a single managed MCP server entry from a harness JSON or TOML config file while
 * preserving ALL other user keys and other MCP servers untouched.
 */
export function removeHarnessMcpConfig({ scopeRoot, relConfigPath, harnessId, serverKey }) {
  const absConfigPath = assertNoSymlinkEscape(scopeRoot, relConfigPath);
  if (!fs.existsSync(absConfigPath)) {
    return { removed: false, relConfigPath };
  }

  const harness = HARNESSES[harnessId];
  const rootKey = harness?.mcpRootKey || 'mcpServers';
  const raw = fs.readFileSync(absConfigPath, 'utf8');
  if (!raw.trim()) return { removed: false, relConfigPath };

  if (harness?.mcpFormat === 'toml') {
    const res = removeTomlServerBlocks(raw, rootKey, serverKey);
    if (!res.removed) return { removed: false, relConfigPath };
    atomicWriteFile(absConfigPath, res.content);
    return { removed: true, relConfigPath };
  }

  const parsed = JSON.parse(raw.trim());
  if (!isPlainObject(parsed?.[rootKey]) || !Object.prototype.hasOwnProperty.call(parsed[rootKey], serverKey)) {
    return { removed: false, relConfigPath };
  }

  const nextServers = { ...parsed[rootKey] };
  delete nextServers[serverKey];

  const nextConfig = {
    ...parsed,
    [rootKey]: nextServers,
  };

  atomicWriteFile(absConfigPath, JSON.stringify(nextConfig, null, 2) + '\n');
  return { removed: true, relConfigPath };
}
