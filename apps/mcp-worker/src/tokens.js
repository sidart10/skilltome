import { generateMcpToken, hashToken } from './auth.js';

const MAX_ACTIVE_TOKENS = 10;

function stripControlChars(str) {
  return String(str).replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim();
}

export async function createPersonalMcpToken(db, user, rawName, nowMs = Date.now()) {
  if (rawName !== undefined && rawName !== null && typeof rawName !== 'string') {
    return { ok: false, status: 400, error: 'Token name must be a string' };
  }
  const name = stripControlChars(rawName ?? 'Personal MCP') || 'Personal MCP';
  if (name.length < 2 || name.length > 48) {
    return { ok: false, status: 400, error: 'Token name must be 2-48 characters' };
  }

  const id = crypto.randomUUID();
  const token = generateMcpToken();
  const tokenPrefix = token.slice(0, 12);
  const tokenHash = await hashToken(token);

  // Atomic guarded INSERT enforces MAX_ACTIVE_TOKENS without read-then-write races
  const res = await db
    .prepare(
      'INSERT INTO mcp_tokens (id, user_id, name, token_prefix, token_hash, last_used_at, revoked_at, created_at) SELECT ?, ?, ?, ?, ?, NULL, NULL, ? WHERE (SELECT COUNT(*) FROM mcp_tokens WHERE user_id = ? AND revoked_at IS NULL) < ?'
    )
    .bind(id, user.id, name, tokenPrefix, tokenHash, nowMs, user.id, MAX_ACTIVE_TOKENS)
    .run();

  if (res?.meta?.changes === 0) {
    return {
      ok: false,
      status: 400,
      error: `Maximum ${MAX_ACTIVE_TOKENS} active MCP tokens reached. Revoke an unused token first.`,
    };
  }

  // Raw token is returned ONCE here and never stored or readable again.
  return {
    ok: true,
    status: 201,
    tokenRecord: {
      id,
      name,
      prefix: tokenPrefix,
      token,
      createdAt: nowMs,
    },
  };
}

export async function listPersonalMcpTokens(db, user) {
  const { results } = await db
    .prepare(
      'SELECT id, name, token_prefix, last_used_at, created_at FROM mcp_tokens WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at DESC'
    )
    .bind(user.id)
    .all();

  return (results || []).map((row) => ({
    id: row.id,
    name: row.name,
    prefix: row.token_prefix,
    lastUsedAt: row.last_used_at ?? null,
    createdAt: row.created_at,
  }));
}

export async function revokePersonalMcpToken(db, user, tokenId, nowMs = Date.now()) {
  const id = String(tokenId || '').trim();
  if (!id) {
    return { ok: false, status: 400, error: 'Token id is required' };
  }
  const res = await db
    .prepare(
      'UPDATE mcp_tokens SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL'
    )
    .bind(nowMs, id, user.id)
    .run();
  if (res?.meta?.changes === 0) {
    return { ok: false, status: 404, error: 'Token not found or already revoked' };
  }
  return { ok: true, status: 200, revokedId: id };
}
