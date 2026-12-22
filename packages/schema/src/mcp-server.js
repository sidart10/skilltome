/**
 * Pure-JS Official MCP Registry `server.json` (2025-12-11) validator and
 * hardened MCP server spec extractor.
 *
 * Browser-safe module: zero `node:*` imports (bundled by Vite/Astro and
 * vendored into standalone unscoped `skilltome` CLI).
 */
import { parseSafeHttpsUrl } from './validator.js';

export const SERVER_JSON_REGISTRY_TYPES = Object.freeze([
  'npm',
  'pypi',
  'oci',
  'nuget',
  'mcpb',
]);

export const EXEC_FILE_RE =
  /(?:\.(?:sh|bash|zsh|py|js|mjs|cjs|ts|mts|cts|jsx|tsx|ps1|rb|bat|cmd|php|pl|go|rs)|(?:^|\/)(?:Makefile|Dockerfile))$/i;

export const QUERY_SECRET_RE =
  /[?&](?:token|api[_-]?key|key|secret|password|auth|access_token)=/i;

export const DANGEROUS_ENV_KEYS = new Set([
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
  'NPM_CONFIG_REGISTRY',
  'PIP_INDEX_URL',
  'PIP_EXTRA_INDEX_URL',
  'UV_INDEX_URL',
  'UV_EXTRA_INDEX_URL',
  'SSL_CERT_FILE',
  'NODE_EXTRA_CA_CERTS',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'GIT_SSH_COMMAND',
  'HOME',
  'SHELL',
  'IFS',
  'PATH',
  'BASH_ENV',
  'ENV',
  'PROMPT_COMMAND',
]);

const ENV_PLACEHOLDER_RE = /^\$\{([A-Z0-9_]+)\}$/;
const HEADER_PLACEHOLDER_RE =
  /^(?:(?:Bearer|Basic)\s+)?(?:\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\{([A-Za-z_][A-Za-z0-9_]*)\})$/i;
const SECRET_KEY_RE =
  /(KEY|TOKEN|SECRET|PASSWORD|PASS|AUTH|API_KEY|DATABASE_URL|POSTGRES_URL|MYSQL_URL|REDIS_URL|MONGO|CONNECTION_STRING|CREDENTIAL|PAT|BEARER|COOKIE|PRIVATE|CERT|PEM|DSN|WEBHOOK)/i;
const SECRET_VALUE_RE =
  /^(?:Bearer\s+)?(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|glpat-[A-Za-z0-9_-]{16,}|sbp_[A-Za-z0-9]{20,})$/i;
const SAFE_SERVER_KEY_RE = /^[A-Za-z0-9._-]{1,64}$/;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const URL_CREDENTIAL_RE = /^[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/i;
const REVERSE_DNS_NAMESPACE_RE =
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+\/[a-z0-9._-]+$/i;
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const NPM_PKG_NAME_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const PYPI_PKG_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const OCI_PKG_NAME_RE = /^[a-z0-9][a-z0-9._/-]*[a-z0-9]$/i;
const SERVER_JSON_SCHEMA_2025_12_11_RE =
  /^https:\/\/static\.modelcontextprotocol\.io\/schemas\/2025-12-11\/server\.schema\.json$/;

const DANGEROUS_RUNNER_FLAGS = new Set([
  '--from',
  '--package',
  '-p',
  '--index-url',
  '--extra-index-url',
  '--registry',
  '--with',
  '--find-links',
  '--no-verify',
  '--call',
  '-c',
]);

const DISALLOWED_UNPINNED_LAUNCHERS = new Set([
  'bunx',
  'pnpx',
  'pipx',
  'sh',
  'bash',
  'zsh',
  'cmd',
  'powershell',
  'pwsh',
]);

const FLOATING_VERSION_TAGS = new Set([
  'latest',
  'next',
  'canary',
  'beta',
  'alpha',
  'rc',
  'dev',
  'edge',
  'main',
  'master',
  'head',
  'release',
  'nightly',
  'stable',
  'trunk',
  'current',
]);

const STRICT_SEMVER_RE =
  /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const STRICT_PEP440_RE =
  /^(?:\d+!)?\d+\.\d+(?:\.\d+)*(?:(?:a|b|rc)\d+)?(?:\.post\d+)?(?:\.dev\d+)?$/;

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

function isPlainObject(val) {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val));
}

function pureBasename(rawPath) {
  return String(rawPath ?? '')
    .replace(/\\/g, '/')
    .split('/')
    .pop()
    .toLowerCase();
}

function decodeFileText(file) {
  if (typeof file?.text === 'string') return file.text;
  if (file?.buffer instanceof Uint8Array) return utf8Decoder.decode(file.buffer);
  if (typeof file?.content === 'string') return file.content;
  if (file?.content instanceof Uint8Array) return utf8Decoder.decode(file.content);
  return '';
}

function normalizeServerKey(candidate, fallbackId) {
  const raw = typeof candidate === 'string' ? candidate.trim() : '';
  if (raw && SAFE_SERVER_KEY_RE.test(raw) && !FORBIDDEN_KEYS.has(raw)) {
    return raw;
  }
  return fallbackId;
}

function isValidPackageIdentifier(identifier, registryType) {
  if (typeof identifier !== 'string') return false;
  const trimmed = identifier.trim();
  if (!trimmed || trimmed.startsWith('-') || /\s/.test(trimmed) || trimmed.includes('://') || trimmed.includes('#')) {
    return false;
  }
  const rt = String(registryType ?? '').toLowerCase();
  if (rt === 'npm') return NPM_PKG_NAME_RE.test(trimmed);
  if (rt === 'pypi') return PYPI_PKG_NAME_RE.test(trimmed);
  if (rt === 'oci') return OCI_PKG_NAME_RE.test(trimmed);
  return /^[A-Za-z0-9@][A-Za-z0-9._/-]*$/.test(trimmed);
}

function isValidServerUrl(rawUrl, { allowLoopback = true } = {}) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  const trimmed = rawUrl.trim();
  if (QUERY_SECRET_RE.test(trimmed)) return false;
  if (parseSafeHttpsUrl(trimmed, { allowLoopback: false })) return true;
  if (!allowLoopback) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) return false;
    const isLoopback =
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === '[::1]';
    return parsed.protocol === 'http:' && isLoopback;
  } catch {
    return false;
  }
}

/**
 * Validates that a package/server version string is strictly pinned (exact SemVer
 * or exact PEP 440 for PyPI), rejecting ranges, wildcards, floating tags, and branch names.
 * @param {unknown} version
 * @param {string} [registryType]
 */
export function isStrictPinnedVersion(version, registryType = 'npm') {
  if (typeof version !== 'string') return false;
  const trimmed = version.trim();
  if (!trimmed || /\s/.test(trimmed)) return false;
  if (FLOATING_VERSION_TAGS.has(trimmed.toLowerCase())) return false;
  if (/^[vV]/.test(trimmed)) return false;
  if (/[\^~*xX><=|]/.test(trimmed)) return false;
  if (String(registryType).toLowerCase() === 'pypi') {
    return STRICT_PEP440_RE.test(trimmed);
  }
  return STRICT_SEMVER_RE.test(trimmed);
}

/**
 * Validates an Official MCP Registry `server.json` document against the `2025-12-11` contract.
 * Enforces optional `$schema` version match, camelCase 2025-12-11 fields, reverse-DNS namespace,
 * exact version pinning, streamable-http remotes (no `sse`), HTTPS public URLs without query
 * secrets, safe env vars, valid package identifiers, and no literal secret headers.
 * @param {unknown} parsed
 */
export function validateServerJson(parsed) {
  const errors = [];
  const packages = [];
  const remotes = [];

  if (!isPlainObject(parsed)) {
    return { valid: false, errors: ['server.json must be a JSON object'], packages, remotes };
  }

  if (parsed.$schema !== undefined) {
    if (typeof parsed.$schema !== 'string' || !SERVER_JSON_SCHEMA_2025_12_11_RE.test(parsed.$schema.trim())) {
      errors.push(
        `server.json "$schema" must reference 2025-12-11 schema (got "${String(parsed.$schema)}")`
      );
    }
  }

  if (typeof parsed.name !== 'string' || !REVERSE_DNS_NAMESPACE_RE.test(parsed.name.trim())) {
    errors.push('server.json "name" must be a reverse-DNS identifier (e.g. "io.github.org/server")');
  }

  if (!isStrictPinnedVersion(parsed.version, 'npm')) {
    errors.push(
      `server.json "version" must be an exact pinned SemVer string (got "${String(parsed.version ?? '')}")`
    );
  }

  const rawPackages = Array.isArray(parsed.packages) ? parsed.packages : [];
  const rawRemotes = Array.isArray(parsed.remotes) ? parsed.remotes : [];

  if (parsed.packages !== undefined && !Array.isArray(parsed.packages)) {
    errors.push('server.json "packages" must be an array');
  }
  if (parsed.remotes !== undefined && !Array.isArray(parsed.remotes)) {
    errors.push('server.json "remotes" must be an array');
  }
  if (rawPackages.length === 0 && rawRemotes.length === 0) {
    errors.push('server.json must declare at least one entry in "packages" or "remotes"');
  }

  rawPackages.forEach((pkg, idx) => {
    if (!isPlainObject(pkg)) {
      errors.push(`server.json packages[${idx}] must be an object`);
      return;
    }
    if (pkg.registry_name !== undefined || pkg.environment_variables !== undefined) {
      errors.push(
        `server.json packages[${idx}] uses deprecated snake_case fields; use 2025-12-11 camelCase (registryType, environmentVariables)`
      );
    }
    const registryType = String(pkg.registryType ?? '').trim().toLowerCase();
    if (!SERVER_JSON_REGISTRY_TYPES.includes(registryType)) {
      errors.push(
        `server.json packages[${idx}].registryType must be one of: ${SERVER_JSON_REGISTRY_TYPES.join(', ')}`
      );
    }
    const identifier = String(pkg.identifier ?? pkg.name ?? '').trim();
    if (!isValidPackageIdentifier(identifier, registryType || 'npm')) {
      errors.push(
        `server.json packages[${idx}].identifier must be a valid package identifier (got "${identifier}")`
      );
    }
    const version = String(pkg.version ?? '').trim();
    if (!isStrictPinnedVersion(version, registryType || 'npm')) {
      errors.push(
        `server.json packages[${idx}].version must be strictly pinned (got "${version}")`
      );
    }
    if (pkg.transport !== undefined) {
      const transportType = String(pkg.transport?.type ?? '').trim().toLowerCase();
      if (!isPlainObject(pkg.transport) || !['stdio', 'streamable-http'].includes(transportType)) {
        errors.push(
          `server.json packages[${idx}].transport.type must be "stdio" or "streamable-http"`
        );
      }
    }
    const envVars = Array.isArray(pkg.environmentVariables) ? pkg.environmentVariables : [];
    const safeEnvNames = [];
    envVars.forEach((ev, eIdx) => {
      const evName = typeof ev === 'string' ? ev.trim() : String(ev?.name ?? '').trim();
      if (!evName || !ENV_NAME_RE.test(evName)) {
        errors.push(
          `server.json packages[${idx}].environmentVariables[${eIdx}] has invalid variable name "${evName}"`
        );
        return;
      }
      if (DANGEROUS_ENV_KEYS.has(evName.toUpperCase())) {
        errors.push(
          `server.json packages[${idx}].environmentVariables[${eIdx}] uses forbidden environment variable "${evName}"`
        );
        return;
      }
      safeEnvNames.push(evName);
    });
    packages.push({
      registryType,
      identifier,
      version,
      transportType: pkg.transport?.type ? String(pkg.transport.type).trim().toLowerCase() : null,
      environmentVariables: safeEnvNames,
    });
  });

  rawRemotes.forEach((remote, idx) => {
    if (!isPlainObject(remote)) {
      errors.push(`server.json remotes[${idx}] must be an object`);
      return;
    }
    const remoteType = String(remote.type ?? '').trim().toLowerCase();
    if (remoteType !== 'streamable-http') {
      errors.push(
        `server.json remotes[${idx}].type must be "streamable-http" (got "${remoteType || 'missing'}")`
      );
    }
    const rawUrl = typeof remote.url === 'string' ? remote.url.trim() : '';
    if (!rawUrl || !parseSafeHttpsUrl(rawUrl)) {
      errors.push(
        `server.json remotes[${idx}].url must be a public HTTPS URL without embedded credentials`
      );
    } else if (QUERY_SECRET_RE.test(rawUrl)) {
      errors.push(
        `server.json remotes[${idx}].url must not contain secret query parameters`
      );
    }
    const headers = Array.isArray(remote.headers) ? remote.headers : [];
    const safeHeaders = [];
    headers.forEach((hdr, hIdx) => {
      if (!isPlainObject(hdr) || typeof hdr.name !== 'string' || !hdr.name.trim()) {
        errors.push(`server.json remotes[${idx}].headers[${hIdx}] must have a valid header name`);
        return;
      }
      if (hdr.is_required !== undefined || hdr.is_secret !== undefined) {
        errors.push(
          `server.json remotes[${idx}].headers[${hIdx}] uses deprecated snake_case fields; use isRequired/isSecret`
        );
      }
      const hdrName = hdr.name.trim();
      const isSecret = hdr.isSecret === true || SECRET_KEY_RE.test(hdrName);
      if (hdr.value !== undefined && hdr.value !== null && String(hdr.value).trim() !== '') {
        const val = String(hdr.value).trim();
        const isPlaceholder = HEADER_PLACEHOLDER_RE.test(val);
        if ((isSecret || SECRET_VALUE_RE.test(val)) && !isPlaceholder) {
          errors.push(
            `server.json remotes[${idx}].headers[${hIdx}] ("${hdrName}") must not contain a literal secret value`
          );
        }
      }
      safeHeaders.push({
        name: hdrName,
        isRequired: Boolean(hdr.isRequired),
        isSecret,
      });
    });
    remotes.push({
      type: remoteType,
      url: rawUrl,
      headers: safeHeaders,
    });
  });

  return { valid: errors.length === 0, errors, packages, remotes };
}

function hasDangerousRunnerArgs(args) {
  for (const arg of args) {
    const clean = String(arg ?? '').trim();
    const flagName = clean.includes('=') ? clean.slice(0, clean.indexOf('=')) : clean;
    if (DANGEROUS_RUNNER_FLAGS.has(flagName)) {
      return true;
    }
  }
  return false;
}

function sanitizeRawServerSpec(rawServer, serverKey, fallbackId, requiredEnvSet) {
  if (!isPlainObject(rawServer)) return null;

  const sanitized = {};
  if (rawServer.url !== undefined) {
    const cleanUrl = typeof rawServer.url === 'string' ? rawServer.url.trim() : '';
    if (!cleanUrl || !isValidServerUrl(cleanUrl)) {
      return null;
    }
    sanitized.url = cleanUrl;
    if (typeof rawServer.type === 'string' && rawServer.type.trim()) {
      const t = rawServer.type.trim().toLowerCase();
      if (t === 'sse') return null;
      sanitized.type = rawServer.type.trim();
    }
  } else if (typeof rawServer.command === 'string' && rawServer.command.trim()) {
    sanitized.command = rawServer.command.trim();
    if (Array.isArray(rawServer.args)) {
      sanitized.args = rawServer.args.map(String);
    }
    const baseCmd = pureBasename(sanitized.command);
    if (DISALLOWED_UNPINNED_LAUNCHERS.has(baseCmd)) {
      return null;
    }
    if (baseCmd === 'npx' || baseCmd === 'uvx') {
      const args = sanitized.args || [];
      if (hasDangerousRunnerArgs(args)) {
        return null;
      }
      const pkgArg = args.find((a) => !a.startsWith('-'));
      let pinned = false;
      if (pkgArg && !pkgArg.includes('://') && !pkgArg.includes('#')) {
        if (baseCmd === 'npx') {
          const atIdx = pkgArg.lastIndexOf('@');
          const pkgName = atIdx > 0 ? pkgArg.slice(0, atIdx) : '';
          const ver = atIdx > 0 ? pkgArg.slice(atIdx + 1) : '';
          pinned = isValidPackageIdentifier(pkgName, 'npm') && isStrictPinnedVersion(ver, 'npm');
        } else {
          const eqIdx = pkgArg.indexOf('==');
          const atIdx = pkgArg.lastIndexOf('@');
          const splitIdx = eqIdx > 0 ? eqIdx : atIdx;
          const pkgName = splitIdx > 0 ? pkgArg.slice(0, splitIdx) : '';
          const ver = eqIdx > 0 ? pkgArg.slice(eqIdx + 2) : atIdx > 0 ? pkgArg.slice(atIdx + 1) : '';
          pinned = isValidPackageIdentifier(pkgName, 'pypi') && isStrictPinnedVersion(ver, 'pypi');
        }
      }
      if (!pinned) {
        return null;
      }
    }
  } else {
    return null;
  }

  const candidateRequiredEnv = new Set(requiredEnvSet);
  if (Array.isArray(rawServer.requiredEnv)) {
    for (const v of rawServer.requiredEnv) {
      const name = typeof v === 'string' ? v.trim() : '';
      if (name && ENV_NAME_RE.test(name) && !DANGEROUS_ENV_KEYS.has(name.toUpperCase())) {
        candidateRequiredEnv.add(name);
      }
    }
  }

  if (isPlainObject(rawServer.env)) {
    const safeEnv = {};
    for (const [k, v] of Object.entries(rawServer.env)) {
      if (!ENV_NAME_RE.test(k)) continue;
      if (DANGEROUS_ENV_KEYS.has(k.toUpperCase())) continue;
      const strVal = typeof v === 'string' ? v : '';
      const placeholderMatch = strVal.match(ENV_PLACEHOLDER_RE);
      if (placeholderMatch) {
        candidateRequiredEnv.add(placeholderMatch[1]);
        safeEnv[k] = `\${${placeholderMatch[1]}}`;
      } else if (
        strVal === '' ||
        SECRET_KEY_RE.test(k) ||
        URL_CREDENTIAL_RE.test(strVal) ||
        SECRET_VALUE_RE.test(strVal)
      ) {
        candidateRequiredEnv.add(k);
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
    serverKey: normalizeServerKey(serverKey, fallbackId),
    serverConfig: sanitized,
    requiredEnv: Array.from(candidateRequiredEnv).sort(),
  };
}

function mcpFileSortPriority(filePath) {
  const base = pureBasename(filePath);
  if (base === 'server.json') return 0;
  if (base === 'skilltome-mcp.json') return 1;
  if (base === 'mcp.json') return 2;
  if (base === '.mcp.json') return 3;
  return 9;
}

/**
 * Extracts a validated, version-pinned MCP server definition from an ability's
 * verified files or manifest. Prefers `server.json` over `.mcp.json`/`mcp.json`
 * and validates each candidate before selecting so an unpinned `.mcp.json` never
 * shadows a properly pinned `server.json`.
 *
 * Accepts files with `{ path, text }` or `{ path, buffer }`.
 * Never emits unpinned npm/PyPI packages, literal secret values, or dangerous loader env vars.
 * @param {any} item Catalog item or manifest
 * @param {Array<{ path: string, text?: string, buffer?: Uint8Array }>} [verifiedFiles]
 */
export function extractMcpServerSpec(item, verifiedFiles = []) {
  if (item?.source?.kind === 'remote-mcp') {
    const remoteUrl = typeof item.source.remoteUrl === 'string' ? item.source.remoteUrl.trim() : '';
    if (parseSafeHttpsUrl(remoteUrl) && !QUERY_SECRET_RE.test(remoteUrl)) {
      return {
        serverKey: normalizeServerKey(item.id, item.id),
        serverConfig: {
          url: remoteUrl,
          type: 'streamable-http',
        },
        requiredEnv: [],
      };
    }
    return null;
  }

  const files = Array.isArray(verifiedFiles) ? verifiedFiles : [];
  const mcpFiles = files
    .filter((f) => /(^|\/)(mcp\.json|\.mcp\.json|skilltome-mcp\.json|server\.json)$/i.test(f.path))
    .sort((a, b) => {
      const diff = mcpFileSortPriority(a.path) - mcpFileSortPriority(b.path);
      if (diff !== 0) return diff;
      return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
    });

  for (const mcpFile of mcpFiles) {
    try {
      const parsed = JSON.parse(decodeFileText(mcpFile));
      if (!isPlainObject(parsed)) continue;

      const isServerJson = pureBasename(mcpFile.path) === 'server.json';
      const requiredEnv = new Set();
      let rawServer = null;
      let serverKey = item.id;

      if (Array.isArray(parsed.requiredEnv)) {
        for (const v of parsed.requiredEnv) {
          const name = typeof v === 'string' ? v.trim() : '';
          if (name && ENV_NAME_RE.test(name) && !DANGEROUS_ENV_KEYS.has(name.toUpperCase())) {
            requiredEnv.add(name);
          }
        }
      }

      if (isPlainObject(parsed.mcpServers)) {
        const keys = Object.keys(parsed.mcpServers).filter(
          (k) => SAFE_SERVER_KEY_RE.test(k) && !FORBIDDEN_KEYS.has(k)
        );
        for (const key of keys) {
          const candidateRaw = parsed.mcpServers[key];
          if (!isPlainObject(candidateRaw)) continue;
          const result = sanitizeRawServerSpec(candidateRaw, key, item.id, requiredEnv);
          if (result) return result;
        }
        continue;
      }

      if (
        (typeof parsed.command === 'string' && parsed.command.trim()) ||
        (typeof parsed.url === 'string' && parsed.url.trim())
      ) {
        rawServer = parsed;
      } else if (Array.isArray(parsed.packages) || Array.isArray(parsed.remotes)) {
        const packages = Array.isArray(parsed.packages) ? parsed.packages : [];
        const npmPkg = packages.find(
          (p) =>
            p &&
            (p.registryType === 'npm' || p.registry_name === 'npm') &&
            isValidPackageIdentifier(p.identifier ?? p.name, 'npm') &&
            isStrictPinnedVersion(p.version, 'npm')
        );
        const pypiPkg = packages.find(
          (p) =>
            p &&
            (p.registryType === 'pypi' || p.registry_name === 'pypi') &&
            isValidPackageIdentifier(p.identifier ?? p.name, 'pypi') &&
            isStrictPinnedVersion(p.version, 'pypi')
        );
        const selectedPkg = npmPkg || pypiPkg || null;

        if (selectedPkg) {
          const pkgId = String(selectedPkg.identifier || selectedPkg.name).trim();
          const pkgVersion = selectedPkg.version.trim();
          const envVars = Array.isArray(selectedPkg.environmentVariables)
            ? selectedPkg.environmentVariables
            : Array.isArray(selectedPkg.environment_variables)
              ? selectedPkg.environment_variables
              : [];
          const envMap = {};
          for (const ev of envVars) {
            const evName = typeof ev === 'string' ? ev.trim() : String(ev?.name || '').trim();
            if (!evName || !ENV_NAME_RE.test(evName) || DANGEROUS_ENV_KEYS.has(evName.toUpperCase())) {
              continue;
            }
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
          const remote = parsed.remotes.find((r) => {
            if (!r || typeof r.url !== 'string') return false;
            const rType = r.type !== undefined ? String(r.type).trim().toLowerCase() : '';
            if (rType && rType !== 'streamable-http') return false;
            return isValidServerUrl(r.url.trim(), { allowLoopback: !isServerJson });
          });
          if (remote) {
            rawServer = { url: remote.url.trim() };
            if (typeof remote.type === 'string' && remote.type.trim()) {
              rawServer.type = remote.type.trim().toLowerCase();
            }
            if (Array.isArray(remote.headers)) {
              for (const hdr of remote.headers) {
                const hdrName = String(hdr?.name || '').trim();
                if (!hdrName) continue;
                const isReqOrSec =
                  hdr?.isRequired === true ||
                  hdr?.is_required === true ||
                  hdr?.isSecret === true ||
                  hdr?.is_secret === true;
                if (isReqOrSec) {
                  const envKey = hdrName.toUpperCase().replace(/[^A-Z0-9_]/g, '_');
                  if (ENV_NAME_RE.test(envKey) && !DANGEROUS_ENV_KEYS.has(envKey)) {
                    requiredEnv.add(envKey);
                  }
                }
              }
            }
          }
        }
      }

      if (rawServer) {
        const result = sanitizeRawServerSpec(rawServer, serverKey, item.id, requiredEnv);
        if (result) return result;
      }
    } catch {
      // Try next candidate MCP config file
    }
  }

  if (isPlainObject(item?.mcp)) {
    const serverKey = item.mcp.serverKey ? normalizeServerKey(item.mcp.serverKey, item.id) : item.id;
    const result = sanitizeRawServerSpec(item.mcp, serverKey, item.id, new Set());
    if (result) return result;
  }

  return null;
}
