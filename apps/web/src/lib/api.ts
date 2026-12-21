export const API_BASE = 'https://mcp.skilltome.xyz';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  image?: string | null;
}

export interface AuthProviders {
  emailPassword: boolean;
  github: boolean;
  google: boolean;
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

export async function fetchMe(): Promise<{ authenticated: boolean; user: AuthUser | null }> {
  try {
    const data = await apiJson('/api/v1/me');
    return {
      authenticated: Boolean(data?.authenticated && data?.user),
      user: data?.user ?? null,
    };
  } catch {
    return { authenticated: false, user: null };
  }
}

export async function fetchProviders(): Promise<AuthProviders> {
  try {
    const data = await apiJson('/api/v1/auth/providers');
    return {
      emailPassword: data?.emailPassword !== false,
      github: Boolean(data?.github),
      google: Boolean(data?.google),
    };
  } catch {
    return { emailPassword: true, github: false, google: false };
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

export async function startSocialSignIn(provider: 'github' | 'google') {
  const callbackURL = typeof window !== 'undefined' ? window.location.href : 'https://skilltome.xyz/account';
  const data = await apiJson('/api/auth/sign-in/social', {
    method: 'POST',
    body: JSON.stringify({ provider, callbackURL }),
  });
  if (data?.url && typeof window !== 'undefined') {
    const parsed = new URL(String(data.url));
    const isLoopback = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
    if (parsed.protocol === 'https:' || (parsed.protocol === 'http:' && isLoopback)) {
      window.location.assign(parsed.toString());
    } else {
      throw new Error('Blocked unexpected OAuth redirect URL.');
    }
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

export function notifyAuthChanged(user: AuthUser | null) {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('skilltome-auth-changed', { detail: { user } }));
  }
}
