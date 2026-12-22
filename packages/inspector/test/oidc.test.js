import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_ANTHROPIC_OIDC_AUDIENCE,
  DEFAULT_ANTHROPIC_TOKEN_ENDPOINT,
  exchangeAnthropicOidcToken,
} from '../src/oidc.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');
const exchangeScriptPath = path.join(repoRoot, 'scripts/exchange-anthropic-oidc.mjs');

describe('Anthropic Workload Identity OIDC exchange', () => {
  it('constructs GitHub OIDC URL safely, posts JSON RFC 7523 payload, and returns bearer token metadata', async () => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url: String(url), init });
      if (calls.length === 1) {
        return new Response(JSON.stringify({ value: 'eyJ.fake.jwt' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({
          access_token: 'sk-ant-oat01-mock-token',
          token_type: 'Bearer',
          expires_in: 3600,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    };

    const result = await exchangeAnthropicOidcToken({
      idTokenRequestUrl: 'https://token.actions.githubusercontent.com/oidc?api-version=2.0',
      idTokenRequestToken: 'gh-oidc-req-secret',
      organizationId: '00000000-0000-0000-0000-000000000001',
      federationRuleId: 'fdrl_test_rule',
      serviceAccountId: 'svac_test_account',
      workspaceId: 'wrkspc_test_default',
      fetchImpl,
    });

    assert.deepEqual(result, {
      accessToken: 'sk-ant-oat01-mock-token',
      tokenType: 'Bearer',
      expiresIn: 3600,
    });
    assert.equal(calls.length, 2);

    const oidcReqUrl = new URL(calls[0].url);
    assert.equal(oidcReqUrl.origin + oidcReqUrl.pathname, 'https://token.actions.githubusercontent.com/oidc');
    assert.equal(oidcReqUrl.searchParams.get('api-version'), '2.0');
    assert.equal(oidcReqUrl.searchParams.get('audience'), DEFAULT_ANTHROPIC_OIDC_AUDIENCE);
    assert.equal(calls[0].init.method, 'GET');
    assert.equal(calls[0].init.headers.authorization, 'Bearer gh-oidc-req-secret');

    assert.equal(calls[1].url, DEFAULT_ANTHROPIC_TOKEN_ENDPOINT);
    assert.equal(calls[1].init.method, 'POST');
    assert.equal(calls[1].init.headers['content-type'], 'application/json');
    assert.deepEqual(JSON.parse(calls[1].init.body), {
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: 'eyJ.fake.jwt',
      federation_rule_id: 'fdrl_test_rule',
      organization_id: '00000000-0000-0000-0000-000000000001',
      service_account_id: 'svac_test_account',
      workspace_id: 'wrkspc_test_default',
    });
  });

  it('works without existing query params and omits optional serviceAccountId and workspaceId', async () => {
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ url: String(url), init });
      if (calls.length === 1) {
        return new Response(JSON.stringify({ value: 'eyJ.minimal.jwt' }), { status: 200 });
      }
      return new Response(JSON.stringify({ access_token: 'sk-ant-oat01-minimal' }), { status: 200 });
    };

    const result = await exchangeAnthropicOidcToken({
      idTokenRequestUrl: 'https://token.actions.githubusercontent.com/oidc',
      idTokenRequestToken: 'req-tok-2',
      organizationId: '00000000-0000-0000-0000-000000000002',
      federationRuleId: 'fdrl_min',
      fetchImpl,
    });

    assert.equal(result.accessToken, 'sk-ant-oat01-minimal');
    assert.equal(result.tokenType, 'Bearer');
    assert.equal(result.expiresIn, null);
    assert.equal(
      calls[0].url,
      `https://token.actions.githubusercontent.com/oidc?audience=${encodeURIComponent(DEFAULT_ANTHROPIC_OIDC_AUDIENCE)}`
    );
    assert.deepEqual(JSON.parse(calls[1].init.body), {
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: 'eyJ.minimal.jwt',
      federation_rule_id: 'fdrl_min',
      organization_id: '00000000-0000-0000-0000-000000000002',
    });
  });

  it('validates required inputs and never leaks JWTs or access tokens in errors', async () => {
    await assert.rejects(
      () =>
        exchangeAnthropicOidcToken({
          idTokenRequestUrl: '',
          idTokenRequestToken: 't',
          organizationId: 'o',
          federationRuleId: 'f',
        }),
      /ACTIONS_ID_TOKEN_REQUEST_URL/
    );
    await assert.rejects(
      () =>
        exchangeAnthropicOidcToken({
          idTokenRequestUrl: 'http://insecure.example/oidc',
          idTokenRequestToken: 't',
          organizationId: 'o',
          federationRuleId: 'f',
        }),
      /https:/
    );
    await assert.rejects(
      () =>
        exchangeAnthropicOidcToken({
          idTokenRequestUrl: 'https://token.actions.githubusercontent.com/oidc',
          idTokenRequestToken: 'super-secret-req-token',
          organizationId: 'o',
          federationRuleId: 'f',
          fetchImpl: async () => new Response('denied', { status: 403 }),
        }),
      (err) => {
        assert.match(err.message, /HTTP 403/);
        assert.equal(err.message.includes('super-secret-req-token'), false);
        return true;
      }
    );

    const leakedJwt = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.sigvalue';
    const leakedTok = 'sk-ant-oat01-never-echo-me';
    await assert.rejects(
      () =>
        exchangeAnthropicOidcToken({
          idTokenRequestUrl: 'https://token.actions.githubusercontent.com/oidc',
          idTokenRequestToken: 'secret-req-token',
          organizationId: 'o',
          federationRuleId: 'f',
          fetchImpl: async (_url, init) => {
            if (init?.method === 'GET') {
              return new Response(JSON.stringify({ value: leakedJwt }), { status: 200 });
            }
            return new Response(
              JSON.stringify({
                error: 'invalid_grant',
                error_description: `bad assertion ${leakedJwt} token ${leakedTok}`,
              }),
              { status: 401 }
            );
          },
        }),
      (err) => {
        assert.match(err.message, /HTTP 401/);
        assert.match(err.message, /invalid_grant/);
        assert.equal(err.message.includes(leakedJwt), false);
        assert.equal(err.message.includes(leakedTok), false);
        assert.equal(err.message.includes('secret-req-token'), false);
        return true;
      }
    );

    await assert.rejects(
      () =>
        exchangeAnthropicOidcToken({
          idTokenRequestUrl: 'https://token.actions.githubusercontent.com/oidc',
          idTokenRequestToken: 't',
          organizationId: 'o',
          federationRuleId: 'f',
          fetchImpl: async (_url, init) =>
            init?.method === 'GET'
              ? new Response(JSON.stringify({ value: 'jwt-ok' }), { status: 200 })
              : new Response(JSON.stringify({ token_type: 'Bearer' }), { status: 200 }),
        }),
      /missing access_token/
    );
  });

  it('CLI script masks token on stdout, writes 0600 file, logs safe metadata on stderr, and blocks GITHUB_ENV/symlinks', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-oidc-cli-'));
    const outFile = path.join(tmp, 'anthropic-oidc-token');
    const symlinkPath = path.join(tmp, 'symlink-token');
    const realTarget = path.join(tmp, 'real-target');
    fs.writeFileSync(realTarget, 'existing', 'utf8');
    fs.symlinkSync(realTarget, symlinkPath);

    try {
      // Refuse GITHUB_ENV
      assert.throws(() => {
        execFileSync('node', [exchangeScriptPath, '--out-file', outFile], {
          env: { ...process.env, GITHUB_ENV: outFile },
          stdio: 'pipe',
        });
      }, /GITHUB_ENV/);

      // Refuse symlink
      assert.throws(() => {
        execFileSync('node', [exchangeScriptPath, '--out-file', symlinkPath], {
          stdio: 'pipe',
        });
      }, /symlink/);

      // Test happy path using a local HTTPS-less preload hook that mocks fetchImpl cleanly
      const preloadPath = path.join(tmp, 'mock-fetch.mjs');
      const tokenValue = 'sk-ant-oat01-cli-secret-token-value';
      fs.writeFileSync(
        preloadPath,
        `globalThis.fetch = async (url, init) => {
  if (init?.method === 'GET') {
    return new Response(JSON.stringify({ value: 'eyJ.cli.jwt' }), { status: 200 });
  }
  return new Response(JSON.stringify({ access_token: ${JSON.stringify(tokenValue)}, token_type: 'Bearer', expires_in: 3600 }), { status: 200 });
};`,
        'utf8'
      );

      let stdout = '';
      let stderr = '';
      const child = await new Promise((resolve, reject) => {
        const p = spawn('node', ['--import', preloadPath, exchangeScriptPath, '--out-file', outFile], {
          env: {
            ...process.env,
            ACTIONS_ID_TOKEN_REQUEST_URL: 'https://token.actions.githubusercontent.com/oidc',
            ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'req-cli-secret',
            ANTHROPIC_ORGANIZATION_ID: '00000000-0000-0000-0000-000000000003',
            ANTHROPIC_FEDERATION_RULE_ID: 'fdrl_cli',
            ANTHROPIC_SERVICE_ACCOUNT_ID: 'svac_cli',
            ANTHROPIC_WORKSPACE_ID: 'wrkspc_cli',
          },
        });
        p.stdout.on('data', (d) => {
          stdout += d.toString('utf8');
        });
        p.stderr.on('data', (d) => {
          stderr += d.toString('utf8');
        });
        p.on('error', reject);
        p.on('close', (code) => resolve({ code }));
      });

      assert.equal(child.code, 0, stderr);
      assert.equal(stdout, `::add-mask::${tokenValue}\n`);
      assert.match(stderr, /Exchanged GitHub OIDC JWT for Anthropic Bearer token/);
      assert.equal(stderr.includes(tokenValue), false, 'stderr must not print full access token');
      assert.equal(stderr.includes('eyJ.cli.jwt'), false, 'stderr must not print JWT');
      assert.equal(fs.readFileSync(outFile, 'utf8'), `${tokenValue}\n`);
      const mode = fs.statSync(outFile).mode & 0o777;
      assert.equal(mode, 0o600);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
