import { namespaceMatchesHostname, parseSafeHttpsUrl } from '@skilltome/schema';
import { loadLifecycleMap, resolveAbilityLifecycle, setAbilityLifecycle } from './lifecycle.js';

export const CRON_SCHEDULES = Object.freeze({
  CLEANUP: '0 3 * * *',
  OFFICIAL_SYNC: '17 4 * * *',
  VIRAL_SCOUT: '23 14 * * *',
  DEEP_AUDIT: '37 5 * * 0',
});

export const SKILLSMP_DAILY_QUOTA = 50;
const TOMBSTONE_AFTER_MS = 14 * 86_400 * 1000;
const DRIFT_HOLD_FAILURE_THRESHOLD = 3;
const WORKFLOW_FILE_RE = /^[a-z0-9._-]+\.ya?ml$/i;
const TLS_OR_CERT_ERROR_RE =
  /certificate|cert_|tls|ssl|self[- ]signed|hostname|altnames|unable_to_verify|err_tls/i;

function isMissingTableError(err, tableName) {
  const msg = String(err?.message || err || '').toLowerCase();
  return msg.includes('no such table') && msg.includes(String(tableName).toLowerCase());
}

function utcDayKey(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Atomic D1 quota guard backed by `quota_counters` (e.g. `skillsmp.com <= 50/day`).
 */
export async function checkAndIncrementQuota(
  db,
  quotaKey,
  limit = SKILLSMP_DAILY_QUOTA,
  nowMs = Date.now()
) {
  const parsedLimit = Number(limit);
  const safeLimit = Number.isFinite(parsedLimit) ? Math.max(0, Math.floor(parsedLimit)) : SKILLSMP_DAILY_QUOTA;
  if (!db) {
    return { allowed: false, count: 0, limit: safeLimit, error: 'D1 binding unavailable' };
  }
  if (safeLimit === 0) {
    return { allowed: false, count: 0, limit: 0 };
  }

  const row = await db
    .prepare(
      'INSERT INTO quota_counters (quota_key, count, updated_at) VALUES (?, 1, ?) ON CONFLICT(quota_key) DO UPDATE SET count = quota_counters.count + 1, updated_at = excluded.updated_at WHERE quota_counters.count < ? RETURNING count'
    )
    .bind(String(quotaKey), nowMs, safeLimit)
    .first();

  if (row && Number.isFinite(Number(row.count))) {
    return { allowed: true, count: Number(row.count), limit: safeLimit };
  }

  const current = await db
    .prepare('SELECT quota_key, count, updated_at FROM quota_counters WHERE quota_key = ?')
    .bind(String(quotaKey))
    .first();
  return {
    allowed: false,
    count: Number(current?.count ?? safeLimit),
    limit: safeLimit,
  };
}

/**
 * Probes a hosted `remote-mcp` endpoint via Streamable HTTP `initialize`.
 * Detects TLS/certificate errors, HTTP downgrade redirects, unsafe redirect targets,
 * and cross-namespace hijacks (`hijack: true`).
 */
export async function probeRemoteMcpEndpoint(
  item,
  { fetchImpl = globalThis.fetch, nowMs = Date.now() } = {}
) {
  const remoteUrl = item?.source?.remoteUrl;
  const mcpNamespace = item?.source?.mcpNamespace || null;
  const authMode = item?.source?.authMode || 'none';

  const parsedInitial = parseSafeHttpsUrl(remoteUrl);
  if (!parsedInitial) {
    return {
      ok: false,
      hijack: true,
      status: null,
      reason: 'Invalid or unsafe remote-mcp HTTPS URL',
      checkedAt: nowMs,
    };
  }
  if (mcpNamespace && !namespaceMatchesHostname(mcpNamespace, parsedInitial.hostname)) {
    return {
      ok: false,
      hijack: true,
      status: null,
      reason: `Hostname "${parsedInitial.hostname}" does not match namespace "${mcpNamespace}"`,
      checkedAt: nowMs,
    };
  }

  let res;
  try {
    res = await fetchImpl(parsedInitial.toString(), {
      method: 'POST',
      redirect: 'manual',
      headers: {
        Accept: 'application/json, text/event-stream',
        'Content-Type': 'application/json',
        'User-Agent': 'skilltome-health-probe/1.0',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-11-25',
          capabilities: {},
          clientInfo: { name: 'skilltome-health-probe', version: '1.0' },
        },
      }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    const msg = String(err?.cause?.code || '') + ' ' + String(err?.cause?.message || '') + ' ' + String(err?.message || err);
    const hijack = TLS_OR_CERT_ERROR_RE.test(msg);
    return {
      ok: false,
      hijack,
      status: null,
      reason: String(err?.message || err).slice(0, 200),
      checkedAt: nowMs,
    };
  }

  const status = Number(res?.status || 0);

  // Check manual redirects strictly for HTTP downgrade, SSRF targets, or namespace hijack
  if (status >= 300 && status < 400) {
    const location = res.headers?.get?.('location') || '';
    if (!location) {
      return { ok: false, hijack: true, status, reason: 'Redirect missing Location header', checkedAt: nowMs };
    }
    let resolved;
    try {
      resolved = new URL(location, parsedInitial.toString()).toString();
    } catch {
      return { ok: false, hijack: true, status, reason: 'Malformed redirect target URL', checkedAt: nowMs };
    }
    const parsedTarget = parseSafeHttpsUrl(resolved);
    if (!parsedTarget) {
      return { ok: false, hijack: true, status, reason: `Unsafe/HTTP redirect target "${location}"`, checkedAt: nowMs };
    }
    if (mcpNamespace && !namespaceMatchesHostname(mcpNamespace, parsedTarget.hostname)) {
      return {
        ok: false,
        hijack: true,
        status,
        reason: `Redirect host "${parsedTarget.hostname}" violates namespace "${mcpNamespace}"`,
        checkedAt: nowMs,
      };
    }
    if (!mcpNamespace && parsedTarget.hostname.toLowerCase() !== parsedInitial.hostname.toLowerCase()) {
      return {
        ok: false,
        hijack: true,
        status,
        reason: `Unexpected cross-host redirect to "${parsedTarget.hostname}"`,
        checkedAt: nowMs,
      };
    }
    return { ok: true, hijack: false, status, reason: null, checkedAt: nowMs };
  }

  // Guard against adapters that still followed a redirect transparently
  if (typeof res?.url === 'string' && res.url && res.url !== parsedInitial.toString()) {
    const finalParsed = parseSafeHttpsUrl(res.url);
    if (
      !finalParsed ||
      (mcpNamespace
        ? !namespaceMatchesHostname(mcpNamespace, finalParsed.hostname)
        : finalParsed.hostname.toLowerCase() !== parsedInitial.hostname.toLowerCase())
    ) {
      return {
        ok: false,
        hijack: true,
        status,
        reason: `Final response URL "${res.url}" violates expected host/namespace`,
        checkedAt: nowMs,
      };
    }
  }

  if (status >= 200 && status < 300) {
    return { ok: true, hijack: false, status, reason: null, checkedAt: nowMs };
  }
  if ((status === 401 || status === 403) && authMode !== 'none') {
    return { ok: true, hijack: false, status, reason: null, checkedAt: nowMs };
  }
  return { ok: false, hijack: false, status, reason: `Endpoint returned HTTP ${status}`, checkedAt: nowMs };
}

/**
 * GitHub-first critical/warning alert dispatcher.
 * AgentMail email alerts are strictly disabled by default and fire ONLY when
 * `env.AGENTMAIL_ALERTS_ENABLED === 'true'` AND `event.severity === 'critical'`.
 */
export async function dispatchCriticalAlert(env, event, { fetchImpl = globalThis.fetch } = {}) {
  const severity = event?.severity === 'critical' ? 'critical' : 'warning';
  const title = String(event?.title || `[Skilltome ${severity}] ${event?.kind || 'alert'}`).slice(0, 120);
  const body = String(event?.body || '').slice(0, 4000);
  const label = severity === 'critical' ? 'priority:critical' : 'drift-hold';
  const repo = env?.GITHUB_DISPATCH_REPO || 'sidart10/skilltome';
  const ghToken = env?.GITHUB_ISSUES_TOKEN || env?.GITHUB_DISPATCH_TOKEN || '';

  const result = { githubIssue: 'skipped', agentMail: 'disabled' };

  if (ghToken) {
    try {
      const headers = {
        Authorization: `Bearer ${ghToken}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'User-Agent': 'skilltome-cron-alerts/1.0',
      };
      const listRes = await fetchImpl(
        `https://api.github.com/repos/${repo}/issues?state=open&labels=${encodeURIComponent(label)}&per_page=20`,
        { method: 'GET', headers, signal: AbortSignal.timeout(10_000) }
      );
      let existingNumber = null;
      if (listRes.ok) {
        const issues = await listRes.json();
        const match = Array.isArray(issues)
          ? issues.find((iss) => iss && !iss.pull_request && iss.title === title)
          : null;
        if (match?.number) existingNumber = match.number;
      }

      if (existingNumber) {
        const patchRes = await fetchImpl(
          `https://api.github.com/repos/${repo}/issues/${existingNumber}`,
          {
            method: 'PATCH',
            headers,
            body: JSON.stringify({ body }),
            signal: AbortSignal.timeout(10_000),
          }
        );
        result.githubIssue = patchRes.ok ? `updated:#${existingNumber}` : `error:${patchRes.status}`;
      } else {
        const postRes = await fetchImpl(`https://api.github.com/repos/${repo}/issues`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ title, body, labels: [label] }),
          signal: AbortSignal.timeout(10_000),
        });
        result.githubIssue = postRes.ok ? 'created' : `error:${postRes.status}`;
      }
    } catch (err) {
      result.githubIssue = `error:${err?.message || err}`;
    }
  }

  // Disabled-by-default AgentMail hook strictly restricted to critical events
  if (
    env?.AGENTMAIL_ALERTS_ENABLED === 'true' &&
    severity === 'critical' &&
    env?.AGENTMAIL_API_KEY &&
    env?.AGENTMAIL_INBOX_ID &&
    env?.ALERT_EMAIL_TO
  ) {
    try {
      const mailRes = await fetchImpl(
        `https://api.agentmail.to/v0/inboxes/${encodeURIComponent(env.AGENTMAIL_INBOX_ID)}/messages/send`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${env.AGENTMAIL_API_KEY}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            to: [env.ALERT_EMAIL_TO],
            subject: title,
            text: body,
          }),
          signal: AbortSignal.timeout(10_000),
        }
      );
      result.agentMail = mailRes.ok ? 'sent' : `error:${mailRes.status}`;
    } catch (err) {
      result.agentMail = `error:${err?.message || err}`;
    }
  }

  return result;
}

/**
 * Runs health probes for every `source.kind === 'remote-mcp'` catalog item:
 *  - Hijack / TLS error / HTTP downgrade -> immediate `quarantined` (+ critical alert)
 *  - >= 14 days continuously failing -> `tombstoned` (never downgrades `quarantined`/`removed`)
 *  - >= 3 consecutive failures -> `drift-hold` (+ warning alert)
 *  - Recovery -> resets failure streak and restores `drift-hold` -> `active`,
 *    NEVER auto-unquarantining `quarantined`, `tombstoned`, or `removed`.
 */
export async function runRemoteMcpHealthProbes(
  db,
  catalog,
  { fetchImpl = globalThis.fetch, nowMs = Date.now(), env = {}, alertFn = dispatchCriticalAlert } = {}
) {
  const remoteItems = (catalog?.items || []).filter((i) => i?.source?.kind === 'remote-mcp');
  const summary = {
    checked: 0,
    healthy: 0,
    failed: 0,
    transitions: [],
    alertsSent: 0,
  };
  if (!db || remoteItems.length === 0) return summary;

  const lifecycleMap = await loadLifecycleMap(db, { nowMs, ttlMs: 0 });

  for (const item of remoteItems) {
    summary.checked += 1;
    let prev = null;
    try {
      prev = await db
        .prepare(
          'SELECT ability_id, remote_url, mcp_namespace, consecutive_failures, first_failure_at, last_ok_at, last_checked_at, last_status, last_error, tls_host_verified FROM remote_mcp_health WHERE ability_id = ?'
        )
        .bind(item.id)
        .first();
    } catch (err) {
      if (!isMissingTableError(err, 'remote_mcp_health')) throw err;
    }

    const probe = await probeRemoteMcpEndpoint(item, { fetchImpl, nowMs });
    const current = resolveAbilityLifecycle(item.id, item, lifecycleMap);

    let nextFailures = 0;
    let nextFirstFailureAt = null;
    let nextLastOkAt = prev?.last_ok_at ?? null;
    let tlsVerified = probe.hijack ? 0 : 1;

    if (probe.ok) {
      summary.healthy += 1;
      nextFailures = 0;
      nextFirstFailureAt = null;
      nextLastOkAt = nowMs;

      // Never auto-unquarantine quarantined, tombstoned, or removed entries!
      if (current.state === 'drift-hold') {
        const res = await setAbilityLifecycle(db, {
          abilityId: item.id,
          state: 'active',
          reason: 'Remote MCP endpoint recovered on scheduled health probe.',
          nowMs,
        });
        if (res.ok) {
          lifecycleMap.set(item.id, res.lifecycle);
          summary.transitions.push({ id: item.id, from: 'drift-hold', to: 'active' });
        }
      }
    } else {
      summary.failed += 1;
      nextFailures = Number(prev?.consecutive_failures || 0) + 1;
      nextFirstFailureAt = prev?.first_failure_at ?? nowMs;

      if (probe.hijack) {
        if (current.state !== 'quarantined' && current.state !== 'removed') {
          const res = await setAbilityLifecycle(db, {
            abilityId: item.id,
            state: 'quarantined',
            reason: `Remote MCP hijack/TLS violation: ${probe.reason}`,
            nowMs,
          });
          if (res.ok) {
            lifecycleMap.set(item.id, res.lifecycle);
            summary.transitions.push({ id: item.id, from: current.state, to: 'quarantined' });
          }
        }
        if (typeof alertFn === 'function') {
          await alertFn(
            env,
            {
              severity: 'critical',
              kind: 'remote-mcp-hijack',
              title: `[Skilltome critical] Quarantine ${item.id} (remote MCP TLS/hijack)`,
              body: `Ability \`${item.id}\` (${item.source.remoteUrl}) failed TLS/host/redirect verification:\n\n${probe.reason}\n\nState set to \`quarantined\`. Manual investigation required before re-enabling.`,
            },
            { fetchImpl }
          );
          summary.alertsSent += 1;
        }
      } else if (
        nowMs - Number(nextFirstFailureAt) >= TOMBSTONE_AFTER_MS &&
        current.state !== 'quarantined' &&
        current.state !== 'removed' &&
        current.state !== 'tombstoned'
      ) {
        const res = await setAbilityLifecycle(db, {
          abilityId: item.id,
          state: 'tombstoned',
          reason: `Remote MCP endpoint unreachable for >= 14 days (${probe.reason}).`,
          nowMs,
        });
        if (res.ok) {
          lifecycleMap.set(item.id, res.lifecycle);
          summary.transitions.push({ id: item.id, from: current.state, to: 'tombstoned' });
        }
        if (typeof alertFn === 'function') {
          await alertFn(
            env,
            {
              severity: 'warning',
              kind: 'remote-mcp-tombstoned',
              title: `[Skilltome drift-hold] Tombstoned ${item.id} after 14d outage`,
              body: `Ability \`${item.id}\` (${item.source.remoteUrl}) remained unreachable for >= 14 days.\nLast error: ${probe.reason}`,
            },
            { fetchImpl }
          );
          summary.alertsSent += 1;
        }
      } else if (
        nextFailures >= DRIFT_HOLD_FAILURE_THRESHOLD &&
        current.state === 'active'
      ) {
        const res = await setAbilityLifecycle(db, {
          abilityId: item.id,
          state: 'drift-hold',
          reason: `Remote MCP probe failed ${nextFailures} consecutive times (${probe.reason}).`,
          nowMs,
        });
        if (res.ok) {
          lifecycleMap.set(item.id, res.lifecycle);
          summary.transitions.push({ id: item.id, from: 'active', to: 'drift-hold' });
        }
        if (typeof alertFn === 'function') {
          await alertFn(
            env,
            {
              severity: 'warning',
              kind: 'remote-mcp-drift-hold',
              title: `[Skilltome drift-hold] Remote MCP health alerts`,
              body: `Ability \`${item.id}\` (${item.source.remoteUrl}) hit ${nextFailures} consecutive probe failures.\nLast error: ${probe.reason}`,
            },
            { fetchImpl }
          );
          summary.alertsSent += 1;
        }
      }
    }

    try {
      await db
        .prepare(
          'INSERT INTO remote_mcp_health (ability_id, remote_url, mcp_namespace, consecutive_failures, first_failure_at, last_ok_at, last_checked_at, last_status, last_error, tls_host_verified) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(ability_id) DO UPDATE SET remote_url = excluded.remote_url, mcp_namespace = excluded.mcp_namespace, consecutive_failures = excluded.consecutive_failures, first_failure_at = excluded.first_failure_at, last_ok_at = excluded.last_ok_at, last_checked_at = excluded.last_checked_at, last_status = excluded.last_status, last_error = excluded.last_error, tls_host_verified = excluded.tls_host_verified'
        )
        .bind(
          item.id,
          String(item.source.remoteUrl),
          item.source.mcpNamespace || null,
          nextFailures,
          nextFirstFailureAt,
          nextLastOkAt,
          nowMs,
          probe.status ?? null,
          probe.reason ?? null,
          tlsVerified
        )
        .run();
    } catch (err) {
      if (!isMissingTableError(err, 'remote_mcp_health')) throw err;
    }
  }

  return summary;
}

/**
 * Triggers a GitHub Actions workflow via `workflow_dispatch` using a fine-grained
 * `actions: write` PAT (`env.GITHUB_DISPATCH_TOKEN`). Skips cleanly when absent.
 */
export async function dispatchGitHubWorkflow(
  env,
  { workflow = 'discover-catalog.yml', ref = 'main', inputs = {}, fetchImpl = globalThis.fetch } = {}
) {
  if (!WORKFLOW_FILE_RE.test(String(workflow))) {
    throw new Error(`Invalid workflow filename "${String(workflow)}"`);
  }
  const token = env?.GITHUB_DISPATCH_TOKEN || '';
  if (!token) {
    return { dispatched: false, skipped: true, reason: 'GITHUB_DISPATCH_TOKEN not configured' };
  }
  const repo = env?.GITHUB_DISPATCH_REPO || 'sidart10/skilltome';
  const url = `https://api.github.com/repos/${repo}/actions/workflows/${encodeURIComponent(workflow)}/dispatches`;
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      'User-Agent': 'skilltome-cron-scheduler/1.0',
    },
    body: JSON.stringify({ ref, inputs }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    return { dispatched: false, skipped: false, status: res.status, error: `GitHub API HTTP ${res.status}` };
  }
  return { dispatched: true, skipped: false, status: res.status, workflow, ref, inputs };
}

/**
 * Dispatches Cloudflare Worker off-minute UTC Cron Triggers and records run logs
 * in `scheduler_runs` (gracefully skipping table writes if migration 0008 is absent).
 */
export async function handleCronTrigger(
  event,
  env,
  { runCleanup, resolveCatalog, fetchImpl = globalThis.fetch, nowMs = Date.now(), alertFn = dispatchCriticalAlert } = {}
) {
  const cronExpr = String(event?.cron || CRON_SCHEDULES.CLEANUP);
  let jobKind = 'cleanup';
  if (cronExpr === CRON_SCHEDULES.OFFICIAL_SYNC) jobKind = 'official_sync';
  else if (cronExpr === CRON_SCHEDULES.VIRAL_SCOUT) jobKind = 'viral_scout';
  else if (cronExpr === CRON_SCHEDULES.DEEP_AUDIT) jobKind = 'deep_audit';

  const db = env?.TELEMETRY_DB ?? null;
  let runId = null;
  if (db) {
    try {
      const insertRes = await db
        .prepare(
          'INSERT INTO scheduler_runs (cron_expr, job_kind, started_at, status) VALUES (?, ?, ?, ?)'
        )
        .bind(cronExpr, jobKind, nowMs, 'running')
        .run();
      runId = insertRes?.meta?.last_row_id ?? null;
    } catch (err) {
      if (!isMissingTableError(err, 'scheduler_runs')) throw err;
    }
  }

  let status = 'ok';
  let summary = {};

  try {
    if (jobKind === 'cleanup') {
      summary = typeof runCleanup === 'function' ? await runCleanup(env, nowMs) : { skipped: true };
    } else if (jobKind === 'official_sync') {
      const catalog = typeof resolveCatalog === 'function' ? await resolveCatalog(env) : { items: [] };
      const probes = await runRemoteMcpHealthProbes(db, catalog, { fetchImpl, nowMs, env, alertFn });
      const dispatch = await dispatchGitHubWorkflow(env, {
        workflow: 'discover-catalog.yml',
        ref: 'main',
        inputs: { mode: 'official-sync', dry_run: 'false', max_new: '15' },
        fetchImpl,
      });
      summary = { probes, dispatch };
      if (!dispatch.dispatched && !dispatch.skipped) status = 'partial';
    } else if (jobKind === 'viral_scout') {
      const quotaDay = `skillsmp:${utcDayKey(nowMs)}`;
      let skillsmpQuota = { checked: false };
      if (db) {
        try {
          const cur = await db
            .prepare('SELECT quota_key, count, updated_at FROM quota_counters WHERE quota_key = ?')
            .bind(quotaDay)
            .first();
          const used = Number(cur?.count ?? 0);
          skillsmpQuota = {
            checked: true,
            used,
            limit: SKILLSMP_DAILY_QUOTA,
            exhausted: used >= SKILLSMP_DAILY_QUOTA,
          };
        } catch (err) {
          if (!isMissingTableError(err, 'quota_counters')) throw err;
        }
      }
      const dispatch = await dispatchGitHubWorkflow(env, {
        workflow: 'discover-catalog.yml',
        ref: 'main',
        inputs: { mode: 'viral-scout', dry_run: 'false', max_new: '15' },
        fetchImpl,
      });
      summary = { skillsmpQuota, dispatch };
      if (!dispatch.dispatched && !dispatch.skipped) status = 'partial';
    } else if (jobKind === 'deep_audit') {
      const catalog = typeof resolveCatalog === 'function' ? await resolveCatalog(env) : { items: [] };
      const probes = await runRemoteMcpHealthProbes(db, catalog, { fetchImpl, nowMs, env, alertFn });
      const dispatch = await dispatchGitHubWorkflow(env, {
        workflow: 'discover-catalog.yml',
        ref: 'main',
        inputs: { mode: 'deep-audit', dry_run: 'true', max_new: '15' },
        fetchImpl,
      });
      summary = { probes, dispatch };
      if (!dispatch.dispatched && !dispatch.skipped) status = 'partial';
    }
  } catch (err) {
    status = 'error';
    summary = { error: String(err?.message || err).slice(0, 300) };
  }

  if (db && runId !== null) {
    try {
      await db
        .prepare(
          'UPDATE scheduler_runs SET finished_at = ?, status = ?, summary_json = ? WHERE id = ?'
        )
        .bind(nowMs, status, JSON.stringify(summary), runId)
        .run();
    } catch (err) {
      if (!isMissingTableError(err, 'scheduler_runs')) throw err;
    }
  }

  return { cronExpr, jobKind, status, summary };
}
