export const DEFAULT_ANTHROPIC_OIDC_AUDIENCE = 'https://api.anthropic.com';
export const DEFAULT_ANTHROPIC_TOKEN_ENDPOINT = 'https://api.anthropic.com/v1/oauth/token';
const JWT_BEARER_GRANT_TYPE = 'urn:ietf:params:oauth:grant-type:jwt-bearer';

function redactSecretLike(text, secrets = []) {
  let out = String(text ?? '');
  for (const s of secrets) {
    if (typeof s === 'string' && s.length >= 6) {
      out = out.split(s).join('[REDACTED]');
    }
  }
  out = out
    .replace(/sk-ant-[A-Za-z0-9_-]+/g, '[REDACTED]')
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g, '[REDACTED]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/[\r\n\t]+/g, ' ')
    .trim();
  return out.slice(0, 200);
}

function summarizeOAuthError(payload, secrets) {
  if (!payload || typeof payload !== 'object') return '';
  const parts = [];
  if (typeof payload.error === 'string') parts.push(payload.error);
  else if (payload.error && typeof payload.error === 'object') {
    if (typeof payload.error.type === 'string') parts.push(payload.error.type);
    if (typeof payload.error.message === 'string') parts.push(payload.error.message);
  }
  if (typeof payload.error_description === 'string') parts.push(payload.error_description);
  if (typeof payload.message === 'string') parts.push(payload.message);
  return redactSecretLike(parts.join(': '), secrets);
}

/**
 * Exchanges a GitHub Actions OIDC JWT for a short-lived Anthropic OAuth access token
 * (`sk-ant-oat01-...`) via RFC 7523 JWT-bearer federation (`POST /v1/oauth/token`).
 * Never includes JWTs or access tokens in thrown error messages.
 */
export async function exchangeAnthropicOidcToken({
  idTokenRequestUrl,
  idTokenRequestToken,
  organizationId,
  federationRuleId,
  serviceAccountId = '',
  workspaceId = '',
  audience = DEFAULT_ANTHROPIC_OIDC_AUDIENCE,
  tokenEndpoint = DEFAULT_ANTHROPIC_TOKEN_ENDPOINT,
  fetchImpl = globalThis.fetch,
} = {}) {
  const reqUrlRaw = String(idTokenRequestUrl || '').trim();
  const reqToken = String(idTokenRequestToken || '').trim();
  const orgId = String(organizationId || '').trim();
  const ruleId = String(federationRuleId || '').trim();
  const svcId = String(serviceAccountId || '').trim();
  const wsId = String(workspaceId || '').trim();
  const aud = String(audience || DEFAULT_ANTHROPIC_OIDC_AUDIENCE).trim();
  const endpoint = String(tokenEndpoint || DEFAULT_ANTHROPIC_TOKEN_ENDPOINT).trim();

  if (!reqUrlRaw) throw new Error('ACTIONS_ID_TOKEN_REQUEST_URL is required for Anthropic OIDC exchange');
  if (!reqToken) throw new Error('ACTIONS_ID_TOKEN_REQUEST_TOKEN is required for Anthropic OIDC exchange');
  if (!orgId) throw new Error('ANTHROPIC_ORGANIZATION_ID is required for Anthropic OIDC exchange');
  if (!ruleId) throw new Error('ANTHROPIC_FEDERATION_RULE_ID is required for Anthropic OIDC exchange');

  let oidcUrl;
  try {
    oidcUrl = new URL(reqUrlRaw);
  } catch {
    throw new Error('ACTIONS_ID_TOKEN_REQUEST_URL is not a valid URL');
  }
  if (oidcUrl.protocol !== 'https:') {
    throw new Error('ACTIONS_ID_TOKEN_REQUEST_URL must use https:');
  }
  oidcUrl.searchParams.set('audience', aud);

  let parsedEndpoint;
  try {
    parsedEndpoint = new URL(endpoint);
  } catch {
    throw new Error('Anthropic token endpoint is not a valid URL');
  }
  if (parsedEndpoint.protocol !== 'https:') {
    throw new Error('Anthropic token endpoint must use https:');
  }

  const oidcRes = await fetchImpl(oidcUrl.toString(), {
    method: 'GET',
    headers: {
      accept: 'application/json',
      authorization: `Bearer ${reqToken}`,
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!oidcRes.ok) {
    throw new Error(`GitHub OIDC token request failed with HTTP ${oidcRes.status}`);
  }
  let oidcPayload;
  try {
    oidcPayload = await oidcRes.json();
  } catch {
    throw new Error('GitHub OIDC token endpoint returned invalid JSON');
  }
  const assertion = typeof oidcPayload?.value === 'string' ? oidcPayload.value.trim() : '';
  if (!assertion) {
    throw new Error('GitHub OIDC token response missing value');
  }

  const exchangeBody = {
    grant_type: JWT_BEARER_GRANT_TYPE,
    assertion,
    federation_rule_id: ruleId,
    organization_id: orgId,
  };
  if (svcId) exchangeBody.service_account_id = svcId;
  if (wsId) exchangeBody.workspace_id = wsId;

  const tokenRes = await fetchImpl(parsedEndpoint.toString(), {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
    },
    body: JSON.stringify(exchangeBody),
    signal: AbortSignal.timeout(15_000),
  });

  let tokenPayload = null;
  try {
    tokenPayload = await tokenRes.json();
  } catch {
    if (!tokenRes.ok) {
      throw new Error(`Anthropic OIDC token exchange failed with HTTP ${tokenRes.status}`);
    }
    throw new Error('Anthropic OIDC token exchange returned invalid JSON');
  }

  if (!tokenRes.ok) {
    const detail = summarizeOAuthError(tokenPayload, [reqToken, assertion]);
    throw new Error(
      detail
        ? `Anthropic OIDC token exchange failed with HTTP ${tokenRes.status} (${detail})`
        : `Anthropic OIDC token exchange failed with HTTP ${tokenRes.status}`
    );
  }

  const accessToken =
    typeof tokenPayload?.access_token === 'string' ? tokenPayload.access_token.trim() : '';
  if (!accessToken) {
    throw new Error('Anthropic OIDC token exchange response missing access_token');
  }
  const tokenType =
    typeof tokenPayload?.token_type === 'string' && tokenPayload.token_type.trim()
      ? tokenPayload.token_type.trim()
      : 'Bearer';
  const expiresIn =
    typeof tokenPayload?.expires_in === 'number' && Number.isFinite(tokenPayload.expires_in)
      ? tokenPayload.expires_in
      : null;

  return { accessToken, tokenType, expiresIn };
}

const REQUIRED_OIDC_ENV_VARS = [
  'ACTIONS_ID_TOKEN_REQUEST_URL',
  'ACTIONS_ID_TOKEN_REQUEST_TOKEN',
  'ANTHROPIC_ORGANIZATION_ID',
  'ANTHROPIC_FEDERATION_RULE_ID',
];

/**
 * Returns true iff all required GitHub Actions OIDC + Anthropic WIF env vars are set.
 */
export function hasOidcEnv(env = process.env) {
  if (!env || typeof env !== 'object') return false;
  return REQUIRED_OIDC_ENV_VARS.every((k) => typeof env[k] === 'string' && env[k].trim().length > 0);
}

/**
 * Creates a single-flight Anthropic Workload Identity OAuth token provider with proactive
 * refresh (`leewayMs` before expiry) and forced refresh support on HTTP 401.
 * Emits `::add-mask::` only when `env.GITHUB_ACTIONS === 'true'` and `onRefresh` is omitted.
 */
export function createOidcTokenProvider({
  initialToken = '',
  initialExpiresAtMs = 0,
  leewayMs = 90_000,
  defaultTtlMs = 480_000,
  env = process.env,
  fetchImpl = globalThis.fetch,
  nowFn = () => Date.now(),
  onRefresh = null,
} = {}) {
  let accessToken = typeof initialToken === 'string' ? initialToken.trim() : '';
  let expiresAtMs =
    Number.isFinite(initialExpiresAtMs) && initialExpiresAtMs > 0
      ? initialExpiresAtMs
      : accessToken
        ? nowFn() + defaultTtlMs
        : 0;
  let refreshPromise = null;

  async function doRefresh() {
    const result = await exchangeAnthropicOidcToken({
      idTokenRequestUrl: env.ACTIONS_ID_TOKEN_REQUEST_URL,
      idTokenRequestToken: env.ACTIONS_ID_TOKEN_REQUEST_TOKEN,
      organizationId: env.ANTHROPIC_ORGANIZATION_ID,
      federationRuleId: env.ANTHROPIC_FEDERATION_RULE_ID,
      serviceAccountId: env.ANTHROPIC_SERVICE_ACCOUNT_ID,
      workspaceId: env.ANTHROPIC_WORKSPACE_ID,
      audience: env.ANTHROPIC_OIDC_AUDIENCE || DEFAULT_ANTHROPIC_OIDC_AUDIENCE,
      fetchImpl,
    });
    const ttlMs =
      typeof result.expiresIn === 'number' && Number.isFinite(result.expiresIn) && result.expiresIn > 0
        ? result.expiresIn * 1000
        : defaultTtlMs;
    accessToken = result.accessToken;
    expiresAtMs = nowFn() + ttlMs;
    if (typeof onRefresh === 'function') {
      onRefresh(result);
    } else if (env.GITHUB_ACTIONS === 'true') {
      process.stdout.write(`::add-mask::${result.accessToken}\n`);
      process.stderr.write(
        `[skilltome-oidc] Refreshed Anthropic ${result.tokenType} token (prefix=${result.accessToken.slice(0, 12)}..., expires_in=${result.expiresIn ?? 'unknown'}s)\n`
      );
    }
    return accessToken;
  }

  return {
    async getToken({ forceRefresh = false } = {}) {
      if (!forceRefresh && accessToken && expiresAtMs > nowFn() + leewayMs) {
        return accessToken;
      }
      if (!refreshPromise) {
        refreshPromise = doRefresh().finally(() => {
          refreshPromise = null;
        });
      }
      return refreshPromise;
    },
  };
}
