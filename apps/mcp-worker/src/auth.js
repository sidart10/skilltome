import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { drizzle } from 'drizzle-orm/d1';
import * as schema from './db-schema.js';

export const PROD_TRUSTED_ORIGIN_PATTERNS = Object.freeze([
  /^https:\/\/skilltome\.xyz$/,
  /^https:\/\/mcp\.skilltome\.xyz$/,
]);

export const DEV_TRUSTED_ORIGIN_PATTERNS = Object.freeze([
  /^https:\/\/[a-z0-9-]+\.skilltome\.pages\.dev$/,
  /^http:\/\/localhost(?::\d+)?$/,
  /^http:\/\/127\.0\.0\.1(?::\d+)?$/,
  /^http:\/\/skilltome\.localhost(?::\d+)?$/,
]);

export const SESSION_EXPIRES_IN_SEC = 60 * 60 * 24 * 90; // 90 days idle window
export const SESSION_UPDATE_AGE_SEC = 60 * 60 * 24; // refresh daily on activity

export const TRUSTED_ORIGIN_PATTERNS = PROD_TRUSTED_ORIGIN_PATTERNS;

export function allowDevOrigins(env = {}) {
  return env?.ALLOW_DEV_ORIGINS === 'true';
}

export function isTrustedOrigin(origin, env = {}) {
  if (!origin || typeof origin !== 'string') return false;
  if (PROD_TRUSTED_ORIGIN_PATTERNS.some((re) => re.test(origin))) return true;
  if (allowDevOrigins(env) && DEV_TRUSTED_ORIGIN_PATTERNS.some((re) => re.test(origin))) {
    return true;
  }
  return false;
}

export function isProductionBaseUrl(baseURL) {
  try {
    const parsed = new URL(baseURL);
    return (
      parsed.protocol === 'https:' &&
      (parsed.hostname === 'mcp.skilltome.xyz' || parsed.hostname.endsWith('.skilltome.xyz'))
    );
  } catch {
    return false;
  }
}

export function isEmailPasswordEnabled(env = {}) {
  return env?.ALLOW_EMAIL_PASSWORD === 'true';
}

export function getEnabledProviders(env = {}) {
  return {
    emailPassword: isEmailPasswordEnabled(env),
    github: Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET),
    google: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
  };
}

export function hasBetterAuthSessionCookie(cookieHeader) {
  if (!cookieHeader || typeof cookieHeader !== 'string') return false;
  return /(?:^|;\s*)(?:__Secure-)?better-auth\.session_token=/.test(cookieHeader);
}

/**
 * Generates a high-entropy personal MCP bearer token (`st_live_<hex>`).
 * The raw token is returned once on creation; only SHA-256 hash is persisted in D1.
 */
export function generateMcpToken() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return `st_live_${hex}`;
}

export async function hashToken(rawToken) {
  const data = new TextEncoder().encode(String(rawToken || ''));
  const digest = await crypto.subtle.digest('SHA-256', data);
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

/**
 * Per-request Better Auth factory scoped to the Cloudflare D1 binding.
 * Never hoist Better Auth or Drizzle to module scope in Workers.
 */
export function createAuth(env, ctx = null) {
  if (!env?.TELEMETRY_DB) {
    throw new Error('TELEMETRY_DB binding is required for Better Auth');
  }
  if (!env?.BETTER_AUTH_SECRET) {
    throw new Error('BETTER_AUTH_SECRET is required for Better Auth');
  }

  const baseURL = String(env.BETTER_AUTH_URL || env.MCP_BASE_URL || 'https://mcp.skilltome.xyz').replace(
    /\/+$/,
    ''
  );
  const publicBaseUrl = String(env.PUBLIC_BASE_URL || 'https://skilltome.xyz').replace(/\/+$/, '');
  const isProd = isProductionBaseUrl(baseURL);
  const devOriginsAllowed = allowDevOrigins(env);

  const socialProviders = {};
  if (env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET) {
    socialProviders.github = {
      clientId: env.GITHUB_CLIENT_ID,
      clientSecret: env.GITHUB_CLIENT_SECRET,
    };
  }
  if (env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET) {
    socialProviders.google = {
      clientId: env.GOOGLE_CLIENT_ID,
      clientSecret: env.GOOGLE_CLIENT_SECRET,
    };
  }

  const db = drizzle(env.TELEMETRY_DB, { schema });

  const trustedOrigins = ['https://skilltome.xyz', 'https://mcp.skilltome.xyz'];
  if (devOriginsAllowed) {
    trustedOrigins.push(
      'https://*.skilltome.pages.dev',
      'http://localhost:4321',
      'http://127.0.0.1:4321',
      'http://skilltome.localhost'
    );
  }

  return betterAuth({
    database: drizzleAdapter(db, {
      provider: 'sqlite',
      schema,
    }),
    secret: env.BETTER_AUTH_SECRET,
    baseURL,
    session: {
      expiresIn: SESSION_EXPIRES_IN_SEC,
      updateAge: SESSION_UPDATE_AGE_SEC,
    },
    emailAndPassword: {
      enabled: isEmailPasswordEnabled(env),
      minPasswordLength: 8,
    },
    account: {
      encryptOAuthTokens: true,
    },
    onAPIError: {
      errorURL: `${publicBaseUrl}/account`,
    },
    ...(Object.keys(socialProviders).length > 0 ? { socialProviders } : {}),
    rateLimit: {
      enabled: true,
      window: 60,
      max: 20,
      storage: 'database',
    },
    trustedOrigins,
    advanced: {
      ...(ctx?.waitUntil
        ? {
            backgroundTasks: {
              handler: (promise) => {
                ctx.waitUntil(promise);
              },
            },
          }
        : {}),
      ipAddress: {
        ipAddressHeaders: ['cf-connecting-ip'],
      },
      crossSubDomainCookies: {
        enabled: isProd,
        ...(isProd ? { domain: '.skilltome.xyz' } : {}),
      },
      defaultCookieAttributes: {
        secure: isProd,
        httpOnly: true,
        // skilltome.xyz and mcp.skilltome.xyz share the registrable domain, so Lax keeps
        // cross-subdomain session cookies working while blocking cross-site CSRF posts.
        sameSite: 'lax',
        ...(isProd ? { domain: '.skilltome.xyz' } : {}),
      },
    },
  });
}

function parseAuthorizationHeader(request) {
  const authHeader = request.headers.get('authorization');
  if (!authHeader) return { present: false, kind: null, token: null };
  const match = authHeader.match(/^Bearer\s+((st_live_|st_oauth_)[a-f0-9]{24,64})$/);
  if (!match) return { present: true, kind: 'invalid', token: null };
  return {
    present: true,
    kind: match[2] === 'st_oauth_' ? 'oauth' : 'token',
    token: match[1],
  };
}

/**
 * Resolves the authenticated Skilltome user from:
 *   1. `Authorization: Bearer st_live_...` personal MCP token (D1 `mcp_tokens`)
 *   2. `Authorization: Bearer st_oauth_...` OAuth 2.1 access token (ONLY when `options.allowOAuth === true`)
 *   3. Better Auth session cookie (`createAuth(env).api.getSession`)
 * If an Authorization header is present but invalid, do NOT fall back to cookies.
 * Rethrows verifier/D1 outages with `err.isAuthStoreError = true` so callers answer `503` (never `401`).
 */
export async function resolveAuthenticatedUser(request, env, options = {}) {
  if (typeof options.resolveAuth === 'function') {
    const resolved = await options.resolveAuth(request, env);
    if (resolved !== undefined) {
      if (
        Array.isArray(resolved?.setCookies) &&
        resolved.setCookies.length > 0 &&
        typeof options.onSetCookies === 'function'
      ) {
        options.onSetCookies(resolved.setCookies);
      }
      return resolved;
    }
  }

  const db = env?.TELEMETRY_DB;
  const authHeader = parseAuthorizationHeader(request);
  if (authHeader.present) {
    if (!authHeader.token) return null;
    if (!db) {
      const err = new Error('Authentication database binding unavailable');
      err.isAuthStoreError = true;
      throw err;
    }

    if (authHeader.kind === 'oauth') {
      if (options.allowOAuth !== true) return null;
      const { verifyOAuthAccessToken } = await import('./oauth.js');
      const verified = await verifyOAuthAccessToken(db, authHeader.token, {
        expectedResource: options.expectedResource ?? null,
        nowMs: options.nowMs ?? Date.now(),
        ctx: options.ctx ?? null,
      });
      if (!verified.ok) {
        if (options.onAuthFailure) options.onAuthFailure(verified.error);
        return null;
      }
      return verified.session;
    }

    const tokenHash = await hashToken(authHeader.token);
    let row = null;
    try {
      try {
        row = await db
          .prepare(
            'SELECT t.id AS token_id, t.last_used_at, u.id, u.name, u.email, u.image, u.terms_accepted_at, u.legal_version FROM mcp_tokens t JOIN user u ON u.id = t.user_id WHERE t.token_hash = ? AND t.revoked_at IS NULL'
          )
          .bind(tokenHash)
          .first();
      } catch (err) {
        if (!/no such column/i.test(String(err?.message || ''))) throw err;
        row = await db
          .prepare(
            'SELECT t.id AS token_id, t.last_used_at, u.id, u.name, u.email, u.image FROM mcp_tokens t JOIN user u ON u.id = t.user_id WHERE t.token_hash = ? AND t.revoked_at IS NULL'
          )
          .bind(tokenHash)
          .first();
      }
    } catch (cause) {
      const err = new Error(cause instanceof Error ? cause.message : 'Token lookup failed');
      err.isAuthStoreError = true;
      throw err;
    }
    if (!row) return null;

    const nowMs = options.nowMs ?? Date.now();
    if (row.last_used_at == null || nowMs - Number(row.last_used_at) > 300_000) {
      const touch = db
        .prepare('UPDATE mcp_tokens SET last_used_at = ? WHERE id = ?')
        .bind(nowMs, row.token_id)
        .run()
        .catch(() => {});
      if (options.ctx?.waitUntil) {
        options.ctx.waitUntil(touch);
      }
    }

    return {
      user: {
        id: row.id,
        name: row.name,
        email: row.email,
        image: row.image ?? null,
        termsAcceptedAt: row.terms_accepted_at ?? null,
        legalVersion: row.legal_version ?? null,
      },
      authMethod: 'token',
      tokenId: row.token_id,
    };
  }

  const cookieHeader = request.headers.get('cookie');
  if (db && env?.BETTER_AUTH_SECRET && hasBetterAuthSessionCookie(cookieHeader)) {
    try {
      const auth = createAuth(env, options.ctx ?? null);
      const sessionRes = await auth.api.getSession({
        headers: request.headers,
        returnHeaders: true,
      });
      const sess =
        sessionRes && typeof sessionRes === 'object' && 'response' in sessionRes
          ? sessionRes.response
          : sessionRes;
      const rawHeaders =
        sessionRes && typeof sessionRes === 'object' && 'headers' in sessionRes
          ? sessionRes.headers
          : null;
      const setCookies = rawHeaders
        ? typeof rawHeaders.getSetCookie === 'function'
          ? rawHeaders.getSetCookie()
          : rawHeaders.get('set-cookie')
            ? [rawHeaders.get('set-cookie')]
            : []
        : [];
      if (setCookies.length > 0 && typeof options.onSetCookies === 'function') {
        options.onSetCookies(setCookies);
      }
      if (sess?.user) {
        let termsAcceptedAt = null;
        let legalVersion = null;
        try {
          const extra = await db
            .prepare('SELECT terms_accepted_at, legal_version FROM user WHERE id = ?')
            .bind(sess.user.id)
            .first();
          if (extra) {
            termsAcceptedAt = extra.terms_accepted_at ?? null;
            legalVersion = extra.legal_version ?? null;
          }
        } catch (err) {
          console.error('Failed to load user consent metadata:', err);
        }
        return {
          user: {
            id: sess.user.id,
            name: sess.user.name,
            email: sess.user.email,
            image: sess.user.image ?? null,
            termsAcceptedAt,
            legalVersion,
          },
          authMethod: 'session',
          ...(setCookies.length > 0 ? { setCookies } : {}),
        };
      }
    } catch (err) {
      console.error('Session verification error:', err);
      const statusCode = Number(err?.statusCode ?? err?.status ?? 0);
      const combinedMsg = `${err?.message || ''} ${err?.cause?.message || ''}`;
      if (
        statusCode >= 500 ||
        /D1_|SQLITE_|database|temporarily|network|connection|timeout/i.test(combinedMsg)
      ) {
        const wrapped = new Error('Authentication store temporarily unavailable');
        wrapped.isAuthStoreError = true;
        throw wrapped;
      }
      return null;
    }
  }

  return null;
}
