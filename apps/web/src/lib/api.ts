export const API_BASE = 'https://mcp.skilltome.xyz';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  image?: string | null;
  termsAcceptedAt?: number | null;
  legalVersion?: string | null;
}

export interface AuthProviders {
  emailPassword: boolean;
  github: boolean;
  google: boolean;
}

export type LifecycleStatus =
  | 'active'
  | 'drift-hold'
  | 'quarantined'
  | 'tombstoned'
  | 'removed';

export interface KitItemStatus {
  id: string;
  status: LifecycleStatus;
  reason?: string | null;
  effectiveAt?: number | null;
  supersededBy?: string | null;
  heldCommit?: string | null;
  advice?: string | null;
}

export interface CloudKit {
  id: string;
  slug: string;
  name: string;
  badge?: string;
  tagline?: string;
  artifactSeed?: string;
  isPublic: boolean;
  isCurated?: boolean;
  ownerName?: string;
  shareUrl: string;
  abilityIds: string[];
  items: any[];
  itemStatuses?: KitItemStatus[];
  updatedAt: number;
}

export interface McpTokenInfo {
  id: string;
  name: string;
  prefix: string;
  lastUsedAt: number | null;
  createdAt: number;
  token?: string;
}

export interface SubmissionRecord {
  id: string;
  abilityId: string;
  repo: string;
  path: string;
  type: string;
  category: string;
  license: string;
  displayName: string;
  tagline: string;
  status: string;
  githubIssueUrl: string | null;
  fallbackIssueUrl?: string | null;
  notes: string | null;
  createdAt: number;
}

export interface OAuthGrantInfo {
  id: string;
  clientId: string;
  clientName: string;
  scope: string;
  resource: string;
  createdAt: number;
  lastUsedAt: number | null;
  expiresAt: number;
  refreshExpiresAt?: number | null;
}

export interface OAuthConsentContext {
  clientId: string;
  clientName: string;
  redirectHost: string;
  scope: string;
  scopes: string[];
  resource: string;
}

async function apiJson(path: string, init: RequestInit = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    credentials: 'include',
    headers: {
      accept: 'application/json',
      ...(init.body ? { 'content-type': 'application/json' } : {}),
      ...(init.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || data?.message || `Request failed (HTTP ${res.status})`);
  }
  return data;
}

const MY_KIT_STORAGE_KEY = 'skilltome-my-kit';
const ME_CACHE_TTL_MS = 5_000;
export interface FetchMeResult {
  authenticated: boolean;
  user: AuthUser | null;
  transientError?: boolean;
}
let meInFlight: Promise<FetchMeResult> | null = null;
let meCached: { at: number; value: FetchMeResult } | null = null;
let meCacheGen = 0;

function invalidateMeCache() {
  meCacheGen += 1;
  meInFlight = null;
  meCached = null;
}

async function fetchMeOnce(): Promise<{ ok: true; value: FetchMeResult } | { ok: false; transient: boolean }> {
  try {
    const res = await fetch(`${API_BASE}/api/v1/me`, {
      credentials: 'include',
      headers: { accept: 'application/json' },
    });
    if (res.status >= 500 || res.status === 429) {
      return { ok: false, transient: true };
    }
    if (!res.ok) {
      return { ok: false, transient: false };
    }
    const data = await res.json().catch(() => null);
    if (!data || typeof data !== 'object' || Array.isArray(data) || typeof data.authenticated !== 'boolean') {
      return { ok: false, transient: true };
    }
    return {
      ok: true,
      value: {
        authenticated: Boolean(data.authenticated && data.user),
        user: data.user ?? null,
      },
    };
  } catch {
    return { ok: false, transient: true };
  }
}

export async function fetchMe(force = false): Promise<FetchMeResult> {
  if (!force && meCached && Date.now() - meCached.at < ME_CACHE_TTL_MS) {
    return meCached.value;
  }
  if (!force && meInFlight) {
    return meInFlight;
  }
  const gen = meCacheGen;
  const previousUser = meCached?.value.authenticated ? meCached.value : null;
  const req = (async (): Promise<FetchMeResult> => {
    let attempt = await fetchMeOnce();
    if (!attempt.ok && attempt.transient) {
      await new Promise((r) => setTimeout(r, 500));
      attempt = await fetchMeOnce();
    }
    if (attempt.ok) {
      if (gen === meCacheGen) {
        meCached = { at: Date.now(), value: attempt.value };
      }
      return attempt.value;
    }
    if (attempt.transient) {
      if (gen === meCacheGen && previousUser) {
        return { ...previousUser, transientError: true };
      }
      return { authenticated: false, user: null, transientError: true };
    }
    const signedOut: FetchMeResult = { authenticated: false, user: null };
    if (gen === meCacheGen) {
      meCached = { at: Date.now(), value: signedOut };
    }
    return signedOut;
  })().finally(() => {
    if (meInFlight === req) meInFlight = null;
  });
  meInFlight = req;
  return req;
}

let consentInFlight: Promise<{ termsAcceptedAt: number; legalVersion: string }> | null = null;

export async function recordLegalConsent(legalVersion: string): Promise<{ termsAcceptedAt: number; legalVersion: string }> {
  if (consentInFlight) return consentInFlight;
  consentInFlight = (async () => {
    invalidateMeCache();
    const data = await apiJson('/api/v1/account/consent', {
      method: 'POST',
      body: JSON.stringify({ accepted: true, legalVersion }),
    });
    return { termsAcceptedAt: Number(data.termsAcceptedAt), legalVersion: String(data.legalVersion) };
  })().finally(() => {
    consentInFlight = null;
  });
  return consentInFlight;
}

export async function deleteAccount(): Promise<void> {
  await apiJson('/api/v1/account', {
    method: 'DELETE',
    body: JSON.stringify({ confirm: 'DELETE' }),
  });
  invalidateMeCache();
  try {
    localStorage.removeItem(MY_KIT_STORAGE_KEY);
    sessionStorage.removeItem('skilltome-consent-pending');
  } catch {}
}

export async function fetchProviders(): Promise<AuthProviders> {
  try {
    const data = await apiJson('/api/v1/auth/providers');
    return {
      emailPassword: data?.emailPassword === true,
      github: Boolean(data?.github),
      google: Boolean(data?.google),
    };
  } catch {
    return { emailPassword: false, github: false, google: false };
  }
}

export async function signInEmail(email: string, password: string) {
  return apiJson('/api/auth/sign-in/email', {
    method: 'POST',
    body: JSON.stringify({ email, password }),
  });
}

export async function signUpEmail(name: string, email: string, password: string) {
  return apiJson('/api/auth/sign-up/email', {
    method: 'POST',
    body: JSON.stringify({ name, email, password }),
  });
}

export async function signOut() {
  try {
    await apiJson('/api/auth/sign-out', { method: 'POST', body: JSON.stringify({}) });
  } catch {
    // Clear local state regardless
  } finally {
    invalidateMeCache();
    try {
      localStorage.removeItem(MY_KIT_STORAGE_KEY);
      sessionStorage.removeItem('skilltome-consent-pending');
    } catch {}
  }
}

export function safeIssueUrl(url: string | null | undefined): string | null {
  if (!url || typeof url !== 'string') return null;
  try {
    const parsed = new URL(url);
    if (
      parsed.protocol === 'https:' &&
      parsed.hostname === 'github.com' &&
      parsed.pathname.startsWith('/sidart10/skilltome/issues/')
    ) {
      return parsed.toString();
    }
  } catch {}
  return null;
}

const ALLOWED_OAUTH_HOSTS = new Set([
  'github.com',
  'accounts.google.com',
  'mcp.skilltome.xyz',
]);

export async function startSocialSignIn(provider: 'github' | 'google') {
  const callbackURL = typeof window !== 'undefined' ? window.location.href : 'https://skilltome.xyz/account';
  const data = await apiJson('/api/auth/sign-in/social', {
    method: 'POST',
    body: JSON.stringify({ provider, callbackURL }),
  });
  if (!data?.url || typeof window === 'undefined') {
    throw new Error('OAuth provider did not return a sign-in URL.');
  }
  const parsed = new URL(String(data.url));
  const isLoopback =
    import.meta.env?.DEV === true &&
    (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
  if (
    (parsed.protocol === 'https:' && ALLOWED_OAUTH_HOSTS.has(parsed.hostname)) ||
    (parsed.protocol === 'http:' && isLoopback)
  ) {
    window.location.assign(parsed.toString());
  } else {
    throw new Error('Blocked unexpected OAuth redirect URL.');
  }
}

export async function fetchCloudKit(): Promise<CloudKit> {
  const data = await apiJson('/api/v1/kit');
  return data.kit;
}

export async function addCloudKitItem(abilityId: string): Promise<CloudKit> {
  const data = await apiJson('/api/v1/kit/items', {
    method: 'POST',
    body: JSON.stringify({ abilityId }),
  });
  return data.kit;
}

export async function removeCloudKitItem(abilityId: string): Promise<CloudKit> {
  const data = await apiJson(`/api/v1/kit/items/${encodeURIComponent(abilityId)}`, {
    method: 'DELETE',
  });
  return data.kit;
}

export async function swapCloudKitItem(oldId: string, newId: string): Promise<CloudKit> {
  await addCloudKitItem(newId);
  return removeCloudKitItem(oldId);
}

export async function mergeCloudKit(abilityIds: string[]): Promise<{ added: number; kit: CloudKit }> {
  const data = await apiJson('/api/v1/kit/merge', {
    method: 'POST',
    body: JSON.stringify({ abilityIds }),
  });
  return { added: Number(data?.added ?? 0), kit: data.kit };
}

export async function updateCloudKit(patch: { name?: string; isPublic?: boolean }): Promise<CloudKit> {
  const data = await apiJson('/api/v1/kit', {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
  return data.kit;
}

export async function fetchPublicKit(slug: string): Promise<CloudKit | null> {
  try {
    const res = await fetch(`${API_BASE}/api/v1/kits/${encodeURIComponent(slug)}`, {
      headers: { accept: 'application/json' },
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data?.kit ?? null;
  } catch {
    return null;
  }
}

export async function listTokens(): Promise<McpTokenInfo[]> {
  const data = await apiJson('/api/v1/tokens');
  return Array.isArray(data?.tokens) ? data.tokens : [];
}

export async function createToken(name: string): Promise<McpTokenInfo> {
  const data = await apiJson('/api/v1/tokens', {
    method: 'POST',
    body: JSON.stringify({ name }),
  });
  return data.token;
}

export async function revokeToken(id: string): Promise<void> {
  await apiJson(`/api/v1/tokens/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function submitAbilityInApp(manifest: Record<string, unknown>): Promise<SubmissionRecord> {
  const data = await apiJson('/api/v1/submissions', {
    method: 'POST',
    body: JSON.stringify({ manifest }),
  });
  return data.submission;
}

export async function listMySubmissions(): Promise<SubmissionRecord[]> {
  const data = await apiJson('/api/v1/submissions');
  return Array.isArray(data?.submissions) ? data.submissions : [];
}

export async function fetchOAuthContext(queryString: string): Promise<OAuthConsentContext> {
  return apiJson(`/api/v1/oauth/context${queryString}`);
}

export async function approveOAuthRequest(
  params: Record<string, string>,
  decision: 'approve' | 'deny'
): Promise<{ redirectUrl: string }> {
  return apiJson('/api/v1/oauth/approve', {
    method: 'POST',
    body: JSON.stringify({ ...params, decision }),
  });
}

export async function listOAuthGrants(): Promise<OAuthGrantInfo[]> {
  const data = await apiJson('/api/v1/oauth/grants');
  return Array.isArray(data?.grants) ? data.grants : [];
}

export async function revokeOAuthGrant(id: string): Promise<void> {
  await apiJson(`/api/v1/oauth/grants/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function notifyAuthChanged(user: AuthUser | null) {
  invalidateMeCache();
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('skilltome-auth-changed', { detail: { user } }));
  }
}
