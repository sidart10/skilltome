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

  it('supports persistent sliding sessions, concurrent refresh leeway, grace window, family isolation, instant revoke, and D1 503', async () => {
    const db = createMemoryD1();
    let clockMs = Date.parse('2026-12-21T16:00:00Z');
    const slidCookie =
      '__Secure-better-auth.session_token=slid_token_123; Path=/; Max-Age=7776000; HttpOnly; Secure; SameSite=Lax';
    db.users.set(ALICE.id, ALICE);
    const worker = createWorkerHandler({
      catalog,
      now: () => clockMs,
      resolveAuth: (req) => {
        if (req.headers.get('authorization')) return undefined;
        const cookie = req.headers.get('cookie') || '';
        if (cookie.includes('session=usr_alice')) {
          return { user: ALICE, authMethod: 'session', setCookies: [slidCookie] };
        }
        return null;
      },
    });
    const env = {
      TELEMETRY_DB: db,
      PUBLIC_BASE_URL: 'https://skilltome.xyz',
      MCP_BASE_URL: 'https://mcp.skilltome.xyz',
      BETTER_AUTH_SECRET: 'test-only-secret-not-real-0123456789abcdef',
    };

    // 1. Set-Cookie sliding session header forwarded on /api/v1/me
    const meRes = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/me', {
        headers: { cookie: 'session=usr_alice' },
      }),
      env
    );
    assert.equal(meRes.status, 200);
    assert.equal(meRes.headers.get('set-cookie'), slidCookie);

    const dcr = await (
      await worker.fetch(
        new Request('https://mcp.skilltome.xyz/oauth/register', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            client_name: 'Persistent Client',
            redirect_uris: ['http://127.0.0.1:6276/oauth/callback'],
            token_endpoint_auth_method: 'none',
          }),
        }),
        env
      )
    ).json();

    async function authorizeDevice() {
      const pkce = generatePkce();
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
            client_id: dcr.client_id,
            redirect_uri: 'http://127.0.0.1:6276/oauth/callback',
            code_challenge: pkce.challenge,
            code_challenge_method: 'S256',
            scope: 'kit:read kit:write',
            resource: 'https://mcp.skilltome.xyz/mcp/personal',
            decision: 'approve',
          }),
        }),
        env
      );
      const code = new URL((await approveRes.json()).redirectUrl).searchParams.get('code');
      const tokRes = await worker.fetch(
        new Request('https://mcp.skilltome.xyz/oauth/token', {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'authorization_code',
            code,
            client_id: dcr.client_id,
            redirect_uri: 'http://127.0.0.1:6276/oauth/callback',
            code_verifier: pkce.verifier,
          }),
        }),
        env
      );
      assert.equal(tokRes.status, 200);
      return await tokRes.json();
    }

    async function callMcp(accessToken) {
      return worker.fetch(
        new Request('https://mcp.skilltome.xyz/mcp/personal', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'get_my_kit', arguments: {} },
          }),
        }),
        env
      );
    }

    async function rotate(refreshToken) {
      return worker.fetch(
        new Request('https://mcp.skilltome.xyz/oauth/token', {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'refresh_token',
            refresh_token: refreshToken,
            client_id: dcr.client_id,
          }),
        }),
        env
      );
    }

    const devA1 = await authorizeDevice();
    const devB1 = await authorizeDevice();

    // 2. Rotate Device A rt_1 -> pair2; at_1 stays valid for 60s grace window
    const rotA2Res = await rotate(devA1.refresh_token);
    assert.equal(rotA2Res.status, 200);
    const devA2 = await rotA2Res.json();

    clockMs += 10_000; // +10s
    assert.equal((await callMcp(devA1.access_token)).status, 200, 'at_1 valid at +10s');

    // 3. Concurrent / Wi-Fi-drop retry of rt_1 at +10s succeeds AND keeps pair2 alive
    const leeway1Res = await rotate(devA1.refresh_token);
    assert.equal(leeway1Res.status, 200);
    const devA3 = await leeway1Res.json();
    assert.equal((await callMcp(devA2.access_token)).status, 200, 'at_2 survives leeway retry');
    assert.equal((await callMcp(devA3.access_token)).status, 200, 'at_3 works');

    // listUserOAuthGrants deduplicates siblings into 1 row per family_id (Device A + Device B = 2)
    const grantsRes = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/oauth/grants', {
        headers: { cookie: 'session=usr_alice' },
      }),
      env
    );
    const { grants } = await grantsRes.json();
    assert.equal(grants.length, 2, 'must deduplicate leeway siblings per family_id');
    assert.ok(grants[0].refreshExpiresAt > clockMs);

    // Grace window boundary: +60s still works, +61s rejected
    clockMs += 50_000; // total +60s
    assert.equal((await callMcp(devA1.access_token)).status, 200, 'at_1 valid at +60s');
    clockMs += 1_000; // total +61s
    assert.equal((await callMcp(devA1.access_token)).status, 401, 'at_1 rejected at +61s');

    // 4. Replay of rotated rt_1 AFTER 30s kills Device A family ONLY; Device B survives!
    const lateReplayRes = await rotate(devA1.refresh_token);
    assert.equal(lateReplayRes.status, 400);
    assert.equal((await callMcp(devA2.access_token)).status, 401, 'at_2 revoked on late replay');
    assert.equal((await callMcp(devA3.access_token)).status, 401, 'at_3 revoked on late replay');
    assert.equal((await callMcp(devB1.access_token)).status, 200, 'Device B isolated from Device A replay');

    // 5. Leeway max uses cap (4th retry within 30s revokes entire family)
    const devC1 = await authorizeDevice();
    const devC2 = await (await rotate(devC1.refresh_token)).json();
    clockMs += 5_000;
    assert.equal((await rotate(devC1.refresh_token)).status, 200);
    assert.equal((await rotate(devC1.refresh_token)).status, 200);
    assert.equal((await rotate(devC1.refresh_token)).status, 200);
    const fourthRes = await rotate(devC1.refresh_token);
    assert.equal(fourthRes.status, 400);
    assert.equal((await callMcp(devC2.access_token)).status, 401, '4th leeway retry kills family');

    // 6. Explicit revocation kills rotated + active tokens IMMEDIATELY (zero grace window)
    const devD1 = await authorizeDevice();
    const devD2 = await (await rotate(devD1.refresh_token)).json();
    clockMs += 1_000; // still inside 60s grace!
    const explicitRev = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/oauth/revoke', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: devD2.access_token, client_id: dcr.client_id }),
      }),
      env
    );
    assert.equal(explicitRev.status, 200);
    assert.equal((await callMcp(devD1.access_token)).status, 401, 'zero grace window after explicit revoke');
    assert.equal((await callMcp(devD2.access_token)).status, 401, 'revoked token denied immediately');

    // Grant-based DELETE kills sibling tokens in same family too
    const devE1 = await authorizeDevice();
    const devE2 = await (await rotate(devE1.refresh_token)).json();
    const grantsBeforeE = (
      await (
        await worker.fetch(
          new Request('https://mcp.skilltome.xyz/api/v1/oauth/grants', {
            headers: { cookie: 'session=usr_alice' },
          }),
          env
        )
      ).json()
    ).grants;
    assert.equal(grantsBeforeE.length, 2, 'Device B + Device E active');
    const grantE = grantsBeforeE.find((g) => g.createdAt === clockMs);
    assert.ok(grantE);
    const delE = await worker.fetch(
      new Request(`https://mcp.skilltome.xyz/api/v1/oauth/grants/${encodeURIComponent(grantE.id)}`, {
        method: 'DELETE',
        headers: { cookie: 'session=usr_alice', origin: 'https://skilltome.xyz' },
      }),
      env
    );
    assert.equal(delE.status, 200);
    assert.equal((await callMcp(devE1.access_token)).status, 401);
    assert.equal((await callMcp(devE2.access_token)).status, 401);
    assert.equal((await callMcp(devB1.access_token)).status, 200, 'Device B still alive');

    // 7. 90-day sliding idle refresh: rotate at Day 60 -> extends to Day 150 (works at Day 120), fails after 91d idle
    const DAY_MS = 86_400_000;
    clockMs += 60 * DAY_MS;
    const day60Res = await rotate(devB1.refresh_token);
    assert.equal(day60Res.status, 200);
    const devB2 = await day60Res.json();

    clockMs += 60 * DAY_MS; // Day 120 total (60d after last refresh)
    const day120Res = await rotate(devB2.refresh_token);
    assert.equal(day120Res.status, 200, 'sliding refresh succeeds at Day 120');
    const devB3 = await day120Res.json();

    clockMs += 91 * DAY_MS; // 91d idle
    const day211Res = await rotate(devB3.refresh_token);
    assert.equal(day211Res.status, 400, '91d idle fails with invalid_grant');

    // 8. D1 outage on POST /oauth/token returns 503 + Retry-After: 5 + temporarily_unavailable
    const outageWorker = createWorkerHandler({ catalog, now: () => clockMs });
    const outageTok = await outageWorker.fetch(
      new Request('https://mcp.skilltome.xyz/oauth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: 'st_rt_111111111111111111111111111111111111111111111111',
          client_id: dcr.client_id,
        }),
      }),
      {
        ...env,
        TELEMETRY_DB: {
          prepare() {
            return {
              bind() {
                return {
                  async first() {
                    throw new Error('D1 transient outage');
                  },
                  async run() {
                    throw new Error('D1 transient outage');
                  },
                };
              },
            };
          },
        },
      }
    );
    assert.equal(outageTok.status, 503);
    assert.equal(outageTok.headers.get('retry-after'), '5');
    assert.equal((await outageTok.json()).error, 'temporarily_unavailable');

    // 9. POST /oauth/revoke D1 outage also returns 503 + Retry-After: 5
    const outageRev = await outageWorker.fetch(
      new Request('https://mcp.skilltome.xyz/oauth/revoke', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: 'st_oauth_111111111111111111111111111111111111111111111111' }),
      }),
      {
        ...env,
        TELEMETRY_DB: {
          prepare() {
            return {
              bind() {
                return {
                  async first() {
                    throw new Error('D1 transient outage');
                  },
                };
              },
            };
          },
        },
      }
    );
    assert.equal(outageRev.status, 503);
    assert.equal(outageRev.headers.get('retry-after'), '5');
    assert.equal((await outageRev.json()).error, 'temporarily_unavailable');

    // 10. Invalid DCR object {} does NOT consume global:dcr_day bucket
    const dayTag = new Date(clockMs).toISOString().slice(0, 10);
    const badDcrObj = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/oauth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.7' },
        body: JSON.stringify({}),
      }),
      env
    );
    assert.equal(badDcrObj.status, 400);
    const globalAfterBad = await db
      .prepare('SELECT id, count, last_request FROM rate_limit WHERE key = ?')
      .bind(`global:dcr_day:${dayTag}`)
      .first();
    assert.equal(globalAfterBad, null, 'invalid DCR metadata must not consume global daily quota');

    // 11. CIMD strict content-type & non-string scope rejection
    const { resolveOAuthClient, exchangeOAuthToken } = await import('../src/oauth.js');
    const htmlJsonCimd = await resolveOAuthClient(
      db,
      'https://html-ct.example.org/client.json',
      {
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              client_id: 'https://html-ct.example.org/client.json',
              redirect_uris: ['https://html-ct.example.org/cb'],
            }),
            { status: 200, headers: { 'content-type': 'text/html; charset=json' } }
          ),
      }
    );
    assert.equal(htmlJsonCimd, null, 'CIMD must reject text/html media type');

    const arrayScopeCimd = await resolveOAuthClient(
      db,
      'https://arr-scope.example.org/client.json',
      {
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              client_id: 'https://arr-scope.example.org/client.json',
              redirect_uris: ['https://arr-scope.example.org/cb'],
              scope: ['kit:read'],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          ),
      }
    );
    assert.equal(arrayScopeCimd, null, 'CIMD must reject non-string scope');

    // 12. TOCTOU protection: conditional refresh insert returns 400 if rotated_at was cleared concurrently
    const raceClientId = dcr.client_id;
    const raceRt = 'st_rt_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const { hashToken } = await import('../src/auth.js');
    const raceRtHash = await hashToken(raceRt);
    db.oauthTokens.set('tok_race', {
      id: 'tok_race',
      user_id: ALICE.id,
      client_id: raceClientId,
      family_id: 'fam_race',
      access_token_hash: 'unused_race_at',
      refresh_token_hash: raceRtHash,
      scope: 'kit:read',
      resource: 'https://mcp.skilltome.xyz/mcp/personal',
      expires_at: clockMs + 86_400_000,
      refresh_expires_at: clockMs + 90 * 86_400_000,
      revoked_at: null,
      rotated_at: null,
      leeway_uses: 0,
      last_used_at: null,
      created_at: clockMs,
    });
    const racyDb = {
      prepare(sql) {
        const stmt = db.prepare(sql);
        const origBind = stmt.bind.bind(stmt);
        stmt.bind = (...args) => {
          const bound = origBind(...args);
          if (sql.includes('SET revoked_at = ?, rotated_at = ? WHERE id = ?')) {
            const origRun = bound.run.bind(bound);
            bound.run = async () => {
              const r = await origRun();
              // Simulate explicit revoke arriving right between UPDATE and conditional INSERT
              const t = db.oauthTokens.get('tok_race');
              if (t) t.rotated_at = null;
              return r;
            };
          }
          return bound;
        };
        return stmt;
      },
      batch: db.batch.bind(db),
    };
    const raceRes = await exchangeOAuthToken(
      racyDb,
      { grant_type: 'refresh_token', refresh_token: raceRt, client_id: raceClientId },
      { mcpBaseUrl: 'https://mcp.skilltome.xyz', nowMs: clockMs }
    );
    assert.equal(raceRes.status, 400, 'concurrent explicit revoke between UPDATE and INSERT must abort issuance');

    // 13. DELETE /api/v1/account with slid Set-Cookie must emit only Max-Age=0 clearing cookies
    const delRes = await worker.fetch(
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
    assert.equal(delRes.status, 200);
    const delSetCookies = delRes.headers.getSetCookie();
    assert.ok(delSetCookies.length >= 2);
    assert.equal(
      delSetCookies.some((c) => c.includes('slid_token_123') || c.includes('Max-Age=7776000')),
      false,
      'DELETE /api/v1/account must never append a slid 90-day session cookie'
    );
  });

  it('rethrows Better Auth wrapped D1 500 error as isAuthStoreError (503)', async () => {
    const { resolveAuthenticatedUser } = await import('../src/auth.js');
    const failingDb = {
      prepare() {
        return {
          bind() {
            return {
              async first() { throw new Error('D1_ERROR: transient timeout'); },
              async all() { throw new Error('D1_ERROR: transient timeout'); },
              async run() { throw new Error('D1_ERROR: transient timeout'); },
              async raw() { throw new Error('D1_ERROR: transient timeout'); },
            };
          },
          async first() { throw new Error('D1_ERROR: transient timeout'); },
          async all() { throw new Error('D1_ERROR: transient timeout'); },
          async run() { throw new Error('D1_ERROR: transient timeout'); },
          async raw() { throw new Error('D1_ERROR: transient timeout'); },
        };
      },
      async batch() { throw new Error('D1_ERROR: transient timeout'); },
    };
    const secret = 'test-only-secret-not-real-0123456789abcdef';
    const token = 'test_session_token_1234567890';
    const sig = crypto.createHmac('sha256', secret).update(token).digest('base64');
    const req = new Request('https://mcp.skilltome.xyz/api/v1/me', {
      headers: { cookie: `better-auth.session_token=${encodeURIComponent(`${token}.${sig}`)}` },
    });
    await assert.rejects(
      () =>
        resolveAuthenticatedUser(req, {
          TELEMETRY_DB: failingDb,
          BETTER_AUTH_SECRET: secret,
          BETTER_AUTH_URL: 'http://127.0.0.1:8787',
          PUBLIC_BASE_URL: 'http://127.0.0.1:4321',
        }),
      (err) => err && err.isAuthStoreError === true
    );
  });

  it('supports RFC 8252 §7.3 dynamic loopback port matching while keeping HTTPS exact and token exchange exact', async () => {
    const db = createMemoryD1();
    const { worker, env } = makeEnv(db, [ALICE]);

    const loopClient = await (
      await worker.fetch(
        new Request('https://mcp.skilltome.xyz/oauth/register', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            client_name: 'T3 Code Loopback',
            redirect_uris: ['http://127.0.0.1:27830/callback'],
            token_endpoint_auth_method: 'none',
          }),
        }),
        env
      )
    ).json();

    const httpsClient = await (
      await worker.fetch(
        new Request('https://mcp.skilltome.xyz/oauth/register', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            client_name: 'HTTPS Client',
            redirect_uris: ['https://client.example.org/callback'],
            token_endpoint_auth_method: 'none',
          }),
        }),
        env
      )
    ).json();

    const pkce = generatePkce();
    const mkAuth = (cid, ruri) =>
      `https://mcp.skilltome.xyz/oauth/authorize?response_type=code&client_id=${encodeURIComponent(cid)}&redirect_uri=${encodeURIComponent(ruri)}&code_challenge=${pkce.challenge}&code_challenge_method=S256`;

    // Different ephemeral loopback port with identical host & path -> allowed
    const okPort = await worker.fetch(new Request(mkAuth(loopClient.client_id, 'http://127.0.0.1:54321/callback')), env);
    assert.equal(okPort.status, 302);

    // Wrong path -> rejected
    const badPath = await worker.fetch(new Request(mkAuth(loopClient.client_id, 'http://127.0.0.1:54321/wrong')), env);
    assert.equal(badPath.status, 400);

    // Different loopback host (localhost vs 127.0.0.1) -> rejected
    const badHost = await worker.fetch(new Request(mkAuth(loopClient.client_id, 'http://localhost:54321/callback')), env);
    assert.equal(badHost.status, 400);

    // HTTPS client with different port -> rejected
    const badHttpsPort = await worker.fetch(
      new Request(mkAuth(httpsClient.client_id, 'https://client.example.org:8443/callback')),
      env
    );
    assert.equal(badHttpsPort.status, 400);

    // Token exchange MUST still enforce exact redirect_uri including port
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
          client_id: loopClient.client_id,
          redirect_uri: 'http://127.0.0.1:54321/callback',
          code_challenge: pkce.challenge,
          code_challenge_method: 'S256',
          scope: 'kit:read',
          resource: 'https://mcp.skilltome.xyz/mcp/personal',
          decision: 'approve',
        }),
      }),
      env
    );
    assert.equal(approveRes.status, 200);
    const code = new URL((await approveRes.json()).redirectUrl).searchParams.get('code');

    const mismatchPortTok = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/oauth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          client_id: loopClient.client_id,
          redirect_uri: 'http://127.0.0.1:27830/callback',
          code_verifier: pkce.verifier,
        }),
      }),
      env
    );
    assert.equal(mismatchPortTok.status, 400);

    const exactPortTok = await worker.fetch(
      new Request('https://mcp.skilltome.xyz/oauth/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          client_id: loopClient.client_id,
          redirect_uri: 'http://127.0.0.1:54321/callback',
          code_verifier: pkce.verifier,
        }),
      }),
      env
    );
    assert.equal(exactPortTok.status, 200);
  });

  it('fetches CIMD metadata with redirect: "manual", resolves 200 JSON, and rejects 302/opaqueredirect with body cancellation', async () => {
    const db = createMemoryD1();
    const okCimdId = 'https://good-cimd.example.org/oauth/client.json';
    const redirCimdId = 'https://redir-cimd.example.org/oauth/client.json';
    const opaqueCimdId = 'https://opaque-cimd.example.org/oauth/client.json';

    const seenInits = [];
    let redirBodyCancelled = false;
    let opaqueBodyCancelled = false;

    const { worker, env } = makeEnv(db, [ALICE], {
      fetchImpl: async (reqUrl, init) => {
        seenInits.push({ url: String(reqUrl), init });
        if (String(reqUrl) === okCimdId) {
          return new Response(
            JSON.stringify({
              client_id: okCimdId,
              client_name: 'Manual Redirect CIMD Client',
              redirect_uris: ['https://good-cimd.example.org/callback'],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (String(reqUrl) === redirCimdId) {
          const stream = new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('redirecting'));
            },
            cancel() {
              redirBodyCancelled = true;
            },
          });
          return new Response(stream, {
            status: 302,
            headers: { location: 'https://evil.example/client.json' },
          });
        }
        if (String(reqUrl) === opaqueCimdId) {
          return {
            status: 0,
            ok: false,
            type: 'opaqueredirect',
            headers: new Headers(),
            body: {
              cancel: async () => {
                opaqueBodyCancelled = true;
              },
            },
          };
        }
        return new Response('not found', { status: 404 });
      },
    });

    const pkce = generatePkce();
    const mkAuth = (cid, ruri) =>
      `https://mcp.skilltome.xyz/oauth/authorize?response_type=code&client_id=${encodeURIComponent(cid)}&redirect_uri=${encodeURIComponent(ruri)}&code_challenge=${pkce.challenge}&code_challenge_method=S256`;

    // 1. Valid 200 application/json CIMD resolves cleanly
    const okRes = await worker.fetch(
      new Request(mkAuth(okCimdId, 'https://good-cimd.example.org/callback')),
      env
    );
    assert.equal(okRes.status, 302);
    assert.ok(db.oauthClients.has(okCimdId));

    // 2. 302 redirect is rejected cleanly and response body is cancelled
    const redirRes = await worker.fetch(
      new Request(mkAuth(redirCimdId, 'https://redir-cimd.example.org/callback')),
      env
    );
    assert.equal(redirRes.status, 400);
    assert.equal(redirBodyCancelled, true, '302 CIMD response body must be cancelled');
    assert.equal(db.oauthClients.has(redirCimdId), false);

    // 3. opaqueredirect is rejected cleanly and response body is cancelled
    const opaqueRes = await worker.fetch(
      new Request(mkAuth(opaqueCimdId, 'https://opaque-cimd.example.org/callback')),
      env
    );
    assert.equal(opaqueRes.status, 400);
    assert.equal(opaqueBodyCancelled, true, 'opaqueredirect CIMD response body must be cancelled');
    assert.equal(db.oauthClients.has(opaqueCimdId), false);

    // Every CIMD fetchImpl call must use redirect: 'manual' and never 'error'
    assert.equal(seenInits.length, 3);
    for (const call of seenInits) {
      assert.equal(call.init.redirect, 'manual', `Expected manual redirect for ${call.url}`);
      assert.notEqual(call.init.redirect, 'error');
    }
  });
});
