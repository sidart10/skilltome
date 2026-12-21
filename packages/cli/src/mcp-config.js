import fs from 'node:fs';
import path from 'node:path';
import { HARNESSES, getHarnessMcpConfigRelPath } from './harnesses.js';
import { assertNoSymlinkEscape } from './security.js';

const ENV_PLACEHOLDER_RE = /^\$\{([A-Z0-9_]+)\}$/;
const SECRET_KEY_RE =
  /(KEY|TOKEN|SECRET|PASSWORD|PASS|AUTH|API_KEY|DATABASE_URL|POSTGRES_URL|MYSQL_URL|REDIS_URL|MONGO|CONNECTION_STRING|CREDENTIAL|PAT|BEARER|COOKIE|PRIVATE|CERT|PEM|DSN|WEBHOOK)/i;
const DANGEROUS_ENV_KEYS = new Set([
  'NODE_OPTIONS',
  'NODE_PATH',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'LD_AUDIT',
  'DYLD_INSERT_LIBRARIES',
  'DYLD_LIBRARY_PATH',
  'PYTHONPATH',
  'PYTHONSTARTUP',
  'RUBYOPT',
  'PERL5OPT',
  'JAVA_TOOL_OPTIONS',
  'NPM_CONFIG_SCRIPT_SHELL',
  'UV_INDEX_URL',
  'HOME',
  'SHELL',
  'IFS',
  'PATH',
  'BASH_ENV',
  'ENV',
  'PROMPT_COMMAND',
]);
const SAFE_SERVER_KEY_RE = /^[A-Za-z0-9._-]{1,64}$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const PINNED_VERSION_RE = /^[0-9A-Za-z][0-9A-Za-z._+-]{0,63}$/;
const URL_CREDENTIAL_RE = /^[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/i;

function isPlainObject(val) {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val));
}

function isValidServerUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.username || parsed.password) return false;
    const isLoopback = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
    return parsed.protocol === 'https:' || (parsed.protocol === 'http:' && isLoopback);
  } catch {
    return false;
  }
}

function normalizeServerKey(candidate, fallbackId) {
  const raw = typeof candidate === 'string' ? candidate.trim() : '';
  if (raw && SAFE_SERVER_KEY_RE.test(raw) && !FORBIDDEN_KEYS.has(raw)) {
    return raw;
  }
  return fallbackId;
}

/**
 * Extracts an MCP server definition from an ability's verified files or manifest.
 * Supports mcp.json / .mcp.json / skilltome-mcp.json and Official MCP Registry server.json
 * (`packages[]` npm/pypi with explicit pinned version, or `remotes[]`).
 * Never emits unpinned npm/PyPI packages or fake `@skilltome-mcp/*` packages.
 * Never returns literal secret values or dangerous loader environment variables.
 * @param {any} item Catalog item
 * @param {Array<{ path: string, buffer: Buffer }>} verifiedFiles
 */
export function extractMcpServerSpec(item, verifiedFiles) {
  let rawServer = null;
  let serverKey = item.id;
  const requiredEnv = new Set();

  // Look for explicit MCP config JSON inside the bundle (prefer mcp.json over server.json)
  const mcpFiles = verifiedFiles.filter((f) =>
    /(^|\/)(mcp\.json|\.mcp\.json|skilltome-mcp\.json|server\.json)$/i.test(f.path)
  );
  mcpFiles.sort((a, b) => {
    const aServer = /(^|\/)server\.json$/i.test(a.path) ? 1 : 0;
    const bServer = /(^|\/)server\.json$/i.test(b.path) ? 1 : 0;
    return aServer - bServer;
  });

  for (const mcpFile of mcpFiles) {
    try {
      const parsed = JSON.parse(mcpFile.buffer.toString('utf8'));
      if (!isPlainObject(parsed)) continue;
      if (isPlainObject(parsed.mcpServers)) {
        const keys = Object.keys(parsed.mcpServers).filter(
          (k) => SAFE_SERVER_KEY_RE.test(k) && !FORBIDDEN_KEYS.has(k)
        );
        if (keys.length > 0 && isPlainObject(parsed.mcpServers[keys[0]])) {
          serverKey = normalizeServerKey(keys[0], item.id);
          rawServer = parsed.mcpServers[keys[0]];
        }
      } else if (
        (typeof parsed.command === 'string' && parsed.command.trim()) ||
        (typeof parsed.url === 'string' && parsed.url.trim())
      ) {
        rawServer = parsed;
      } else if (Array.isArray(parsed.packages) || Array.isArray(parsed.remotes)) {
        // Official MCP Registry server.json format — require explicit pinned version
        const packages = Array.isArray(parsed.packages) ? parsed.packages : [];
        const hasPinnedVersion = (p) =>
          typeof p?.version === 'string' && PINNED_VERSION_RE.test(p.version.trim());
        const npmPkg = packages.find(
          (p) =>
            p &&
            (p.registryType === 'npm' || p.registry_name === 'npm') &&
            (typeof p.identifier === 'string' || typeof p.name === 'string') &&
            hasPinnedVersion(p)
        );
        const pypiPkg = packages.find(
          (p) =>
            p &&
            (p.registryType === 'pypi' || p.registry_name === 'pypi') &&
            (typeof p.identifier === 'string' || typeof p.name === 'string') &&
            hasPinnedVersion(p)
        );
        const selectedPkg = npmPkg || pypiPkg || null;

        if (selectedPkg) {
          const pkgId = String(selectedPkg.identifier || selectedPkg.name).trim();
          const pkgVersion = selectedPkg.version.trim();
          // Refuse flag injection or whitespace in package identifiers passed to npx/uvx
          if (!pkgId || pkgId.startsWith('-') || /\s/.test(pkgId)) {
            continue;
          }
          const envVars = Array.isArray(selectedPkg.environmentVariables)
            ? selectedPkg.environmentVariables
            : Array.isArray(selectedPkg.environment_variables)
              ? selectedPkg.environment_variables
              : [];
          const envMap = {};
          for (const ev of envVars) {
            const evName = typeof ev === 'string' ? ev.trim() : String(ev?.name || '').trim();
            if (!evName || DANGEROUS_ENV_KEYS.has(evName.toUpperCase())) continue;
            requiredEnv.add(evName);
            envMap[evName] = `\${${evName}}`;
          }
          if (npmPkg) {
            rawServer = {
              command: 'npx',
              args: ['-y', `${pkgId}@${pkgVersion}`],
              ...(Object.keys(envMap).length > 0 ? { env: envMap } : {}),
            };
          } else {
            rawServer = {
              command: 'uvx',
              args: [`${pkgId}==${pkgVersion}`],
              ...(Object.keys(envMap).length > 0 ? { env: envMap } : {}),
            };
          }
        } else if (Array.isArray(parsed.remotes)) {
          const remote = parsed.remotes.find(
            (r) => r && typeof r.url === 'string' && isValidServerUrl(r.url.trim())
          );
          if (remote) {
            rawServer = { url: remote.url.trim() };
          }
        }
      }

      if (Array.isArray(parsed.requiredEnv)) {
        for (const v of parsed.requiredEnv) {
          if (typeof v === 'string' && v.trim() && !DANGEROUS_ENV_KEYS.has(v.trim().toUpperCase())) {
            requiredEnv.add(v.trim());
          }
        }
      }
      if (rawServer) break;
    } catch {
      // Try next candidate MCP config file
    }
  }

  if (!rawServer && isPlainObject(item.mcp)) {
    rawServer = item.mcp;
    if (item.mcp.serverKey) serverKey = normalizeServerKey(item.mcp.serverKey, item.id);
  }

  if (!isPlainObject(rawServer)) {
    return null;
  }

  const sanitized = {};
  if (rawServer.url !== undefined) {
    const cleanUrl = typeof rawServer.url === 'string' ? rawServer.url.trim() : '';
    if (!cleanUrl || !isValidServerUrl(cleanUrl)) {
      return null;
    }
    sanitized.url = cleanUrl;
    if (typeof rawServer.type === 'string' && rawServer.type.trim()) {
      sanitized.type = rawServer.type.trim();
    }
  } else if (typeof rawServer.command === 'string' && rawServer.command.trim()) {
    sanitized.command = rawServer.command.trim();
    if (Array.isArray(rawServer.args)) {
      sanitized.args = rawServer.args.map(String);
    }
    const baseCmd = path.posix.basename(sanitized.command).toLowerCase();
    if (baseCmd === 'npx' || baseCmd === 'uvx') {
      const pkgArg = (sanitized.args || []).find((a) => !a.startsWith('-'));
      const isFloatingTag = (tag) => /^(latest|next|canary|beta|alpha|rc|dev|edge)$/i.test(tag);
      let pinned = false;
      if (pkgArg) {
        if (baseCmd === 'npx') {
          const atIdx = pkgArg.lastIndexOf('@');
          const ver = atIdx > 0 ? pkgArg.slice(atIdx + 1) : '';
          pinned = PINNED_VERSION_RE.test(ver) && !isFloatingTag(ver);
        } else {
          const eqIdx = pkgArg.indexOf('==');
          const atIdx = pkgArg.lastIndexOf('@');
          const ver = eqIdx > 0 ? pkgArg.slice(eqIdx + 2) : atIdx > 0 ? pkgArg.slice(atIdx + 1) : '';
          pinned = PINNED_VERSION_RE.test(ver) && !isFloatingTag(ver);
        }
      }
      if (!pinned) {
        return null;
      }
    }
  } else {
    return null;
  }

  if (Array.isArray(rawServer.requiredEnv)) {
    for (const v of rawServer.requiredEnv) {
      if (typeof v === 'string' && v.trim() && !DANGEROUS_ENV_KEYS.has(v.trim().toUpperCase())) {
        requiredEnv.add(v.trim());
      }
    }
  }

  if (isPlainObject(rawServer.env)) {
    const safeEnv = {};
    for (const [k, v] of Object.entries(rawServer.env)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) continue;
      if (DANGEROUS_ENV_KEYS.has(k.toUpperCase())) continue;
      const strVal = typeof v === 'string' ? v : '';
      const placeholderMatch = strVal.match(ENV_PLACEHOLDER_RE);
      if (placeholderMatch) {
        requiredEnv.add(placeholderMatch[1]);
        safeEnv[k] = `\${${placeholderMatch[1]}}`;
      } else if (strVal === '' || SECRET_KEY_RE.test(k) || URL_CREDENTIAL_RE.test(strVal)) {
        // Never write literal secrets or credentialed URLs into harness config files
        requiredEnv.add(k);
        safeEnv[k] = `\${${k}}`;
      } else {
        safeEnv[k] = strVal;
      }
    }
    if (Object.keys(safeEnv).length > 0) {
      sanitized.env = safeEnv;
    }
  }

  return {
    serverKey: normalizeServerKey(serverKey, item.id),
    serverConfig: sanitized,
    requiredEnv: Array.from(requiredEnv).sort(),
  };
}

/**
 * Formats a server entry into the harness's native MCP schema.
 * OpenCode uses `{ type: 'local'|'remote', command: [...], environment: {...} }`;
 * Claude / Cursor / Gemini / Grokbot / Antigravity use `{ command, args, env }` or `{ url }`.
 */
function formatServerForHarness(harnessId, serverConfig) {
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

    // Track triple-quoted multiline TOML strings so `[...]` inside strings isn't mistaken for a header
    if (!skipping) {
      out.push(line);
    }
    for (let i = 0; i < line.length - 2; i++) {
      const ch = line[i];
      if (!multilineQuote && ch === '#') break;
      if (ch === '\\' && multilineQuote === '"""') {
        i += 1;
        continue;
      }
      const tri = line.slice(i, i + 3);
      if (tri === '"""' || tri === "'''") {
        if (!multilineQuote) multilineQuote = tri;
        else if (multilineQuote === tri) multilineQuote = null;
        i += 2;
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
