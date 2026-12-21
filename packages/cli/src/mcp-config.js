import fs from 'node:fs';
import path from 'node:path';
import { HARNESSES, getHarnessMcpConfigRelPath } from './harnesses.js';

const ENV_PLACEHOLDER_RE = /^\$\{([A-Z0-9_]+)\}$/;
const SECRET_KEY_RE = /(KEY|TOKEN|SECRET|PASSWORD|PASS|AUTH|API_KEY)/i;

/**
 * Extracts an MCP server definition from an ability's verified files or manifest.
 * Supports mcp.json / .mcp.json / skilltome-mcp.json and Official MCP Registry server.json
 * (`packages[]` npm/pypi or `remotes[]`). Returns `null` when no machine-readable launch
 * spec exists (never fabricates fake `@skilltome-mcp/*` packages).
 * Never returns literal secret values; replaces any sensitive env values with `${VAR_NAME}` placeholders.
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
      if (parsed.mcpServers && typeof parsed.mcpServers === 'object') {
        const keys = Object.keys(parsed.mcpServers);
        if (keys.length > 0) {
          serverKey = keys[0];
          rawServer = parsed.mcpServers[serverKey];
        }
      } else if (parsed.command || parsed.url) {
        rawServer = parsed;
      } else if (Array.isArray(parsed.packages) || Array.isArray(parsed.remotes)) {
        // Official MCP Registry server.json format
        const packages = Array.isArray(parsed.packages) ? parsed.packages : [];
        const npmPkg = packages.find(
          (p) =>
            p &&
            (p.registryType === 'npm' || p.registry_name === 'npm') &&
            (typeof p.identifier === 'string' || typeof p.name === 'string')
        );
        const pypiPkg = packages.find(
          (p) =>
            p &&
            (p.registryType === 'pypi' || p.registry_name === 'pypi') &&
            (typeof p.identifier === 'string' || typeof p.name === 'string')
        );
        const selectedPkg = npmPkg || pypiPkg || null;

        if (selectedPkg) {
          const pkgId = String(selectedPkg.identifier || selectedPkg.name).trim();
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
            if (!evName) continue;
            requiredEnv.add(evName);
            envMap[evName] = `\${${evName}}`;
          }
          if (npmPkg) {
            rawServer = {
              command: 'npx',
              args: ['-y', pkgId],
              ...(Object.keys(envMap).length > 0 ? { env: envMap } : {}),
            };
          } else {
            rawServer = {
              command: 'uvx',
              args: [pkgId],
              ...(Object.keys(envMap).length > 0 ? { env: envMap } : {}),
            };
          }
        } else if (Array.isArray(parsed.remotes)) {
          const remote = parsed.remotes.find((r) => r && typeof r.url === 'string' && r.url.trim());
          if (remote) {
            rawServer = { url: remote.url.trim() };
          }
        }
      }

      if (Array.isArray(parsed.requiredEnv)) {
        for (const v of parsed.requiredEnv) {
          if (typeof v === 'string' && v.trim()) requiredEnv.add(v.trim());
        }
      }
      if (rawServer) break;
    } catch {
      // Try next candidate MCP config file
    }
  }

  if (!rawServer && item.mcp && typeof item.mcp === 'object') {
    rawServer = item.mcp;
    if (item.mcp.serverKey) serverKey = item.mcp.serverKey;
  }

  if (!rawServer) {
    return null;
  }

  const sanitized = {};
  if (rawServer.url) {
    sanitized.url = String(rawServer.url);
    if (rawServer.type) sanitized.type = String(rawServer.type);
  } else {
    sanitized.command = String(rawServer.command || 'npx');
    if (Array.isArray(rawServer.args)) {
      sanitized.args = rawServer.args.map(String);
    }
  }

  if (Array.isArray(rawServer.requiredEnv)) {
    for (const v of rawServer.requiredEnv) {
      if (typeof v === 'string' && v.trim()) requiredEnv.add(v.trim());
    }
  }

  if (rawServer.env && typeof rawServer.env === 'object') {
    const safeEnv = {};
    for (const [k, v] of Object.entries(rawServer.env)) {
      const strVal = typeof v === 'string' ? v : '';
      const placeholderMatch = strVal.match(ENV_PLACEHOLDER_RE);
      if (placeholderMatch) {
        requiredEnv.add(placeholderMatch[1]);
        safeEnv[k] = `\${${placeholderMatch[1]}}`;
      } else if (strVal === '' || SECRET_KEY_RE.test(k)) {
        // Never write literal secrets into harness config files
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
    serverKey,
    serverConfig: sanitized,
    requiredEnv: Array.from(requiredEnv).sort(),
  };
}

/**
 * Formats a server entry into the harness's native MCP schema.
 * OpenCode uses `{ type: 'local'|'remote', command: [...], environment: {...} }`;
 * Claude / Cursor / Codex / Gemini / Grokbot use `{ command, args, env }` or `{ url }`.
 * @param {string} harnessId
 * @param {Record<string, any>} serverConfig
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

  // Standard MCP JSON format (Claude, Cursor, Codex, Gemini, Grokbot)
  const copy = { ...serverConfig };
  if (copy.env) copy.env = { ...copy.env };
  if (copy.args) copy.args = [...copy.args];
  return copy;
}

/**
 * Non-destructively merges an MCP server entry into a harness's JSON config file.
 * Preserves ALL existing user keys and other MCP server entries untouched.
 * When `dryRun` is true, computes the merged preview without touching disk.
 *
 * @param {{
 *   scopeRoot: string,
 *   scope: 'project' | 'user',
 *   harnessId: string,
 *   serverKey: string,
 *   serverConfig: Record<string, any>,
 *   dryRun?: boolean,
 * }} params
 */
export function mergeHarnessMcpConfig({
  scopeRoot,
  scope,
  harnessId,
  serverKey,
  serverConfig,
  dryRun = false,
}) {
  const harness = HARNESSES[harnessId];
  const relConfigPath = getHarnessMcpConfigRelPath(harnessId, scope);
  const absConfigPath = path.join(path.resolve(scopeRoot), relConfigPath);
  const rootKey = harness.mcpRootKey;

  let existing = {};
  let existed = false;
  if (fs.existsSync(absConfigPath)) {
    existed = true;
    const raw = fs.readFileSync(absConfigPath, 'utf8').trim();
    if (raw.length > 0) {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error(`Existing MCP config at ${relConfigPath} is not a JSON object.`);
      }
      existing = parsed;
    }
  }

  const existingServers =
    existing[rootKey] && typeof existing[rootKey] === 'object' && !Array.isArray(existing[rootKey])
      ? existing[rootKey]
      : {};

  const formattedEntry = formatServerForHarness(harnessId, serverConfig);
  const merged = {
    ...existing,
    [rootKey]: {
      ...existingServers,
      [serverKey]: formattedEntry,
    },
  };

  if (!dryRun) {
    fs.mkdirSync(path.dirname(absConfigPath), { recursive: true });
    fs.writeFileSync(absConfigPath, JSON.stringify(merged, null, 2) + '\n', 'utf8');
  }

  return {
    harnessId,
    relConfigPath,
    absConfigPath,
    rootKey,
    serverKey,
    existed,
    dryRun,
    entry: formattedEntry,
    previewJson: JSON.stringify(merged, null, 2),
  };
}

/**
 * Removes a single managed MCP server entry from a harness config file while
 * preserving ALL other user keys and other MCP servers untouched.
 *
 * @param {{
 *   scopeRoot: string,
 *   relConfigPath: string,
 *   harnessId: string,
 *   serverKey: string,
 * }} params
 */
export function removeHarnessMcpConfig({ scopeRoot, relConfigPath, harnessId, serverKey }) {
  const absConfigPath = path.join(path.resolve(scopeRoot), relConfigPath);
  if (!fs.existsSync(absConfigPath)) {
    return { removed: false, relConfigPath };
  }

  const raw = fs.readFileSync(absConfigPath, 'utf8').trim();
  if (!raw) return { removed: false, relConfigPath };

  const parsed = JSON.parse(raw);
  const rootKey = HARNESSES[harnessId]?.mcpRootKey || 'mcpServers';
  if (!parsed[rootKey] || !Object.prototype.hasOwnProperty.call(parsed[rootKey], serverKey)) {
    return { removed: false, relConfigPath };
  }

  const nextServers = { ...parsed[rootKey] };
  delete nextServers[serverKey];

  const nextConfig = {
    ...parsed,
    [rootKey]: nextServers,
  };

  fs.writeFileSync(absConfigPath, JSON.stringify(nextConfig, null, 2) + '\n', 'utf8');
  return { removed: true, relConfigPath };
}
