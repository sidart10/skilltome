import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMemoryD1 } from '../src/telemetry.js';
import { createWorkerHandler } from '../src/worker.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const catalog = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, '../../web/src/data/catalog.json'), 'utf8')
);

function generatePkce() {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

function makeEnv(db, users = [], opts = {}) {
  for (const u of users) db.users.set(u.id, u);
  let activeSessionUser = users[0] ?? null;
  const worker = createWorkerHandler({
    catalog,
    now: opts.now ?? (() => Date.parse('2026-12-21T16:00:00Z')),
    fetchImpl: opts.fetchImpl,
    resolveAuth: (req) => {
      if (req.headers.get('authorization')) return undefined; // run real bearer/OAuth verification
      const cookie = req.headers.get('cookie') || '';
      const m = cookie.match(/session=([^;]+)/);
      if (!m) return null;
      const u = db.users.get(m[1]);
      return u ? { user: u, authMethod: 'session' } : null;
    },
  });
  return {
    worker,
    env: {
      TELEMETRY_DB: db,
      PUBLIC_BASE_URL: 'https://skilltome.xyz',
      MCP_BASE_URL: 'https://mcp.skilltome.xyz',
      BETTER_AUTH_SECRET: 'test-only-secret-not-real-0123456789abcdef',
    },
    setActiveUser(u) {
      activeSessionUser = u;
    },
    getActiveUser() {
      return activeSessionUser;
    },
  };
}

describe('@skilltome/mcp-worker — OAuth 2.1, Streamable HTTP & per-call logs', () => {
  const ALICE = { id: 'usr_alice', name: 'Alice', email: 'alice@example.com' };
  const BOB = { id: 'usr_bob', name: 'Bob', email: 'bob@example.com' };

  it('serves RFC 9728 & RFC 8414 discovery docs with CORS * and 1-hour cache', async () => {
    const db = createMemoryD1();
    const { worker, env } = makeEnv(db, [ALICE]);

    for (const p of [
      '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-protected-resource/mcp',
      '/.well-known/oauth-protected-resource/mcp/personal',
      '/.well-known/oauth-authorization-server',
    ]) {
      const res = await worker.fetch(new Request(`https://mcp.skilltome.xyz${p}`), env);
      assert.equal(res.status, 200, p);
      assert.equal(res.headers.get('access-control-allow-origin'), '*');
      assert.match(res.headers.get('cache-control') || '', /max-age=3600/);
      const body = await res.json();
      if (p.includes('authorization-server')) {
        assert.equal(body.issuer, 'https://mcp.skilltome.xyz');
        assert.deepEqual(body.code_challenge_methods_supported, ['S256']);
        assert.equal(body.client_id_metadata_document_supported, true);
      } else {
        assert.deepEqual(body.authorization_servers, ['https://mcp.skilltome.xyz']);
        assert.equal(
          body.resource,
          p.endsWith('/mcp') ? 'https://mcp.skilltome.xyz/mcp' : 'https://mcp.skilltome.xyz/mcp/personal'
        );
      }
    }
  });

  it('runs full DCR → PKCE S256 → Consent → Token → MCP → Scope → Replay → Refresh → Revoke → REST isolation', async () => {
    const db = createMemoryD1();
    const { worker, env } = makeEnv(db, [ALICE, BOB]);
    const itemA = catalog.items[0].id;

    // 1. Register client via DCR (reject invalid redirect URIs)
    const badDcr = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/oauth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ client_name: 'Bad', redirect_uris: ['http://evil.example/cb'] }),
      }),
      env
    );
    assert.equal(badDcr.status, 400);

    const dcrRes = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/oauth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          client_name: 'QA MCP Client',
          redirect_uris: ['http://127.0.0.1:6276/oauth/callback'],
          token_endpoint_auth_method: 'none',
        }),
      }),
      env
    );
    assert.equal(dcrRes.status, 201);
    const client = await dcrRes.json();
    assert.match(client.client_id, /^st_cid_/);

    // 2. GET /oauth/authorize redirects to storefront consent UI
    const pkce = generatePkce();
    const authUrl = new URL('https://mcp.skilltome.xyz/oauth/authorize');
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('client_id', client.client_id);
    authUrl.searchParams.set('redirect_uri', 'http://127.0.0.1:6276/oauth/callback');
    authUrl.searchParams.set('code_challenge', pkce.challenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    authUrl.searchParams.set('scope', 'kit:read kit:write');
    authUrl.searchParams.set('resource', 'https://mcp.skilltome.xyz/mcp/personal');
    authUrl.searchParams.set('state', 'xyz123');

    const redirRes = await worker.fetch(new Request(authUrl.toString()), env);
    assert.equal(redirRes.status, 302);
    assert.ok((redirRes.headers.get('location') || '').startsWith('https://skilltome.xyz/oauth/authorize?'));

    // 3. Approve as Alice
    const approveRes = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/oauth/approve', {
        method: 'POST',
        headers: {
          cookie: 'session=usr_alice',
          origin: 'https://skilltome.xyz',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          response_type: 'code',
          client_id: client.client_id,
          redirect_uri: 'http://127.0.0.1:6276/oauth/callback',
          code_challenge: pkce.challenge,
          code_challenge_method: 'S256',
          scope: 'kit:read kit:write',
          resource: 'https://mcp.skilltome.xyz/mcp/personal',
          state: 'xyz123',
          decision: 'approve',
        }),
      }),
      env
    );
    assert.equal(approveRes.status, 200);
    const { redirectUrl } = await approveRes.json();
    const cbUrl = new URL(redirectUrl);
    const code = cbUrl.searchParams.get('code');
    assert.equal(cbUrl.searchParams.get('state'), 'xyz123');
    assert.match(code, /^st_code_/);

    // 4. Exchange code for tokens (wrong verifier fails)
    const badTok = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/oauth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          client_id: client.client_id,
          redirect_uri: 'http://127.0.0.1:6276/oauth/callback',
          code_verifier: generatePkce().verifier,
        }),
      }),
      env
    );
    assert.equal(badTok.status, 400);

    const tokRes = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/oauth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          client_id: client.client_id,
          redirect_uri: 'http://127.0.0.1:6276/oauth/callback',
          code_verifier: pkce.verifier,
        }),
      }),
      env
    );
    assert.equal(tokRes.status, 200);
    const tokJson = await tokRes.json();
    assert.match(tokJson.access_token, /^st_oauth_/);
    assert.match(tokJson.refresh_token, /^st_rt_/);

    // 5. OAuth token MUST be rejected on REST routes (/api/v1/me reports unauthenticated: false)
    const restMe = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/me', {
        headers: { authorization: `Bearer ${tokJson.access_token}` },
      }),
      env
    );
    assert.equal(restMe.status, 200);
    const restMeBody = await restMe.json();
    assert.equal(restMeBody.authenticated, false);
    assert.equal(restMeBody.user, null);

    // 6. Audience mismatch rejected on /mcp (token issued for /mcp/personal)
    const wrongAud = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/mcp', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${tokJson.access_token}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      }),
      env
    );
    assert.equal(wrongAud.status, 401);

    // 7. Full MCP personal Kit flow works for Alice
    const saveRes = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/mcp/personal', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${tokJson.access_token}`,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'save_to_kit', arguments: { id: itemA } },
        }),
      }),
      env
    );
    assert.equal(saveRes.status, 200);
    const saveBody = await saveRes.json();
    assert.deepEqual(saveBody.result.structuredContent.abilityIds, [itemA]);

    // 8. Code replay revokes previously issued tokens for user+client
    const replayRes = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/oauth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          client_id: client.client_id,
          redirect_uri: 'http://127.0.0.1:6276/oauth/callback',
          code_verifier: pkce.verifier,
        }),
      }),
      env
    );
    assert.equal(replayRes.status, 400);

    const revokedUse = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/mcp/personal', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${tokJson.access_token}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' }),
      }),
      env
    );
    assert.equal(revokedUse.status, 401);

    // 9. Read-only kit:read scope refuses save_to_kit with 403 insufficient_scope
    const pkceRo = generatePkce();
    const roApprove = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/oauth/approve', {
        method: 'POST',
        headers: {
          cookie: 'session=usr_bob',
          origin: 'https://skilltome.xyz',
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          response_type: 'code',
          client_id: client.client_id,
          redirect_uri: 'http://127.0.0.1:6276/oauth/callback',
          code_challenge: pkceRo.challenge,
          code_challenge_method: 'S256',
          scope: 'kit:read',
          resource: 'https://mcp.skilltome.xyz/mcp/personal',
          decision: 'approve',
        }),
      }),
      env
    );
    const roCode = new URL((await roApprove.json()).redirectUrl).searchParams.get('code');
    const roTok = await (
      await worker.fetch(
        new Request('https://mcp.skilltome.xyz/oauth/token', {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'authorization_code',
            code: roCode,
            client_id: client.client_id,
            redirect_uri: 'http://127.0.0.1:6276/oauth/callback',
            code_verifier: pkceRo.verifier,
          }),
        }),
        env
      )
    ).json();

    const roWrite = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/mcp/personal', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${roTok.access_token}`,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: { name: 'save_to_kit', arguments: { id: itemA } },
        }),
      }),
      env
    );
    assert.equal(roWrite.status, 403);
    assert.match(roWrite.headers.get('www-authenticate') || '', /insufficient_scope/);

    // Bob's Kit must stay empty (cross-tenant isolation from Alice's saved item)
    const bobKit = await (
      await worker.fetch(
        new Request('https://mcp.skilltome.xyz/mcp/personal', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${roTok.access_token}`,
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 5,
            method: 'tools/call',
            params: { name: 'get_my_kit', arguments: {} },
          }),
        }),
        env
      )
    ).json();
    assert.deepEqual(bobKit.result.structuredContent.abilityIds, []);

    // 10. Refresh token rotates pair; revoke invalidates immediately
    const rotRes = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/oauth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: roTok.refresh_token,
          client_id: client.client_id,
        }),
      }),
      env
    );
    assert.equal(rotRes.status, 200);
    const rotated = await rotRes.json();
    assert.notEqual(rotated.access_token, roTok.access_token);

    const revRes = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/oauth/revoke', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: rotated.access_token, client_id: client.client_id }),
      }),
      env
    );
    assert.equal(revRes.status, 200);

    const afterRev = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/mcp/personal', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${rotated.access_token}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 6, method: 'tools/list' }),
      }),
      env
    );
    assert.equal(afterRev.status, 401);

    // 11. Zero-PII & GDPR Art. 17 erasure verification on mcp_call_logs
    assert.ok(db.mcpCallLogs.length >= 6);
    const serializedLogs = JSON.stringify(db.mcpCallLogs);
    assert.equal(serializedLogs.includes('st_oauth_'), false);
    assert.equal(serializedLogs.includes('alice@example.com'), false);
    assert.equal(serializedLogs.includes('bob@example.com'), false);
    assert.ok(
      db.mcpCallLogs.some((l) => l.actor_id === ALICE.id && l.tool_name === 'save_to_kit' && l.auth_kind === 'oauth'),
      'expected OAuth call log actor_id to equal user id for GDPR erasure'
    );
    assert.ok(
      db.mcpCallLogs.some((l) => l.actor_id === BOB.id),
      'expected Bob call logs to be recorded under Bob user id'
    );

    const delAlice = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/account', {
        method: 'DELETE',
        headers: {
          cookie: 'session=usr_alice',
          origin: 'https://skilltome.xyz',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ confirm: 'DELETE' }),
      }),
      env
    );
    assert.equal(delAlice.status, 200);
    assert.equal(
      db.mcpCallLogs.some((l) => l.actor_id === ALICE.id),
      false,
      'DELETE /api/v1/account must erase all mcp_call_logs rows for the deleted user'
    );
    assert.ok(
      db.mcpCallLogs.some((l) => l.actor_id === BOB.id),
      'DELETE /api/v1/account must preserve other users mcp_call_logs rows'
    );
  });

  it('supports CIMD resolution, enforces Streamable HTTP 405/415/400/batch rules, and returns 503 on D1 auth outage', async () => {
    const db = createMemoryD1();
    const cimdId = 'https://client.example.org/oauth/client.json';
    const { worker, env } = makeEnv(db, [ALICE], {
      fetchImpl: async (reqUrl) => {
        if (String(reqUrl) === cimdId) {
          return new Response(
            JSON.stringify({
              client_id: cimdId,
              client_name: 'CIMD Connector',
              redirect_uris: ['https://client.example.org/callback'],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response('nope', { status: 404 });
      },
    });

    const pkce = generatePkce();
    const cimdAuth = await worker.fetch(
      new Request(
        `https://mcp.skilltome.xyz/oauth/authorize?response_type=code&client_id=${encodeURIComponent(cimdId)}&redirect_uri=${encodeURIComponent('https://client.example.org/callback')}&code_challenge=${pkce.challenge}&code_challenge_method=S256`
      ),
      env
    );
    assert.equal(cimdAuth.status, 302);
    assert.ok(db.oauthClients.has(cimdId));

    // Streamable HTTP edge checks
    const sseGet = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/mcp', {
        headers: { accept: 'text/event-stream' },
      }),
      env
    );
    assert.equal(sseGet.status, 405);
    assert.equal(sseGet.headers.get('allow'), 'POST, OPTIONS');

    const delRes = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/mcp', { method: 'DELETE' }),
      env
    );
    assert.equal(delRes.status, 405);

    const personalUnauth = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/mcp/personal', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
      }),
      env
    );
    assert.equal(personalUnauth.status, 401);
    assert.match(
      personalUnauth.headers.get('www-authenticate') || '',
      /resource_metadata="https:\/\/mcp\.skilltome\.xyz\/\.well-known\/oauth-protected-resource\/mcp\/personal"/
    );

    const badCt = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/mcp', {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body: '{}',
      }),
      env
    );
    assert.equal(badCt.status, 415);

    const badProto = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'mcp-protocol-version': '2026-07-28' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
      }),
      env
    );
    assert.equal(badProto.status, 400);

    const batchRes = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify([{ jsonrpc: '2.0', id: 1, method: 'ping' }]),
      }),
      env
    );
    assert.equal(batchRes.status, 400);
    assert.ok(db.mcpCallLogs.some((l) => l.outcome === 'batch_unsupported'));

    // Verifier D1 outage MUST return 503 (never 401)
    const outageWorker = createWorkerHandler({ catalog });
    const outageRes = await outageWorker.fetch(
      new Request('https://mcp.skilltome.xyz/mcp/personal', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer st_oauth_111111111111111111111111111111111111111111111111',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      }),
      {
        PUBLIC_BASE_URL: 'https://skilltome.xyz',
        MCP_BASE_URL: 'https://mcp.skilltome.xyz',
        TELEMETRY_DB: {
          prepare() {
            return {
              bind() {
                return {
                  async first() {
                    throw new Error('D1 temporarily unreachable');
                  },
                  async run() {
                    throw new Error('D1 temporarily unreachable');
                  },
                };
              },
            };
          },
        },
      }
    );
    assert.equal(outageRes.status, 503);

    // Review regressions: duplicate query params (HPP), registered client.scope escalation,
    // Access-Control-Expose-Headers, malformed % grant ID -> 400, confidential secret check on revoke
    assert.match(
      personalUnauth.headers.get('access-control-expose-headers') || '',
      /WWW-Authenticate/i
    );

    const hppRes = await worker.fetch(
      new Request(
        `https://mcp.skilltome.xyz/oauth/authorize?response_type=code&client_id=${encodeURIComponent(cimdId)}&redirect_uri=${encodeURIComponent('https://client.example.org/callback')}&scope=kit:read&scope=kit:write&code_challenge=${pkce.challenge}&code_challenge_method=S256`
      ),
      env
    );
    assert.equal(hppRes.status, 400);

    const roClient = await (
      await worker.fetch(
        new Request('https://mcp.skilltome.xyz/oauth/register', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            client_name: 'ReadOnly Confidential',
            redirect_uris: ['https://ro.example.org/cb'],
            token_endpoint_auth_method: 'client_secret_post',
            scope: 'kit:read',
          }),
        }),
        env
      )
    ).json();
    assert.ok(roClient.client_secret);

    const escalateRes = await worker.fetch(
      new Request(
        `https://mcp.skilltome.xyz/oauth/authorize?response_type=code&client_id=${encodeURIComponent(roClient.client_id)}&redirect_uri=${encodeURIComponent('https://ro.example.org/cb')}&scope=kit:read%20kit:write&code_challenge=${pkce.challenge}&code_challenge_method=S256`
      ),
      env
    );
    assert.equal(escalateRes.status, 400);
    assert.equal((await escalateRes.json()).error, 'invalid_scope');

    const badRevokeSecret = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/oauth/revoke', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: 'st_oauth_dummy', client_id: roClient.client_id, client_secret: 'wrong' }),
      }),
      env
    );
    assert.equal(badRevokeSecret.status, 401);

    const badPctGrant = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/oauth/grants/%E0%A4%A', {
        method: 'DELETE',
        headers: { cookie: 'session=usr_alice', origin: 'https://skilltome.xyz' },
      }),
      env
    );
    assert.equal(badPctGrant.status, 400);
  });
});
