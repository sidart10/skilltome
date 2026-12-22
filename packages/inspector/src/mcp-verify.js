import dns from 'node:dns/promises';
import net from 'node:net';
import {
  QUERY_SECRET_RE,
  REMOTE_MCP_AUTH_MODES,
  isAllowedLicense,
  isRestrictedLicenseText,
  isStrictPinnedVersion,
  namespaceMatchesHostname,
  normalizeGitHubRepo,
  parseSafeHttpsUrl,
} from '@skilltome/schema';

const MCP_PROTOCOL_VERSION = '2025-11-25';

/**
 * Returns true if an IPv4 or IPv6 address belongs to a private, loopback,
 * link-local, CGNAT, multicast, or unspecified range.
 * @param {string} rawIp
 */
export function isPrivateOrReservedIp(rawIp) {
  const ip = String(rawIp ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  const version = net.isIP(ip);
  if (version === 4) {
    const octets = ip.split('.').map((n) => Number.parseInt(n, 10));
    const [a, b] = octets;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a >= 224) return true;
    return false;
  }
  if (version === 6) {
    if (ip === '::' || ip === '::1') return true;
    if (ip.startsWith('::ffff:')) {
      const mapped = ip.slice(7);
      if (net.isIP(mapped) === 4) return isPrivateOrReservedIp(mapped);
      return true;
    }
    if (/^f[cd][0-9a-f]{2}:/.test(ip)) return true; // ULA fc00::/7
    if (/^fe[89ab][0-9a-f]:/.test(ip)) return true; // link-local fe80::/10
    if (/^ff/.test(ip)) return true; // multicast ff00::/8
    return false;
  }
  return true;
}

async function defaultResolveHost(hostname) {
  const records = await dns.lookup(hostname, { all: true, verbatim: true });
  return records.map((r) => r.address);
}

function extractPyPiRepos(info) {
  const candidates = [];
  if (info?.project_urls && typeof info.project_urls === 'object') {
    for (const val of Object.values(info.project_urls)) {
      const repo = normalizeGitHubRepo(val);
      if (repo) candidates.push(repo);
    }
  }
  for (const field of [info?.home_page, info?.download_url]) {
    const repo = normalizeGitHubRepo(field);
    if (repo) candidates.push(repo);
  }
  return Array.from(new Set(candidates));
}

function isSimpleSpdxPermissive(raw) {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (isRestrictedLicenseText(trimmed)) return false;
  return isAllowedLicense(trimmed);
}

/**
 * Verifies an npm or PyPI MCP package version exists and binds back to `expectedRepo`
 * (and `serverJsonName` when `mcpName` is declared on npm).
 */
export async function verifyMcpPackageRegistry(
  pkg,
  {
    expectedRepo = null,
    serverJsonName = null,
    allowUnboundRepo = false,
    fetchImpl = globalThis.fetch,
    timeoutMs = 15_000,
  } = {}
) {
  const errors = [];
  const registryType = String(pkg?.registryType ?? '').trim().toLowerCase();
  const identifier = String(pkg?.identifier ?? '').trim();
  const version = String(pkg?.version ?? '').trim();
  const normExpectedRepo = expectedRepo ? normalizeGitHubRepo(expectedRepo) : null;

  if (!normExpectedRepo && !allowUnboundRepo) {
    errors.push('expectedRepo is required for MCP package registry binding verification');
  }

  if (!['npm', 'pypi'].includes(registryType)) {
    return {
      valid: false,
      errors: [`Unsupported package registryType "${registryType}" for registry lookup`],
      registryType,
      identifier,
      version,
      resolvedRepo: null,
      license: null,
    };
  }

  if (!identifier || identifier.startsWith('-') || /\s/.test(identifier)) {
    errors.push(`Invalid package identifier "${identifier}"`);
  }
  if (!isStrictPinnedVersion(version, registryType)) {
    errors.push(`Package version "${version}" for ${identifier} is not strictly pinned`);
  }
  if (errors.length > 0) {
    return { valid: false, errors, registryType, identifier, version, resolvedRepo: null, license: null };
  }

  let resolvedRepo = null;
  let license = null;

  if (registryType === 'npm') {
    const url = `https://registry.npmjs.org/${encodeURIComponent(identifier)}/${encodeURIComponent(version)}`;
    let res;
    try {
      res = await fetchImpl(url, {
        redirect: 'manual',
        headers: { accept: 'application/json', 'user-agent': 'skilltome-verifier/2.0' },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      return {
        valid: false,
        errors: [`npm registry lookup failed for ${identifier}@${version}: ${err.message}`],
        registryType,
        identifier,
        version,
        resolvedRepo: null,
        license: null,
      };
    }
    if (res.status >= 300 && res.status < 400) {
      return {
        valid: false,
        errors: [`npm registry returned unexpected redirect (HTTP ${res.status}) for ${identifier}@${version}`],
        registryType,
        identifier,
        version,
        resolvedRepo: null,
        license: null,
      };
    }
    if (!res.ok) {
      return {
        valid: false,
        errors: [`npm package ${identifier}@${version} not found or unreachable (HTTP ${res.status})`],
        registryType,
        identifier,
        version,
        resolvedRepo: null,
        license: null,
      };
    }
    let data;
    try {
      data = await res.json();
    } catch (err) {
      return {
        valid: false,
        errors: [`npm registry returned malformed JSON for ${identifier}@${version}: ${err.message}`],
        registryType,
        identifier,
        version,
        resolvedRepo: null,
        license: null,
      };
    }
    const rawLic =
      typeof data?.license === 'string'
        ? data.license.trim()
        : typeof data?.license?.type === 'string'
          ? data.license.type.trim()
          : '';
    license = rawLic || null;
    if (!rawLic) {
      errors.push(`npm package ${identifier}@${version} is missing a declared permissive SPDX license`);
    } else if (!isSimpleSpdxPermissive(rawLic)) {
      errors.push(`npm package ${identifier}@${version} declares disallowed license "${rawLic}"`);
    }
    const rawRepo =
      typeof data?.repository === 'string' ? data.repository : data?.repository?.url;
    const cleanedRepo =
      typeof rawRepo === 'string' ? rawRepo.trim().replace(/^git\+/, '').replace(/^git:\/\//i, 'https://') : rawRepo;
    resolvedRepo = normalizeGitHubRepo(cleanedRepo);
    if (normExpectedRepo && (!resolvedRepo || resolvedRepo !== normExpectedRepo)) {
      errors.push(
        `npm package ${identifier}@${version} repository mismatch: expected "${normExpectedRepo}", got "${resolvedRepo || 'missing'}"`
      );
    }
    if (serverJsonName && typeof data?.mcpName === 'string' && data.mcpName.trim()) {
      if (data.mcpName.trim().toLowerCase() !== String(serverJsonName).trim().toLowerCase()) {
        errors.push(
          `npm package ${identifier}@${version} mcpName mismatch: expected "${serverJsonName}", got "${data.mcpName}"`
        );
      }
    }
  } else {
    const url = `https://pypi.org/pypi/${encodeURIComponent(identifier)}/${encodeURIComponent(version)}/json`;
    let res;
    try {
      res = await fetchImpl(url, {
        redirect: 'manual',
        headers: { accept: 'application/json', 'user-agent': 'skilltome-verifier/2.0' },
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      return {
        valid: false,
        errors: [`PyPI registry lookup failed for ${identifier}==${version}: ${err.message}`],
        registryType,
        identifier,
        version,
        resolvedRepo: null,
        license: null,
      };
    }
    if (res.status >= 300 && res.status < 400) {
      return {
        valid: false,
        errors: [`PyPI registry returned unexpected redirect (HTTP ${res.status}) for ${identifier}==${version}`],
        registryType,
        identifier,
        version,
        resolvedRepo: null,
        license: null,
      };
    }
    if (!res.ok) {
      return {
        valid: false,
        errors: [`PyPI package ${identifier}==${version} not found or unreachable (HTTP ${res.status})`],
        registryType,
        identifier,
        version,
        resolvedRepo: null,
        license: null,
      };
    }
    let data;
    try {
      data = await res.json();
    } catch (err) {
      return {
        valid: false,
        errors: [`PyPI registry returned malformed JSON for ${identifier}==${version}: ${err.message}`],
        registryType,
        identifier,
        version,
        resolvedRepo: null,
        license: null,
      };
    }
    const info = data?.info || {};
    const rawLic = info.license_expression || info.license || null;
    license = typeof rawLic === 'string' && rawLic.trim() ? rawLic.trim() : null;
    if (!license) {
      errors.push(`PyPI package ${identifier}==${version} is missing a declared permissive SPDX license`);
    } else if (isRestrictedLicenseText(license) || !isAllowedLicense(license)) {
      errors.push(`PyPI package ${identifier}==${version} declares disallowed license "${license}"`);
    }
    const candidateRepos = extractPyPiRepos(info);
    resolvedRepo = candidateRepos[0] || null;
    if (normExpectedRepo && !candidateRepos.includes(normExpectedRepo)) {
      errors.push(
        `PyPI package ${identifier}==${version} repository mismatch: expected "${normExpectedRepo}", found [${candidateRepos.join(', ') || 'none'}]`
      );
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    registryType,
    identifier,
    version,
    resolvedRepo,
    license,
  };
}

async function parseJsonRpcResponse(res) {
  const contentType = String(res.headers?.get?.('content-type') ?? '').toLowerCase();
  const text = await res.text();
  if (!text.trim()) {
    return null;
  }
  if (contentType.includes('text/event-stream')) {
    const dataLines = text
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .filter((payload) => payload && payload !== '[DONE]');
    for (const payload of dataLines) {
      try {
        const parsed = JSON.parse(payload);
        if (parsed && typeof parsed === 'object' && parsed.jsonrpc === '2.0') {
          return parsed;
        }
      } catch {
        // Ignore non-JSON SSE keepalives
      }
    }
    throw new Error('SSE stream did not contain a valid JSON-RPC 2.0 payload');
  }
  return JSON.parse(text);
}

/**
 * Probes a `remote-mcp` manifest endpoint for TLS/HTTPS safety, reverse-DNS
 * domain ownership, auth/OAuth metadata consistency, and live Streamable HTTP
 * `initialize` + `tools/list` JSON-RPC handshake.
 */
export async function verifyRemoteMcp(
  manifest,
  { fetchImpl = globalThis.fetch, resolveHost = null, timeoutMs = 15_000 } = {}
) {
  const errors = [];
  const src = manifest?.source;
  const authMode = src?.authMode ?? 'none';

  if (!src || src.kind !== 'remote-mcp') {
    return {
      valid: false,
      errors: ['Manifest source.kind must be "remote-mcp"'],
      tls: false,
      domainVerified: false,
      authMode,
      protocolVersion: null,
      serverInfo: null,
      toolCount: null,
      tools: [],
    };
  }

  const parsedUrl = parseSafeHttpsUrl(src.remoteUrl);
  if (!parsedUrl) {
    errors.push('source.remoteUrl must be a public HTTPS URL without embedded credentials');
  } else if (QUERY_SECRET_RE.test(src.remoteUrl)) {
    errors.push('source.remoteUrl must not contain secret query parameters');
  }

  const domainVerified = Boolean(
    parsedUrl && namespaceMatchesHostname(src.namespace, parsedUrl.hostname)
  );
  if (parsedUrl && !domainVerified) {
    errors.push(
      `source.namespace "${src.namespace}" does not match endpoint hostname "${parsedUrl.hostname}"`
    );
  }

  if (!REMOTE_MCP_AUTH_MODES.includes(authMode)) {
    errors.push(`Invalid source.authMode "${authMode}"`);
  }

  if (errors.length > 0) {
    return {
      valid: false,
      errors,
      tls: Boolean(parsedUrl),
      domainVerified,
      authMode,
      protocolVersion: null,
      serverInfo: null,
      toolCount: null,
      tools: [],
    };
  }

  // Defense against DNS-rebinding SSRF when resolving real network hosts
  const effectiveResolver = resolveHost || (fetchImpl === globalThis.fetch ? defaultResolveHost : null);
  if (effectiveResolver) {
    let ips;
    try {
      ips = await effectiveResolver(parsedUrl.hostname);
    } catch (err) {
      return {
        valid: false,
        errors: [`DNS resolution failed for "${parsedUrl.hostname}": ${err.message}`],
        tls: true,
        domainVerified,
        authMode,
        protocolVersion: null,
        serverInfo: null,
        toolCount: null,
        tools: [],
      };
    }
    if (!Array.isArray(ips) || ips.length === 0) {
      return {
        valid: false,
        errors: [`DNS resolution returned no addresses for "${parsedUrl.hostname}"`],
        tls: true,
        domainVerified,
        authMode,
        protocolVersion: null,
        serverInfo: null,
        toolCount: null,
        tools: [],
      };
    }
    const blockedIp = ips.find((ip) => isPrivateOrReservedIp(ip));
    if (blockedIp) {
      return {
        valid: false,
        errors: [`Refusing to probe "${parsedUrl.hostname}": resolved to private/reserved IP "${blockedIp}"`],
        tls: true,
        domainVerified,
        authMode,
        protocolVersion: null,
        serverInfo: null,
        toolCount: null,
        tools: [],
      };
    }
  }

  const baseHeaders = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'mcp-protocol-version': MCP_PROTOCOL_VERSION,
  };

  let initRes;
  try {
    initRes = await fetchImpl(parsedUrl.toString(), {
      method: 'POST',
      redirect: 'manual',
      headers: baseHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: 'skilltome-verifier', version: '2.0.0' },
        },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    return {
      valid: false,
      errors: [`Remote MCP initialize handshake failed: ${err.message}`],
      tls: true,
      domainVerified,
      authMode,
      protocolVersion: null,
      serverInfo: null,
      toolCount: null,
      tools: [],
    };
  }

  if (initRes.status >= 300 && initRes.status < 400) {
    const location = initRes.headers?.get?.('location') || '';
    const locUrl = location ? parseSafeHttpsUrl(location) : null;
    if (!locUrl || locUrl.origin !== parsedUrl.origin) {
      return {
        valid: false,
        errors: [
          `Remote MCP endpoint returned unsafe cross-origin or non-HTTPS redirect (HTTP ${initRes.status}${location ? ` -> ${location}` : ''})`,
        ],
        tls: true,
        domainVerified,
        authMode,
        protocolVersion: null,
        serverInfo: null,
        toolCount: null,
        tools: [],
      };
    }
    return {
      valid: false,
      errors: [`Remote MCP endpoint redirected instead of answering Streamable HTTP directly (HTTP ${initRes.status})`],
      tls: true,
      domainVerified,
      authMode,
      protocolVersion: null,
      serverInfo: null,
      toolCount: null,
      tools: [],
    };
  }

  if (initRes.status === 401) {
    if (authMode === 'none') {
      return {
        valid: false,
        errors: ['Endpoint returned HTTP 401 but source.authMode is "none"'],
        tls: true,
        domainVerified,
        authMode,
        authRequired: true,
        handshakeVerified: false,
        protocolVersion: null,
        serverInfo: null,
        toolCount: null,
        tools: [],
      };
    }
    const wwwAuth = String(initRes.headers?.get?.('www-authenticate') ?? '');
    if (authMode === 'oauth2') {
      const metaMatch = wwwAuth.match(/resource_metadata="([^"]+)"/i);
      if (!metaMatch) {
        return {
          valid: false,
          errors: [
            'Endpoint returned HTTP 401 under oauth2 mode without resource_metadata WWW-Authenticate header',
          ],
          tls: true,
          domainVerified,
          authMode,
          authRequired: true,
          authChallengeVerified: false,
          handshakeVerified: false,
          protocolVersion: null,
          serverInfo: null,
          toolCount: null,
          tools: [],
        };
      }
      const metaUrl = parseSafeHttpsUrl(metaMatch[1]);
      if (!metaUrl || metaUrl.origin !== parsedUrl.origin) {
        return {
          valid: false,
          errors: [`Invalid, insecure, or cross-origin OAuth resource_metadata URL: "${metaMatch[1]}"`],
          tls: true,
          domainVerified,
          authMode,
          authRequired: true,
          authChallengeVerified: false,
          handshakeVerified: false,
          protocolVersion: null,
          serverInfo: null,
          toolCount: null,
          tools: [],
        };
      }
    } else if (!wwwAuth.trim()) {
      return {
        valid: false,
        errors: [`Endpoint returned HTTP 401 under ${authMode} mode without a WWW-Authenticate header`],
        tls: true,
        domainVerified,
        authMode,
        authRequired: true,
        authChallengeVerified: false,
        handshakeVerified: false,
        protocolVersion: null,
        serverInfo: null,
        toolCount: null,
        tools: [],
      };
    }
    return {
      valid: true,
      errors: [],
      tls: true,
      domainVerified,
      authMode,
      authRequired: true,
      authChallengeVerified: true,
      handshakeVerified: false,
      protocolVersion: null,
      serverInfo: null,
      toolCount: null,
      tools: [],
    };
  }

  if (!initRes.ok) {
    return {
      valid: false,
      errors: [`Remote MCP initialize returned HTTP ${initRes.status}`],
      tls: true,
      domainVerified,
      authMode,
      protocolVersion: null,
      serverInfo: null,
      toolCount: null,
      tools: [],
    };
  }

  let initRpc;
  try {
    initRpc = await parseJsonRpcResponse(initRes);
  } catch (err) {
    return {
      valid: false,
      errors: [`Malformed initialize JSON-RPC response: ${err.message}`],
      tls: true,
      domainVerified,
      authMode,
      protocolVersion: null,
      serverInfo: null,
      toolCount: null,
      tools: [],
    };
  }

  if (
    !initRpc ||
    initRpc.jsonrpc !== '2.0' ||
    initRpc.error ||
    !initRpc.result ||
    typeof initRpc.result.protocolVersion !== 'string' ||
    (!initRpc.result.serverInfo && !initRpc.result.capabilities)
  ) {
    return {
      valid: false,
      errors: ['Remote MCP initialize response missing valid JSON-RPC 2.0 result/protocolVersion'],
      tls: true,
      domainVerified,
      authMode,
      protocolVersion: null,
      serverInfo: null,
      toolCount: null,
      tools: [],
    };
  }

  const sessionId = initRes.headers?.get?.('mcp-session-id') || '';
  const toolsHeaders = sessionId ? { ...baseHeaders, 'mcp-session-id': sessionId } : baseHeaders;

  let toolsRes;
  try {
    toolsRes = await fetchImpl(parsedUrl.toString(), {
      method: 'POST',
      redirect: 'manual',
      headers: toolsHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/list',
        params: {},
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    return {
      valid: false,
      errors: [`Remote MCP tools/list probe failed: ${err.message}`],
      tls: true,
      domainVerified,
      authMode,
      protocolVersion: initRpc.result.protocolVersion,
      serverInfo: initRpc.result.serverInfo || null,
      toolCount: null,
      tools: [],
    };
  }

  if (toolsRes.status === 401 && authMode !== 'none') {
    return {
      valid: true,
      errors: [],
      tls: true,
      domainVerified,
      authMode,
      authRequired: true,
      handshakeVerified: true,
      protocolVersion: initRpc.result.protocolVersion,
      serverInfo: initRpc.result.serverInfo || null,
      toolCount: null,
      tools: [],
    };
  }

  if (!toolsRes.ok) {
    return {
      valid: false,
      errors: [`Remote MCP tools/list returned HTTP ${toolsRes.status}`],
      tls: true,
      domainVerified,
      authMode,
      protocolVersion: initRpc.result.protocolVersion,
      serverInfo: initRpc.result.serverInfo || null,
      toolCount: null,
      tools: [],
    };
  }

  let toolsRpc;
  try {
    toolsRpc = await parseJsonRpcResponse(toolsRes);
  } catch (err) {
    return {
      valid: false,
      errors: [`Malformed tools/list JSON-RPC response: ${err.message}`],
      tls: true,
      domainVerified,
      authMode,
      protocolVersion: initRpc.result.protocolVersion,
      serverInfo: initRpc.result.serverInfo || null,
      toolCount: null,
      tools: [],
    };
  }

  if (!toolsRpc || toolsRpc.jsonrpc !== '2.0' || toolsRpc.error || !Array.isArray(toolsRpc.result?.tools)) {
    return {
      valid: false,
      errors: ['Remote MCP tools/list response missing valid JSON-RPC 2.0 result.tools array'],
      tls: true,
      domainVerified,
      authMode,
      protocolVersion: initRpc.result.protocolVersion,
      serverInfo: initRpc.result.serverInfo || null,
      toolCount: null,
      tools: [],
    };
  }

  return {
    valid: true,
    errors: [],
    tls: true,
    domainVerified,
    authMode,
    authRequired: false,
    handshakeVerified: true,
    protocolVersion: initRpc.result.protocolVersion,
    serverInfo: initRpc.result.serverInfo || null,
    toolCount: toolsRpc.result.tools.length,
    tools: toolsRpc.result.tools.map((t) => String(t?.name ?? '')).filter(Boolean),
  };
}
