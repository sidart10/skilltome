import { hashToken } from './auth.js';

export const ALLOWED_OAUTH_SCOPES = Object.freeze(['kit:read', 'kit:write']);
export const DEFAULT_OAUTH_SCOPE = 'kit:read kit:write';
export const OAUTH_CODE_TTL_MS = 5 * 60_000;
export const OAUTH_ACCESS_TTL_MS = 24 * 3600_000;
export const OAUTH_REFRESH_TTL_MS = 90 * 86_400_000; // 90-day sliding idle window
export const OAUTH_REFRESH_LEEWAY_MS = 30_000; // 30s concurrent/retry leeway
export const OAUTH_MAX_LEEWAY_USES = 3;
export const OAUTH_ACCESS_GRACE_MS = 60_000; // 60s in-flight access-token grace after rotation only

const ALLOWED_CLIENT_AUTH_METHODS = new Set(['none', 'client_secret_post']);
const ALLOWED_NATIVE_REDIRECT_SCHEMES = new Set(['cursor:', 'vscode:', 'vscode-insiders:']);
const PKCE_CHALLENGE_RE = /^[A-Za-z0-9_-]{43,128}$/;
const PKCE_VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;
const CIMD_MAX_BYTES = 16_384;
const CIMD_TIMEOUT_MS = 5_000;
const MAX_STATE_LEN = 512;
const MAX_CLIENT_NAME_LEN = 120;
const MAX_REDIRECT_URIS = 10;
const AUTHORIZE_PARAM_KEYS = [
  'response_type',
  'client_id',
  'redirect_uri',
  'code_challenge',
  'code_challenge_method',
  'scope',
  'resource',
  'state',
];

function randomHex(byteLen) {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function base64UrlEncode(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function computePkceS256(verifier) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(verifier || '')));
  return base64UrlEncode(new Uint8Array(digest));
}

function constantTimeEqual(a, b) {
  const sa = String(a ?? '');
  const sb = String(b ?? '');
  const enc = new TextEncoder();
  const ba = enc.encode(sa);
  const bb = enc.encode(sb);
  const maxLen = Math.max(ba.length, bb.length);
  let diff = ba.length ^ bb.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (ba[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0;
}

function sanitizeClientName(raw) {
  const clean = String(raw || '')
    .replace(/[\r\n\t\x00-\x1f\x7f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_CLIENT_NAME_LEN);
  return clean || 'MCP Client';
}

function normalizeBase(url) {
  return String(url || '').replace(/\/+$/, '');
}

function isLoopbackHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/\.+$/, '');
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1';
}

function isPrivateOrReservedHost(rawHostname) {
  const host = String(rawHostname || '')
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === '0.0.0.0' ||
    host === '::' ||
    host === '::1'
  ) {
    return true;
  }
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b, c] = [Number(ipv4[1]), Number(ipv4[2]), Number(ipv4[3])];
    if (a > 255 || b > 255 || c > 255 || Number(ipv4[4]) > 255) return true;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 192 && b === 0 && c === 2) return true; // RFC 5737 TEST-NET-1
    if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
    if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
    if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true;
    return false;
  }
  if (host.includes(':')) {
    return true;
  }
  return !host.includes('.');
}

export function isValidRedirectUri(raw) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 1024) return false;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (parsed.hash) return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.protocol === 'https:') {
    return !isPrivateOrReservedHost(parsed.hostname);
  }
  if (parsed.protocol === 'http:') {
    return isLoopbackHost(parsed.hostname);
  }
  if (ALLOWED_NATIVE_REDIRECT_SCHEMES.has(parsed.protocol)) {
    return Boolean(parsed.hostname || parsed.pathname);
  }
  return false;
}

/**
 * Matches a requested redirect_uri against registered client redirect URIs.
 * Enforces exact string match for HTTPS and native schemes, and RFC 8252 §7.3
 * dynamic ephemeral port matching for HTTP loopback redirect URIs.
 */
export function matchesRegisteredRedirectUri(requestedUri, registeredUris) {
  if (!isValidRedirectUri(requestedUri) || !Array.isArray(registeredUris)) return false;
  if (registeredUris.includes(requestedUri)) return true;
  let parsedReq;
  try {
    parsedReq = new URL(requestedUri);
  } catch {
    return false;
  }
  if (parsedReq.protocol !== 'http:' || !isLoopbackHost(parsedReq.hostname)) {
    return false;
  }
  const reqHost = parsedReq.hostname.toLowerCase().replace(/\.+$/, '');
  return registeredUris.some((reg) => {
    if (typeof reg !== 'string') return false;
    let parsedReg;
    try {
      parsedReg = new URL(reg);
    } catch {
      return false;
    }
    if (parsedReg.protocol !== 'http:' || !isLoopbackHost(parsedReg.hostname)) {
      return false;
    }
    const regHost = parsedReg.hostname.toLowerCase().replace(/\.+$/, '');
    return (
      regHost === reqHost &&
      parsedReg.pathname === parsedReq.pathname &&
      parsedReg.search === parsedReq.search
    );
  });
}

export function isValidCimdClientId(clientId) {
  if (typeof clientId !== 'string' || clientId.length > 512) return false;
  let parsed;
  try {
    parsed = new URL(clientId);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.port) return false;
  if (parsed.hash || parsed.search) return false;
  if (!parsed.pathname || parsed.pathname === '/') return false;
  if (isPrivateOrReservedHost(parsed.hostname)) return false;
  return true;
}

export function normalizeScopes(rawScope, fallbackScope = DEFAULT_OAUTH_SCOPE) {
  if (rawScope === undefined || rawScope === null || String(rawScope).trim() === '') {
    return fallbackScope || DEFAULT_OAUTH_SCOPE;
  }
  const parts = String(rawScope)
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return fallbackScope || DEFAULT_OAUTH_SCOPE;
  const unique = [];
  for (const s of parts) {
    if (!ALLOWED_OAUTH_SCOPES.includes(s)) {
      return null;
    }
    if (!unique.includes(s)) unique.push(s);
  }
  return unique.join(' ');
}

function isScopeSubset(requestedScope, allowedScope) {
  const allowedSet = new Set(String(allowedScope || DEFAULT_OAUTH_SCOPE).split(/\s+/).filter(Boolean));
  return String(requestedScope || '')
    .split(/\s+/)
    .filter(Boolean)
    .every((s) => allowedSet.has(s));
}

export function getAllowedMcpResources(mcpBaseUrl) {
  const base = normalizeBase(mcpBaseUrl);
  return [`${base}/mcp`, `${base}/mcp/personal`];
}

export function normalizeOAuthResource(rawResource, mcpBaseUrl) {
  const base = normalizeBase(mcpBaseUrl);
  const allowed = getAllowedMcpResources(base);
  if (!rawResource || !String(rawResource).trim()) {
    return `${base}/mcp/personal`;
  }
  const cleaned = String(rawResource).trim().replace(/\/+$/, '');
  return allowed.includes(cleaned) ? cleaned : null;
}

export function getProtectedResourceMetadata(
  mcpBaseUrl,
  resourcePath = '/mcp/personal',
  publicBaseUrl = 'https://skilltome.xyz'
) {
  const base = normalizeBase(mcpBaseUrl);
  const pubBase = normalizeBase(publicBaseUrl);
  const cleanPath = resourcePath.startsWith('/') ? resourcePath : `/${resourcePath}`;
  return {
    resource: `${base}${cleanPath}`,
    authorization_servers: [base],
    scopes_supported: [...ALLOWED_OAUTH_SCOPES],
    bearer_methods_supported: ['header'],
    resource_name:
      cleanPath === '/mcp/personal' ? 'Skilltome Personal Kit MCP' : 'Skilltome Catalog & Kit MCP',
    resource_documentation: `${pubBase}/setup`,
  };
}

export function getAuthorizationServerMetadata(mcpBaseUrl) {
  const base = normalizeBase(mcpBaseUrl);
  return {
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    revocation_endpoint: `${base}/oauth/revoke`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post'],
    scopes_supported: [...ALLOWED_OAUTH_SCOPES],
    client_id_metadata_document_supported: true,
  };
}

function parseRedirectUrisJson(jsonStr) {
  try {
    const arr = JSON.parse(jsonStr || '[]');
    return Array.isArray(arr) ? arr.filter((u) => typeof u === 'string') : [];
  } catch {
    return [];
  }
}

async function verifyConfidentialClientSecret(client, suppliedSecret) {
  if (client.tokenEndpointAuthMethod !== 'client_secret_post') {
    return true;
  }
  if (!suppliedSecret || !client.clientSecretHash) {
    return false;
  }
  const suppliedHash = await hashToken(suppliedSecret);
  return constantTimeEqual(suppliedHash, client.clientSecretHash);
}

export async function registerOAuthClient(db, body, nowMs = Date.now(), { beforeInsert = null } = {}) {
  if (!db) {
    return { status: 503, body: { error: 'server_error', error_description: 'Database binding is not configured' } };
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { status: 400, body: { error: 'invalid_client_metadata', error_description: 'Expected JSON object' } };
  }
  const redirectUris = Array.isArray(body.redirect_uris) ? body.redirect_uris : null;
  if (!redirectUris || redirectUris.length === 0 || redirectUris.length > MAX_REDIRECT_URIS) {
    return {
      status: 400,
      body: {
        error: 'invalid_redirect_uri',
        error_description: `redirect_uris must be an array of 1-${MAX_REDIRECT_URIS} URIs`,
      },
    };
  }
  const uniqueUris = [];
  for (const uri of redirectUris) {
    if (!isValidRedirectUri(uri)) {
      return {
        status: 400,
        body: {
          error: 'invalid_redirect_uri',
          error_description: 'Redirect URI must be public HTTPS, loopback HTTP, or cursor:/vscode: scheme without credentials or fragment',
        },
      };
    }
    if (!uniqueUris.includes(uri)) uniqueUris.push(uri);
  }

  const rawAuthMethod = body.token_endpoint_auth_method ?? 'none';
  if (typeof rawAuthMethod !== 'string' || !ALLOWED_CLIENT_AUTH_METHODS.has(rawAuthMethod)) {
    return {
      status: 400,
      body: {
        error: 'invalid_client_metadata',
        error_description: 'token_endpoint_auth_method must be "none" or "client_secret_post"',
      },
    };
  }

  const grantTypes = Array.isArray(body.grant_types) && body.grant_types.length > 0
    ? body.grant_types.filter((g) => g === 'authorization_code' || g === 'refresh_token')
    : ['authorization_code', 'refresh_token'];
  if (!grantTypes.includes('authorization_code')) {
    return {
      status: 400,
      body: {
        error: 'invalid_client_metadata',
        error_description: 'grant_types must include authorization_code',
      },
    };
  }

  const normalizedScope = normalizeScopes(body.scope);
  if (!normalizedScope) {
    return {
      status: 400,
      body: {
        error: 'invalid_client_metadata',
        error_description: `Allowed scopes: ${ALLOWED_OAUTH_SCOPES.join(', ')}`,
      },
    };
  }

  const clientId = `st_cid_${randomHex(12)}`;
  const clientName = sanitizeClientName(body.client_name);
  let clientSecret = null;
  let clientSecretHash = null;
  if (rawAuthMethod === 'client_secret_post') {
    clientSecret = `st_csec_${randomHex(24)}`;
    clientSecretHash = await hashToken(clientSecret);
  }

  if (typeof beforeInsert === 'function') {
    const gate = await beforeInsert();
    if (gate && gate.ok === false) {
      return { status: gate.status ?? 429, body: gate.body };
    }
  }

  await db
    .prepare(
      'INSERT INTO oauth_clients (client_id, client_name, redirect_uris_json, client_secret_hash, token_endpoint_auth_method, grant_types_json, scope, created_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)'
    )
    .bind(
      clientId,
      clientName,
      JSON.stringify(uniqueUris),
      clientSecretHash,
      rawAuthMethod,
      JSON.stringify(grantTypes),
      normalizedScope,
      nowMs
    )
    .run();

  return {
    status: 201,
    body: {
      client_id: clientId,
      ...(clientSecret ? { client_secret: clientSecret, client_secret_expires_at: 0 } : {}),
      client_id_issued_at: Math.floor(nowMs / 1000),
      client_name: clientName,
      redirect_uris: uniqueUris,
      token_endpoint_auth_method: rawAuthMethod,
      grant_types: grantTypes,
      response_types: ['code'],
      scope: normalizedScope,
    },
  };
}

async function readBoundedText(res, maxBytes) {
  const lenHeader = Number(res.headers?.get?.('content-length') || 0);
  if (Number.isFinite(lenHeader) && lenHeader > maxBytes) {
    throw new Error('Client metadata document exceeds size cap');
  }
  if (!res.body || typeof res.body.getReader !== 'function') {
    const text = await res.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      throw new Error('Client metadata document exceeds size cap');
    }
    return text;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {}
        throw new Error('Client metadata document exceeds size cap');
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {}
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

export async function resolveOAuthClient(
  db,
  clientId,
  { fetchImpl = globalThis.fetch, nowMs = Date.now(), checkCimdRateLimit = null } = {}
) {
  if (!db || typeof clientId !== 'string' || !clientId.trim()) return null;
  const trimmedId = clientId.trim();

  const existing = await db
    .prepare(
      'SELECT client_id, client_name, redirect_uris_json, client_secret_hash, token_endpoint_auth_method, grant_types_json, scope, created_at, last_used_at FROM oauth_clients WHERE client_id = ?'
    )
    .bind(trimmedId)
    .first();

  if (existing) {
    return {
      clientId: existing.client_id,
      clientName: existing.client_name,
      redirectUris: parseRedirectUrisJson(existing.redirect_uris_json),
      clientSecretHash: existing.client_secret_hash ?? null,
      tokenEndpointAuthMethod: existing.token_endpoint_auth_method || 'none',
      grantTypes: parseRedirectUrisJson(existing.grant_types_json),
      scope: existing.scope || DEFAULT_OAUTH_SCOPE,
    };
  }

  // RFC Client ID Metadata Document (CIMD) support for Claude.ai / ChatGPT Connectors
  if (!isValidCimdClientId(trimmedId) || typeof fetchImpl !== 'function') {
    return null;
  }
  if (typeof checkCimdRateLimit === 'function') {
    const allowed = await checkCimdRateLimit();
    if (!allowed) {
      const err = new Error('Too many client metadata lookups. Please try again later.');
      err.status = 429;
      throw err;
    }
  }

  let doc;
  try {
    const res = await fetchImpl(trimmedId, {
      method: 'GET',
      redirect: 'manual',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(CIMD_TIMEOUT_MS),
    });
    if (!res || (res.status >= 300 && res.status < 400) || res.type === 'opaqueredirect') {
      await res?.body?.cancel?.()?.catch?.(() => {});
      return null;
    }
    if (!res.ok) return null;
    const rawCt = (res.headers?.get?.('content-type') || '').toLowerCase();
    const mediaType = rawCt.split(';')[0].trim();
    if (mediaType !== 'application/json' && !mediaType.endsWith('+json')) return null;
    const text = await readBoundedText(res, CIMD_MAX_BYTES);
    doc = JSON.parse(text);
  } catch {
    return null;
  }

  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return null;
  if (doc.client_id !== trimmedId) return null;
  const uris = Array.isArray(doc.redirect_uris) ? doc.redirect_uris : [];
  if (uris.length === 0 || uris.length > MAX_REDIRECT_URIS) return null;
  if (!uris.every((u) => isValidRedirectUri(u))) return null;

  const clientName = sanitizeClientName(doc.client_name || new URL(trimmedId).hostname);
  const hasDocScope = doc.scope !== undefined && doc.scope !== null && doc.scope !== '';
  if (hasDocScope && typeof doc.scope !== 'string') return null;
  const scope = hasDocScope && doc.scope.trim() !== '' ? normalizeScopes(doc.scope) : DEFAULT_OAUTH_SCOPE;
  if (!scope) return null;
  const grantTypes = ['authorization_code', 'refresh_token'];

  // INSERT OR IGNORE avoids DELETE+INSERT cascade wiping concurrent oauth_codes / oauth_tokens
  const insertRes = await db
    .prepare(
      'INSERT OR IGNORE INTO oauth_clients (client_id, client_name, redirect_uris_json, client_secret_hash, token_endpoint_auth_method, grant_types_json, scope, created_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)'
    )
    .bind(
      trimmedId,
      clientName,
      JSON.stringify(uris),
      null,
      'none',
      JSON.stringify(grantTypes),
      scope,
      nowMs
    )
    .run();

  if (!insertRes?.meta?.changes) {
    const stored = await db
      .prepare(
        'SELECT client_id, client_name, redirect_uris_json, client_secret_hash, token_endpoint_auth_method, grant_types_json, scope, created_at, last_used_at FROM oauth_clients WHERE client_id = ?'
      )
      .bind(trimmedId)
      .first();
    if (stored) {
      return {
        clientId: stored.client_id,
        clientName: stored.client_name,
        redirectUris: parseRedirectUrisJson(stored.redirect_uris_json),
        clientSecretHash: stored.client_secret_hash ?? null,
        tokenEndpointAuthMethod: stored.token_endpoint_auth_method || 'none',
        grantTypes: parseRedirectUrisJson(stored.grant_types_json),
        scope: stored.scope || DEFAULT_OAUTH_SCOPE,
      };
    }
  }

  return {
    clientId: trimmedId,
    clientName,
    redirectUris: uris,
    clientSecretHash: null,
    tokenEndpointAuthMethod: 'none',
    grantTypes,
    scope,
  };
}

function getParam(input, key) {
  if (!input) return '';
  if (input instanceof URLSearchParams) return input.get(key) ?? '';
  if (input instanceof URL) return input.searchParams.get(key) ?? '';
  const val = input[key];
  return typeof val === 'string' ? val : '';
}

function hasDuplicateAuthorizeParams(urlOrParams) {
  const sp =
    urlOrParams instanceof URL
      ? urlOrParams.searchParams
      : urlOrParams instanceof URLSearchParams
        ? urlOrParams
        : null;
  if (!sp) return false;
  return AUTHORIZE_PARAM_KEYS.some((key) => sp.getAll(key).length > 1);
}

export async function validateAuthorizeParams(
  db,
  urlOrParams,
  mcpBaseUrl,
  { fetchImpl = globalThis.fetch, nowMs = Date.now(), checkCimdRateLimit = null } = {}
) {
  if (hasDuplicateAuthorizeParams(urlOrParams)) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_request',
      error_description: 'Duplicate OAuth query parameters are not allowed',
    };
  }

  const responseType = getParam(urlOrParams, 'response_type');
  const clientId = getParam(urlOrParams, 'client_id').trim();
  const redirectUri = getParam(urlOrParams, 'redirect_uri').trim();
  const codeChallenge = getParam(urlOrParams, 'code_challenge').trim();
  const codeChallengeMethod = getParam(urlOrParams, 'code_challenge_method').trim();
  const rawScope = getParam(urlOrParams, 'scope');
  const rawResource = getParam(urlOrParams, 'resource');
  const state = getParam(urlOrParams, 'state');

  if (responseType !== 'code') {
    return { ok: false, status: 400, error: 'unsupported_response_type', error_description: 'response_type must be "code"' };
  }
  if (!clientId) {
    return { ok: false, status: 400, error: 'invalid_request', error_description: 'client_id is required' };
  }
  if (state && state.length > MAX_STATE_LEN) {
    return { ok: false, status: 400, error: 'invalid_request', error_description: 'state exceeds maximum length' };
  }
  if (codeChallengeMethod !== 'S256' || !PKCE_CHALLENGE_RE.test(codeChallenge)) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_request',
      error_description: 'PKCE S256 code_challenge (43-128 base64url chars) is required',
    };
  }

  let client;
  try {
    client = await resolveOAuthClient(db, clientId, { fetchImpl, nowMs, checkCimdRateLimit });
  } catch (err) {
    if (err?.status === 429) {
      return { ok: false, status: 429, error: 'slow_down', error_description: err.message };
    }
    throw err;
  }
  if (!client) {
    return { ok: false, status: 400, error: 'invalid_client', error_description: 'Unknown or invalid client_id' };
  }
  if (!redirectUri || !matchesRegisteredRedirectUri(redirectUri, client.redirectUris)) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_redirect_uri',
      error_description: 'redirect_uri does not match the registered client metadata',
    };
  }

  const resource = normalizeOAuthResource(rawResource, mcpBaseUrl);
  if (!resource) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_target',
      error_description: `resource must be one of: ${getAllowedMcpResources(mcpBaseUrl).join(', ')}`,
    };
  }

  // Default omitted scope to client's registered scope and refuse scope escalation past client.scope
  const scope = normalizeScopes(rawScope, client.scope);
  if (!scope || !isScopeSubset(scope, client.scope)) {
    return {
      ok: false,
      status: 400,
      error: 'invalid_scope',
      error_description: `Requested scope exceeds allowed client scopes (${client.scope})`,
    };
  }

  return {
    ok: true,
    client,
    params: {
      clientId: client.clientId,
      clientName: client.clientName,
      redirectUri,
      scope,
      scopes: scope.split(' '),
      resource,
      codeChallenge,
      codeChallengeMethod: 'S256',
      state: state || '',
    },
  };
}

export async function issueAuthorizationCode(
  db,
  { clientId, userId, redirectUri, scope, resource, codeChallenge, nowMs = Date.now() }
) {
  const rawCode = `st_code_${randomHex(24)}`;
  const codeHash = await hashToken(rawCode);
  const expiresAt = nowMs + OAUTH_CODE_TTL_MS;

  await db
    .prepare(
      'INSERT INTO oauth_codes (code_hash, client_id, user_id, redirect_uri, scope, resource, code_challenge, code_challenge_method, expires_at, used_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)'
    )
    .bind(
      codeHash,
      clientId,
      userId,
      redirectUri,
      scope,
      resource,
      codeChallenge,
      'S256',
      expiresAt,
      nowMs
    )
    .run();

  return rawCode;
}

export function buildOAuthRedirectUrl(redirectUri, queryParams = {}) {
  const url = new URL(redirectUri);
  for (const [k, v] of Object.entries(queryParams)) {
    if (v !== undefined && v !== null && v !== '') {
      url.searchParams.set(k, String(v));
    }
  }
  return url.toString();
}

function tempUnavailableResponse() {
  return {
    status: 503,
    retryAfter: 5,
    body: {
      error: 'temporarily_unavailable',
      error_description: 'Authentication store temporarily unavailable. Please retry shortly.',
    },
  };
}

async function revokeTokenFamily(db, { familyId, userId, clientId, nowMs }) {
  await db
    .prepare(
      'UPDATE oauth_tokens SET revoked_at = COALESCE(revoked_at, ?), rotated_at = NULL WHERE (family_id = ? OR id = ?) AND user_id = ? AND client_id = ? AND (revoked_at IS NULL OR rotated_at IS NOT NULL)'
    )
    .bind(nowMs, familyId, familyId, userId, clientId)
    .run();
}

async function issueTokenPairBatch(db, { userId, clientId, familyId, scope, resource, nowMs, sourceTokenId = null }) {
  const accessToken = `st_oauth_${randomHex(24)}`;
  const refreshToken = `st_rt_${randomHex(24)}`;
  const [accessHash, refreshHash] = await Promise.all([
    hashToken(accessToken),
    hashToken(refreshToken),
  ]);
  const tokenId = crypto.randomUUID();
  const expiresAt = nowMs + OAUTH_ACCESS_TTL_MS;
  const refreshExpiresAt = nowMs + OAUTH_REFRESH_TTL_MS;

  if (sourceTokenId) {
    // Conditional insert prevents TOCTOU race if explicit revoke clears rotated_at between UPDATE and INSERT
    const insertRes = await db
      .prepare(
        'INSERT INTO oauth_tokens (id, user_id, client_id, family_id, access_token_hash, refresh_token_hash, scope, resource, expires_at, refresh_expires_at, revoked_at, rotated_at, leeway_uses, last_used_at, created_at) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 0, NULL, ? WHERE EXISTS (SELECT 1 FROM oauth_tokens WHERE id = ? AND rotated_at IS NOT NULL)'
      )
      .bind(
        tokenId,
        userId,
        clientId,
        familyId,
        accessHash,
        refreshHash,
        scope,
        resource,
        expiresAt,
        refreshExpiresAt,
        nowMs,
        sourceTokenId
      )
      .run();
    if (!insertRes?.meta?.changes) {
      return {
        status: 400,
        body: { error: 'invalid_grant', error_description: 'Token family was revoked during refresh' },
      };
    }
    await db
      .prepare('UPDATE oauth_clients SET last_used_at = ? WHERE client_id = ?')
      .bind(nowMs, clientId)
      .run();
  } else {
    const writeStmts = [
      db
        .prepare(
          'INSERT INTO oauth_tokens (id, user_id, client_id, family_id, access_token_hash, refresh_token_hash, scope, resource, expires_at, refresh_expires_at, revoked_at, rotated_at, leeway_uses, last_used_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 0, NULL, ?)'
        )
        .bind(
          tokenId,
          userId,
          clientId,
          familyId,
          accessHash,
          refreshHash,
          scope,
          resource,
          expiresAt,
          refreshExpiresAt,
          nowMs
        ),
      db
        .prepare('UPDATE oauth_clients SET last_used_at = ? WHERE client_id = ?')
        .bind(nowMs, clientId),
    ];
    if (typeof db.batch === 'function') {
      await db.batch(writeStmts);
    } else {
      for (const s of writeStmts) await s.run();
    }
  }

  return {
    status: 200,
    body: {
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: Math.floor(OAUTH_ACCESS_TTL_MS / 1000),
      refresh_token: refreshToken,
      scope,
      resource,
    },
  };
}

export async function exchangeOAuthToken(db, formOrJson, { mcpBaseUrl, nowMs = Date.now() } = {}) {
  if (!db) {
    return tempUnavailableResponse();
  }
  const grantType = getParam(formOrJson, 'grant_type').trim();
  const clientId = getParam(formOrJson, 'client_id').trim();
  const clientSecret = getParam(formOrJson, 'client_secret');

  if (!clientId) {
    return { status: 400, body: { error: 'invalid_request', error_description: 'client_id is required' } };
  }

  try {
    // Authenticate client BEFORE inspecting code/token state or running replay revocations
    const client = await resolveOAuthClient(db, clientId, { fetchImpl: null, nowMs });
    if (!client) {
      return { status: 401, body: { error: 'invalid_client', error_description: 'Unknown client_id' } };
    }
    const secretOk = await verifyConfidentialClientSecret(client, clientSecret);
    if (!secretOk) {
      return { status: 401, body: { error: 'invalid_client', error_description: 'Invalid or missing client_secret' } };
    }

    if (grantType === 'authorization_code') {
      const code = getParam(formOrJson, 'code').trim();
      const redirectUri = getParam(formOrJson, 'redirect_uri').trim();
      const codeVerifier = getParam(formOrJson, 'code_verifier').trim();
      const requestedResource = getParam(formOrJson, 'resource').trim();

      if (!code || !redirectUri || !PKCE_VERIFIER_RE.test(codeVerifier)) {
        return {
          status: 400,
          body: { error: 'invalid_request', error_description: 'code, redirect_uri, and valid code_verifier are required' },
        };
      }

      const codeHash = await hashToken(code);
      const codeRow = await db
        .prepare(
          'SELECT code_hash, client_id, user_id, redirect_uri, scope, resource, code_challenge, code_challenge_method, expires_at, used_at FROM oauth_codes WHERE code_hash = ?'
        )
        .bind(codeHash)
        .first();

      if (!codeRow || codeRow.client_id !== clientId) {
        return { status: 400, body: { error: 'invalid_grant', error_description: 'Authorization code is invalid or expired' } };
      }

      // RFC 9700 replay protection: revoke all active & grace-window tokens for this user+client on reused code
      if (codeRow.used_at !== null && codeRow.used_at !== undefined) {
        await db
          .prepare(
            'UPDATE oauth_tokens SET revoked_at = COALESCE(revoked_at, ?), rotated_at = NULL WHERE user_id = ? AND client_id = ? AND (revoked_at IS NULL OR rotated_at IS NOT NULL)'
          )
          .bind(nowMs, codeRow.user_id, codeRow.client_id)
          .run();
        return { status: 400, body: { error: 'invalid_grant', error_description: 'Authorization code has already been used' } };
      }

      if (Number(codeRow.expires_at) <= nowMs) {
        return { status: 400, body: { error: 'invalid_grant', error_description: 'Authorization code has expired' } };
      }
      if (codeRow.redirect_uri !== redirectUri) {
        return { status: 400, body: { error: 'invalid_grant', error_description: 'redirect_uri mismatch' } };
      }
      if (requestedResource) {
        const normReq = normalizeOAuthResource(requestedResource, mcpBaseUrl);
        if (!normReq || normReq !== codeRow.resource) {
          return { status: 400, body: { error: 'invalid_target', error_description: 'resource does not match authorized audience' } };
        }
      }

      const computedChallenge = await computePkceS256(codeVerifier);
      if (!constantTimeEqual(computedChallenge, codeRow.code_challenge)) {
        return { status: 400, body: { error: 'invalid_grant', error_description: 'PKCE code_verifier mismatch' } };
      }

      const consumeRes = await db
        .prepare('UPDATE oauth_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL')
        .bind(nowMs, codeHash)
        .run();
      if (!consumeRes?.meta?.changes) {
        await db
          .prepare(
            'UPDATE oauth_tokens SET revoked_at = COALESCE(revoked_at, ?), rotated_at = NULL WHERE user_id = ? AND client_id = ? AND (revoked_at IS NULL OR rotated_at IS NOT NULL)'
          )
          .bind(nowMs, codeRow.user_id, codeRow.client_id)
          .run();
        return { status: 400, body: { error: 'invalid_grant', error_description: 'Authorization code has already been used' } };
      }

      return await issueTokenPairBatch(db, {
        userId: codeRow.user_id,
        clientId: codeRow.client_id,
        familyId: crypto.randomUUID(),
        scope: codeRow.scope,
        resource: codeRow.resource,
        nowMs,
      });
    }

    if (grantType === 'refresh_token') {
      const refreshToken = getParam(formOrJson, 'refresh_token').trim();
      const requestedResource = getParam(formOrJson, 'resource').trim();
      const requestedScope = getParam(formOrJson, 'scope');
      if (!refreshToken) {
        return {
          status: 400,
          body: { error: 'invalid_request', error_description: 'refresh_token is required' },
        };
      }
      const refreshHash = await hashToken(refreshToken);
      const row = await db
        .prepare(
          'SELECT id, user_id, client_id, family_id, scope, resource, refresh_expires_at, revoked_at, rotated_at, leeway_uses FROM oauth_tokens WHERE refresh_token_hash = ?'
        )
        .bind(refreshHash)
        .first();

      if (!row || row.client_id !== clientId) {
        return { status: 400, body: { error: 'invalid_grant', error_description: 'Refresh token is invalid, expired, or revoked' } };
      }

      if (Number(row.refresh_expires_at || 0) <= nowMs) {
        return { status: 400, body: { error: 'invalid_grant', error_description: 'Refresh token has expired' } };
      }
      if (requestedResource) {
        const normReq = normalizeOAuthResource(requestedResource, mcpBaseUrl);
        if (!normReq || normReq !== row.resource) {
          return { status: 400, body: { error: 'invalid_target', error_description: 'resource does not match authorized audience' } };
        }
      }

      const nextScope = normalizeScopes(requestedScope, row.scope);
      if (!nextScope || !isScopeSubset(nextScope, row.scope)) {
        return { status: 400, body: { error: 'invalid_scope', error_description: 'Cannot expand scope on refresh' } };
      }

      const familyId = row.family_id || row.id;

      const tryLeewayAndIssue = async (targetRow) => {
        if (
          targetRow.rotated_at == null ||
          nowMs - Number(targetRow.rotated_at) > OAUTH_REFRESH_LEEWAY_MS
        ) {
          await revokeTokenFamily(db, {
            familyId,
            userId: row.user_id,
            clientId: row.client_id,
            nowMs,
          });
          return {
            status: 400,
            body: { error: 'invalid_grant', error_description: 'Refresh token was already revoked or rotated' },
          };
        }

        const leewayRes = await db
          .prepare(
            'UPDATE oauth_tokens SET leeway_uses = leeway_uses + 1 WHERE id = ? AND revoked_at IS NOT NULL AND rotated_at IS NOT NULL AND leeway_uses < ?'
          )
          .bind(row.id, OAUTH_MAX_LEEWAY_USES)
          .run();

        if (!leewayRes?.meta?.changes) {
          await revokeTokenFamily(db, {
            familyId,
            userId: row.user_id,
            clientId: row.client_id,
            nowMs,
          });
          return {
            status: 400,
            body: { error: 'invalid_grant', error_description: 'Refresh token replay limit exceeded' },
          };
        }

        return await issueTokenPairBatch(db, {
          userId: row.user_id,
          clientId: row.client_id,
          familyId,
          scope: nextScope,
          resource: row.resource,
          nowMs,
          sourceTokenId: row.id,
        });
      };

      // Explicit revocation (rotated_at == null) fails immediately with zero leeway
      if (row.revoked_at !== null) {
        if (row.rotated_at == null) {
          return {
            status: 400,
            body: { error: 'invalid_grant', error_description: 'Refresh token was revoked' },
          };
        }
        return await tryLeewayAndIssue(row);
      }

      const revokeRes = await db
        .prepare('UPDATE oauth_tokens SET revoked_at = ?, rotated_at = ? WHERE id = ? AND revoked_at IS NULL')
        .bind(nowMs, nowMs, row.id)
        .run();

      if (!revokeRes?.meta?.changes) {
        const latest = await db
          .prepare('SELECT revoked_at, rotated_at, leeway_uses FROM oauth_tokens WHERE id = ?')
          .bind(row.id)
          .first();
        if (latest && latest.rotated_at != null) {
          return await tryLeewayAndIssue({ ...row, ...latest });
        }
        return {
          status: 400,
          body: { error: 'invalid_grant', error_description: 'Refresh token was already revoked or rotated' },
        };
      }

      return await issueTokenPairBatch(db, {
        userId: row.user_id,
        clientId: row.client_id,
        familyId,
        scope: nextScope,
        resource: row.resource,
        nowMs,
        sourceTokenId: row.id,
      });
    }

    return {
      status: 400,
      body: {
        error: 'unsupported_grant_type',
        error_description: 'Supported grant types: authorization_code, refresh_token',
      },
    };
  } catch (err) {
    console.error('OAuth token endpoint store error:', err);
    return tempUnavailableResponse();
  }
}

export async function revokeOAuthToken(db, { token, clientId = null, clientSecret = null, nowMs = Date.now() }) {
  if (!db) return tempUnavailableResponse();
  if (typeof token !== 'string' || !token.trim()) return { status: 200, body: { ok: true } };
  try {
    if (clientId) {
      const client = await resolveOAuthClient(db, clientId, { fetchImpl: null, nowMs });
      if (client && !(await verifyConfidentialClientSecret(client, clientSecret))) {
        return { status: 401, body: { error: 'invalid_client', error_description: 'Invalid or missing client_secret' } };
      }
    }
    const tokenHash = await hashToken(token.trim());
    const byToken = await db
      .prepare(
        'SELECT id, family_id, client_id FROM oauth_tokens WHERE access_token_hash = ? OR refresh_token_hash = ?'
      )
      .bind(tokenHash, tokenHash)
      .first();
    if (byToken) {
      if (clientId && byToken.client_id !== clientId) {
        return { status: 200, body: { ok: true } };
      }
      if (!clientId) {
        const owningClient = await resolveOAuthClient(db, byToken.client_id, { fetchImpl: null, nowMs });
        if (owningClient && owningClient.tokenEndpointAuthMethod === 'client_secret_post') {
          return { status: 401, body: { error: 'invalid_client', error_description: 'client_secret is required' } };
        }
      }
      const familyId = byToken.family_id || byToken.id;
      await db
        .prepare(
          'UPDATE oauth_tokens SET revoked_at = COALESCE(revoked_at, ?), rotated_at = NULL WHERE (family_id = ? OR id = ?) AND client_id = ? AND (revoked_at IS NULL OR rotated_at IS NOT NULL)'
        )
        .bind(nowMs, familyId, familyId, byToken.client_id)
        .run();
    }
    return { status: 200, body: { ok: true } };
  } catch (err) {
    console.error('OAuth revoke endpoint store error:', err);
    return tempUnavailableResponse();
  }
}

export async function verifyOAuthAccessToken(
  db,
  rawToken,
  { expectedResource = null, nowMs = Date.now(), ctx = null } = {}
) {
  if (!db) {
    const err = new Error('OAuth store unavailable');
    err.isAuthStoreError = true;
    throw err;
  }
  if (typeof rawToken !== 'string' || !/^st_oauth_[a-f0-9]{24,64}$/.test(rawToken)) {
    return { ok: false, error: 'invalid_token' };
  }
  const accessHash = await hashToken(rawToken);
  let row;
  try {
    row = await db
      .prepare(
        'SELECT t.id AS token_id, t.user_id, t.client_id, t.family_id, t.scope, t.resource, t.expires_at, t.revoked_at, t.rotated_at, t.last_used_at, c.client_name, u.name, u.email, u.image, u.terms_accepted_at, u.legal_version FROM oauth_tokens t JOIN user u ON u.id = t.user_id JOIN oauth_clients c ON c.client_id = t.client_id WHERE t.access_token_hash = ?'
      )
      .bind(accessHash)
      .first();
  } catch (cause) {
    const err = new Error(cause instanceof Error ? cause.message : 'OAuth store lookup failed');
    err.isAuthStoreError = true;
    throw err;
  }

  const inRotationGrace =
    row &&
    row.revoked_at !== null &&
    row.rotated_at !== null &&
    nowMs - Number(row.rotated_at) <= OAUTH_ACCESS_GRACE_MS;

  if (!row || Number(row.expires_at) <= nowMs || (row.revoked_at !== null && !inRotationGrace)) {
    return { ok: false, error: 'invalid_token' };
  }
  if (expectedResource) {
    const got = normalizeBase(row.resource);
    const want = normalizeBase(expectedResource);
    if (got !== want) {
      return { ok: false, error: 'audience_mismatch' };
    }
  }

  if (row.last_used_at == null || nowMs - Number(row.last_used_at) > 300_000) {
    const touch = db
      .prepare('UPDATE oauth_tokens SET last_used_at = ? WHERE id = ?')
      .bind(nowMs, row.token_id)
      .run()
      .catch(() => {});
    if (ctx?.waitUntil) ctx.waitUntil(touch);
  }

  const scopes = new Set(String(row.scope || '').split(/\s+/).filter(Boolean));
  return {
    ok: true,
    session: {
      user: {
        id: row.user_id,
        name: row.name,
        email: row.email,
        image: row.image ?? null,
        termsAcceptedAt: row.terms_accepted_at ?? null,
        legalVersion: row.legal_version ?? null,
      },
      authMethod: 'oauth',
      tokenId: row.token_id,
      familyId: row.family_id || row.token_id,
      clientId: row.client_id,
      clientName: row.client_name,
      scopes,
      resource: row.resource,
    },
  };
}

export async function listUserOAuthGrants(db, userId, nowMs = Date.now()) {
  const res = await db
    .prepare(
      'SELECT t.id, t.client_id, t.family_id, c.client_name, t.scope, t.resource, t.created_at, t.last_used_at, t.expires_at, t.refresh_expires_at FROM oauth_tokens t JOIN oauth_clients c ON c.client_id = t.client_id WHERE t.user_id = ? AND t.revoked_at IS NULL AND COALESCE(t.refresh_expires_at, t.expires_at) > ? ORDER BY t.created_at DESC'
    )
    .bind(userId, nowMs)
    .all();
  const seenFamilies = new Set();
  const out = [];
  for (const r of res?.results ?? []) {
    const fam = r.family_id || r.id;
    if (seenFamilies.has(fam)) continue;
    seenFamilies.add(fam);
    out.push({
      id: r.id,
      clientId: r.client_id,
      clientName: r.client_name,
      scope: r.scope,
      resource: r.resource,
      createdAt: Number(r.created_at),
      lastUsedAt: r.last_used_at == null ? null : Number(r.last_used_at),
      expiresAt: Number(r.expires_at),
      refreshExpiresAt: r.refresh_expires_at == null ? null : Number(r.refresh_expires_at),
    });
  }
  return out;
}

export async function revokeUserOAuthGrant(db, userId, grantId, nowMs = Date.now()) {
  const target = await db
    .prepare('SELECT id, family_id FROM oauth_tokens WHERE id = ? AND user_id = ?')
    .bind(grantId, userId)
    .first();
  if (!target) return false;
  const familyId = target.family_id || target.id;
  const res = await db
    .prepare(
      'UPDATE oauth_tokens SET revoked_at = COALESCE(revoked_at, ?), rotated_at = NULL WHERE (family_id = ? OR id = ?) AND user_id = ? AND (revoked_at IS NULL OR rotated_at IS NOT NULL)'
    )
    .bind(nowMs, familyId, familyId, userId)
    .run();
  return Boolean(res?.meta?.changes);
}
