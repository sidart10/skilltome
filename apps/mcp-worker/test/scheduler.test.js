import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  CRON_SCHEDULES,
  SKILLSMP_DAILY_QUOTA,
  checkAndIncrementQuota,
  dispatchCriticalAlert,
  dispatchGitHubWorkflow,
  handleCronTrigger,
  probeRemoteMcpEndpoint,
  runRemoteMcpHealthProbes,
} from '../src/scheduler.js';
import { loadLifecycleMap, setAbilityLifecycle } from '../src/lifecycle.js';
import { createMemoryD1 } from '../src/telemetry.js';
import { createWorkerHandler, runScheduledCleanup } from '../src/worker.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(__dirname, '../migrations');

describe('Ticket 24 — D1 migration 0008, CF Cron scheduler, remote-mcp health probes & alerts', () => {
  it('applies migrations 0001-0008 sequentially and idempotently on real SQLite', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skilltome-mig0008-'));
    const dbPath = path.join(tmp, 'test.sqlite');
    try {
      const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
      assert.ok(files.includes('0008_orchestration_and_budgets.sql'));

      // Apply 0001..0008 sequentially
      for (const file of files) {
        const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
        execFileSync('sqlite3', [dbPath], { input: sql });
      }
      // Re-run 0008 idempotently
      execFileSync('sqlite3', [dbPath], {
        input: fs.readFileSync(path.join(migrationsDir, '0008_orchestration_and_budgets.sql'), 'utf8'),
      });

      const tables = execFileSync(
        'sqlite3',
        [dbPath, "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name;"],
        { encoding: 'utf8' }
      )
        .trim()
        .split('\n');
      for (const tbl of ['remote_mcp_health', 'budget_ledger', 'quota_counters', 'scheduler_runs']) {
        assert.ok(tables.includes(tbl), `Expected table ${tbl} after migration 0008`);
      }

      // Enforce CHECK constraint on budget_ledger.period_kind
      assert.throws(() =>
        execFileSync(
          'sqlite3',
          [
            dbPath,
            "INSERT INTO budget_ledger (period_key, period_kind, updated_at) VALUES ('2026', 'year', 0);",
          ],
          { stdio: 'pipe' }
        )
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('transitions remote-mcp health: 3 fails -> drift-hold, recovery -> active, 14d -> tombstoned, hijack -> quarantined (never auto-unquarantined)', async () => {
    const db = createMemoryD1();
    const item = {
      id: 'stripe-remote-mcp',
      source: {
        kind: 'remote-mcp',
        remoteUrl: 'https://mcp.stripe.com/mcp',
        mcpNamespace: 'com.stripe/payments',
        authMode: 'oauth2',
      },
    };
    const catalog = { items: [item] };
    const alerts = [];
    const alertFn = async (_env, evt) => {
      alerts.push(evt);
    };

    const failFetch = async () => ({ ok: false, status: 503, headers: new Headers() });
    const okFetch = async () => ({
      ok: true,
      status: 401,
      headers: new Headers({ 'www-authenticate': 'Bearer realm="mcp"' }),
    });

    const t0 = Date.parse('2026-12-01T04:17:00Z');
    await runRemoteMcpHealthProbes(db, catalog, { fetchImpl: failFetch, nowMs: t0, alertFn });
    await runRemoteMcpHealthProbes(db, catalog, { fetchImpl: failFetch, nowMs: t0 + 1000, alertFn });
    assert.equal((await loadLifecycleMap(db, { ttlMs: 0 })).get(item.id)?.state ?? 'active', 'active');

    // 3rd failure -> drift-hold
    await runRemoteMcpHealthProbes(db, catalog, { fetchImpl: failFetch, nowMs: t0 + 2000, alertFn });
    assert.equal((await loadLifecycleMap(db, { ttlMs: 0 })).get(item.id)?.state, 'drift-hold');
    assert.ok(alerts.some((a) => a.kind === 'remote-mcp-drift-hold'));

    // Recovery restores drift-hold -> active
    await runRemoteMcpHealthProbes(db, catalog, { fetchImpl: okFetch, nowMs: t0 + 3000, alertFn });
    assert.equal((await loadLifecycleMap(db, { ttlMs: 0 })).get(item.id)?.state, 'active');

    // 14 days continuously dead -> tombstoned
    const t1 = Date.parse('2026-12-02T04:17:00Z');
    await runRemoteMcpHealthProbes(db, catalog, { fetchImpl: failFetch, nowMs: t1, alertFn });
    await runRemoteMcpHealthProbes(db, catalog, {
      fetchImpl: failFetch,
      nowMs: t1 + 14 * 86_400 * 1000,
      alertFn,
    });
    assert.equal((await loadLifecycleMap(db, { ttlMs: 0 })).get(item.id)?.state, 'tombstoned');

    // Hijack/TLS error -> immediate quarantined (+ critical alert) & NEVER auto-unquarantined
    const hijackItem = {
      id: 'vendor-hijack-mcp',
      source: {
        kind: 'remote-mcp',
        remoteUrl: 'https://mcp.vendor.com/mcp',
        mcpNamespace: 'com.vendor/tools',
        authMode: 'none',
      },
    };
    const redirectProbe = await probeRemoteMcpEndpoint(hijackItem, {
      fetchImpl: async () => ({
        status: 302,
        headers: new Headers({ location: 'https://evil.example/mcp' }),
      }),
    });
    assert.equal(redirectProbe.hijack, true);

    await runRemoteMcpHealthProbes(
      db,
      { items: [hijackItem] },
      {
        fetchImpl: async () => {
          throw new Error('ERR_TLS_CERT_ALTNAME_INVALID hostname mismatch');
        },
        nowMs: t1,
        alertFn,
      }
    );
    assert.equal((await loadLifecycleMap(db, { ttlMs: 0 })).get(hijackItem.id)?.state, 'quarantined');
    assert.ok(alerts.some((a) => a.severity === 'critical' && a.kind === 'remote-mcp-hijack'));

    // Even if healthy later, quarantined MUST remain quarantined
    await runRemoteMcpHealthProbes(
      db,
      { items: [hijackItem] },
      { fetchImpl: async () => ({ ok: true, status: 200, headers: new Headers() }), nowMs: t1 + 60_000, alertFn }
    );
    assert.equal((await loadLifecycleMap(db, { ttlMs: 0 })).get(hijackItem.id)?.state, 'quarantined');

    // Keep manual removed untouched too
    await setAbilityLifecycle(db, { abilityId: 'removed-mcp', state: 'removed', reason: 'Admin takedown' });
    await runRemoteMcpHealthProbes(
      db,
      { items: [{ id: 'removed-mcp', source: { kind: 'remote-mcp', remoteUrl: 'https://mcp.example.com/mcp', authMode: 'none' } }] },
      { fetchImpl: async () => ({ ok: true, status: 200, headers: new Headers() }), nowMs: t1, alertFn }
    );
    assert.equal((await loadLifecycleMap(db, { ttlMs: 0 })).get('removed-mcp')?.state, 'removed');
  });

  it('enforces skillsmp <=50/day quota, off-minute cron schedules, workflow_dispatch, and disabled-by-default AgentMail alerts', async () => {
    const db = createMemoryD1();
    assert.equal(CRON_SCHEDULES.CLEANUP, '0 3 * * *');
    assert.equal(CRON_SCHEDULES.OFFICIAL_SYNC, '17 4 * * *');
    assert.equal(CRON_SCHEDULES.VIRAL_SCOUT, '23 14 * * *');
    assert.equal(CRON_SCHEDULES.DEEP_AUDIT, '37 5 * * SUN');

    for (let i = 1; i <= SKILLSMP_DAILY_QUOTA; i += 1) {
      const r = await checkAndIncrementQuota(db, 'skillsmp:2026-12-22', SKILLSMP_DAILY_QUOTA, i);
      assert.equal(r.allowed, true);
      assert.equal(r.count, i);
    }
    const over = await checkAndIncrementQuota(db, 'skillsmp:2026-12-22', SKILLSMP_DAILY_QUOTA, 999);
    assert.equal(over.allowed, false);
    assert.equal(over.count, SKILLSMP_DAILY_QUOTA);

    // Skips dispatch cleanly when token missing
    const skipped = await dispatchGitHubWorkflow({}, { inputs: { mode: 'official-sync' } });
    assert.equal(skipped.dispatched, false);
    assert.equal(skipped.skipped, true);

    // Sends exact workflow_dispatch payload when token present
    const calls = [];
    const mockFetch = async (url, init) => {
      calls.push({ url, init });
      return { ok: true, status: 204, headers: new Headers(), json: async () => [] };
    };
    const res = await handleCronTrigger(
      { cron: CRON_SCHEDULES.OFFICIAL_SYNC },
      { TELEMETRY_DB: db, GITHUB_DISPATCH_TOKEN: 'ghp_test', GITHUB_DISPATCH_REPO: 'sidart10/skilltome' },
      { resolveCatalog: async () => ({ items: [] }), fetchImpl: mockFetch, nowMs: Date.parse('2026-12-22T04:17:00Z') }
    );
    assert.equal(res.jobKind, 'official_sync');
    assert.equal(res.status, 'ok');
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /actions\/workflows\/discover-catalog\.yml\/dispatches$/);
    assert.deepEqual(JSON.parse(calls[0].init.body), {
      ref: 'main',
      inputs: { mode: 'official-sync', dry_run: 'false', max_new: '15' },
    });
    assert.equal(db.schedulerRuns.length, 1);
    assert.equal(db.schedulerRuns[0].status, 'ok');

    // AgentMail stays disabled by default even on critical events
    const alertCalls = [];
    const alertFetch = async (url, init) => {
      alertCalls.push({ url, init });
      return { ok: true, status: 200, json: async () => [] };
    };
    const disabledAlert = await dispatchCriticalAlert(
      {
        AGENTMAIL_API_KEY: 'am_test',
        AGENTMAIL_INBOX_ID: 'inbox',
        ALERT_EMAIL_TO: 'ops@example.com',
      },
      { severity: 'critical', title: 'Test', body: 'Body' },
      { fetchImpl: alertFetch }
    );
    assert.equal(disabledAlert.agentMail, 'disabled');
    assert.equal(alertCalls.length, 0);

    // AgentMail fires ONLY when explicitly enabled AND critical
    const enabledAlert = await dispatchCriticalAlert(
      {
        AGENTMAIL_ALERTS_ENABLED: 'true',
        AGENTMAIL_API_KEY: 'am_test',
        AGENTMAIL_INBOX_ID: 'inbox',
        ALERT_EMAIL_TO: 'ops@example.com',
      },
      { severity: 'critical', title: 'Test Critical', body: 'Quarantine fired' },
      { fetchImpl: alertFetch }
    );
    assert.equal(enabledAlert.agentMail, 'sent');
    assert.equal(alertCalls.length, 1);
    assert.match(alertCalls[0].url, /api\.agentmail\.to/);
  });

  it('uses source.namespace, avoids DNS false quarantine, validates redirects/401/403, handles unknown cron, and exposes admin budget/quota routes', async () => {
    const db = createMemoryD1();
    const nsItem = {
      id: 'ns-vendor-mcp',
      source: {
        kind: 'remote-mcp',
        remoteUrl: 'https://mcp.stripe.com/mcp',
        namespace: 'com.stripe/payments',
        authMode: 'oauth2',
      },
    };

    // DNS error must NOT be treated as TLS hijack
    const dnsProbe = await probeRemoteMcpEndpoint(nsItem, {
      fetchImpl: async () => {
        throw new Error('Could not resolve hostname mcp.stripe.com');
      },
    });
    assert.equal(dnsProbe.ok, false);
    assert.equal(dnsProbe.hijack, false);

    // 403 and 401 without WWW-Authenticate fail probe
    const bare401 = await probeRemoteMcpEndpoint(nsItem, {
      fetchImpl: async () => ({ ok: false, status: 401, headers: new Headers() }),
    });
    assert.equal(bare401.ok, false);
    const blocked403 = await probeRemoteMcpEndpoint(nsItem, {
      fetchImpl: async () => ({ ok: false, status: 403, headers: new Headers() }),
    });
    assert.equal(blocked403.ok, false);

    // Follows 1 validated same-namespace redirect hop to 200 OK
    let hopCount = 0;
    const oneHop = await probeRemoteMcpEndpoint(nsItem, {
      fetchImpl: async (url) => {
        hopCount += 1;
        if (hopCount === 1) {
          return { status: 302, url, headers: new Headers({ location: 'https://api.stripe.com/mcp' }) };
        }
        return { ok: true, status: 200, url, headers: new Headers() };
      },
    });
    assert.equal(oneHop.ok, true);
    assert.equal(hopCount, 2);

    // runRemoteMcpHealthProbes stores source.namespace and rejects repeat hijack alert spam
    const alerts = [];
    await runRemoteMcpHealthProbes(
      db,
      { items: [nsItem] },
      {
        fetchImpl: async () => {
          throw new Error('ERR_TLS_CERT_ALTNAME_INVALID');
        },
        nowMs: 1000,
        alertFn: async (_e, evt) => {
          alerts.push(evt);
          return { githubIssue: 'created', agentMail: 'disabled' };
        },
      }
    );
    assert.equal(db.remoteMcpHealth.get(nsItem.id).mcp_namespace, 'com.stripe/payments');
    assert.equal(alerts.length, 1);

    // Second hijack probe while already quarantined does NOT spam alertFn again
    await runRemoteMcpHealthProbes(
      db,
      { items: [nsItem] },
      {
        fetchImpl: async () => {
          throw new Error('ERR_TLS_CERT_ALTNAME_INVALID');
        },
        nowMs: 2000,
        alertFn: async (_e, evt) => {
          alerts.push(evt);
          return { githubIssue: 'created', agentMail: 'disabled' };
        },
      }
    );
    assert.equal(alerts.length, 1);

    // Unknown cron returns error instead of silently running cleanup
    const badCron = await handleCronTrigger({ cron: '*/5 * * * *' }, { TELEMETRY_DB: db }, { nowMs: 100 });
    assert.equal(badCron.status, 'error');
    assert.equal(badCron.jobKind, 'unknown');

    // runScheduledCleanup returns an object (never undefined)
    const cleanupOut = await runScheduledCleanup({ TELEMETRY_DB: db }, 1000);
    assert.deepEqual(cleanupOut, { ok: true, pruned: true });

    // Admin budget & quota routes require ADMIN_API_TOKEN and operate on D1 ledger/quotas
    const handler = createWorkerHandler();
    const env = {
      TELEMETRY_DB: db,
      ADMIN_API_TOKEN: 'adm_secret_token_1234567890_abcdef',
      PUBLIC_BASE_URL: 'https://skilltome.xyz',
      MCP_BASE_URL: 'https://mcp.skilltome.xyz',
    };
    const unauth = await handler.fetch(new Request('https://mcp.skilltome.xyz/api/v1/admin/budget'), env);
    assert.equal(unauth.status, 401);

    const recRes = await handler.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/admin/budget/record', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer adm_secret_token_1234567890_abcdef',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ inputTokens: 1_000_000, outputTokens: 200_000 }),
      }),
      env
    );
    assert.equal(recRes.status, 200);
    const recJson = await recRes.json();
    assert.equal(recJson.monthlyUsd, 2);

    const qRes = await handler.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/admin/quota/consume', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer adm_secret_token_1234567890_abcdef',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ quotaKey: 'skillsmp:2026-12-22', limit: 1 }),
      }),
      env
    );
    assert.equal(qRes.status, 200);
    const qOver = await handler.fetch(
      new Request('https://mcp.skilltome.xyz/api/v1/admin/quota/consume', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer adm_secret_token_1234567890_abcdef',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ quotaKey: 'skillsmp:2026-12-22', limit: 1 }),
      }),
      env
    );
    assert.equal(qOver.status, 429);
  });
});
