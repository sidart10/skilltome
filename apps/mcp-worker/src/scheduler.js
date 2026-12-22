import { namespaceMatchesHostname, parseSafeHttpsUrl } from '@skilltome/schema';
import { loadLifecycleMap, resolveAbilityLifecycle } from './lifecycle.js';

export const CRON_SCHEDULES = Object.freeze({
  CLEANUP: '0 3 * * *',
  OFFICIAL_SYNC: '17 4 * * *',
  VIRAL_SCOUT: '23 14 * * *',
  DEEP_AUDIT: '37 5 * * SUN',
});

export const SKILLSMP_DAILY_QUOTA = 50;
export const DEFAULT_DAILY_STAGE2_CAP = 100;
export const SOFT_MONTHLY_USD_ALERT = 15;
export const HARD_MONTHLY_USD_STOP = 25;

const TOMBSTONE_AFTER_MS = 14 * 86_400 * 1000;
const DRIFT_HOLD_FAILURE_THRESHOLD = 3;
const WORKFLOW_FILE_RE = /^[a-z0-9._-]+\.ya?ml$/i;
const GITHUB_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const TLS_OR_CERT_ERROR_RE =
  /cert_|err_tls|unable_to_verify|self[- ]signed|altnames|hostname\/ip does not match|certificate (?:has expired|is not yet valid|verify failed)|depth_zero_self_signed|err_ssl/i;

function isMissingTableError(err, tableName) {
  const msg = String(err?.message || err || '').toLowerCase();
  return msg.includes('no such table') && msg.includes(String(tableName).toLowerCase());
}

function utcDayKey(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function utcMonthKey(ms) {
  return new Date(ms).toISOString().slice(0, 7);
}

function stripHeaderControls(value) {
  return String(value ?? '').replace(/[\r\n\x00-\x1f\x7f]+/g, ' ').trim();
}

function validateRepo(raw) {
  const repo = typeof raw === 'string' && raw.trim() ? raw.trim() : 'sidart10/skilltome';
  return GITHUB_REPO_RE.test(repo) ? repo : null;
}

async function cancelBody(res) {
  try {
    await res?.body?.cancel?.();
  } catch {
    // Ignore stream cancellation error
  }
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
 * Reads current UTC day & month Stage 2 spend snapshot from D1 `budget_ledger`.
 */
export async function getD1BudgetSnapshot(
  db,
  nowMs = Date.now(),
  {
    dailyCallCap = DEFAULT_DAILY_STAGE2_CAP,
    softMonthlyUsd = SOFT_MONTHLY_USD_ALERT,
    hardMonthlyUsd = HARD_MONTHLY_USD_STOP,
  } = {}
) {
  const dayKey = utcDayKey(nowMs);
  const monthKey = utcMonthKey(nowMs);
  const dayRow = db
    ? await db
        .prepare(
          'SELECT period_key, period_kind, stage2_calls, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, estimated_usd, soft_alert_sent, hard_stop_triggered, updated_at FROM budget_ledger WHERE period_key = ?'
        )
        .bind(dayKey)
        .first()
    : null;
  const monthRow = db
    ? await db
        .prepare(
          'SELECT period_key, period_kind, stage2_calls, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, estimated_usd, soft_alert_sent, hard_stop_triggered, updated_at FROM budget_ledger WHERE period_key = ?'
        )
        .bind(monthKey)
        .first()
    : null;

  const dailyCalls = Number(dayRow?.stage2_calls ?? 0);
  const monthlyUsd = Number(monthRow?.estimated_usd ?? 0);
  return {
    dayKey,
    monthKey,
    dailyCalls,
    dailyCallCap,
    dailyUsd: Number(Number(dayRow?.estimated_usd ?? 0).toFixed(6)),
    monthlyCalls: Number(monthRow?.stage2_calls ?? 0),
    monthlyUsd: Number(monthlyUsd.toFixed(6)),
    softMonthlyUsd,
    hardMonthlyUsd,
    softAlertSent: Boolean(monthRow?.soft_alert_sent),
    hardStopTriggered: Boolean(monthRow?.hard_stop_triggered) || monthlyUsd >= hardMonthlyUsd,
  };
}

/**
 * Records a Stage 2 usage event into D1 `budget_ledger` (UTC day + month buckets).
 */
export async function recordD1BudgetUsage(
  db,
  usage = {},
  nowMs = Date.now(),
  {
    dailyCallCap = DEFAULT_DAILY_STAGE2_CAP,
    softMonthlyUsd = SOFT_MONTHLY_USD_ALERT,
    hardMonthlyUsd = HARD_MONTHLY_USD_STOP,
  } = {}
) {
  if (!db) {
    throw new Error('D1 binding unavailable for budget_ledger');
  }
  const nonNegInt = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : 0);
  const inTok = nonNegInt(usage.inputTokens);
  const outTok = nonNegInt(usage.outputTokens);
  const crTok = nonNegInt(usage.cacheReadTokens);
  const cwTok = nonNegInt(usage.cacheWriteTokens);
  const usd = Number(
    (
      (inTok / 1_000_000) * 1.0 +
      (outTok / 1_000_000) * 5.0 +
      (crTok / 1_000_000) * 0.1 +
      (cwTok / 1_000_000) * 1.25
    ).toFixed(6)
  );

  const dayKey = utcDayKey(nowMs);
  const monthKey = utcMonthKey(nowMs);
  for (const [periodKey, periodKind] of [[dayKey, 'day'], [monthKey, 'month']]) {
    const prev = await db
      .prepare(
        'SELECT period_key, period_kind, stage2_calls, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, estimated_usd, soft_alert_sent, hard_stop_triggered, updated_at FROM budget_ledger WHERE period_key = ?'
      )
      .bind(periodKey)
      .first();
    const nextUsd = Number((Number(prev?.estimated_usd ?? 0) + usd).toFixed(6));
    const softFlag =
      periodKind === 'month' && (Boolean(prev?.soft_alert_sent) || nextUsd >= softMonthlyUsd) ? 1 : 0;
    const hardFlag =
      periodKind === 'month' && (Boolean(prev?.hard_stop_triggered) || nextUsd >= hardMonthlyUsd) ? 1 : 0;
    await db
      .prepare(
        'INSERT INTO budget_ledger (period_key, period_kind, stage2_calls, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, estimated_usd, soft_alert_sent, hard_stop_triggered, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(period_key) DO UPDATE SET stage2_calls = excluded.stage2_calls, input_tokens = excluded.input_tokens, output_tokens = excluded.output_tokens, cache_read_tokens = excluded.cache_read_tokens, cache_write_tokens = excluded.cache_write_tokens, estimated_usd = excluded.estimated_usd, soft_alert_sent = excluded.soft_alert_sent, hard_stop_triggered = excluded.hard_stop_triggered, updated_at = excluded.updated_at'
      )
      .bind(
        periodKey,
        periodKind,
        Number(prev?.stage2_calls ?? 0) + 1,
        Number(prev?.input_tokens ?? 0) + inTok,
        Number(prev?.output_tokens ?? 0) + outTok,
        Number(prev?.cache_read_tokens ?? 0) + crTok,
        Number(prev?.cache_write_tokens ?? 0) + cwTok,
        nextUsd,
        softFlag,
        hardFlag,
        nowMs
      )
      .run();
  }

  return getD1BudgetSnapshot(db, nowMs, { dailyCallCap, softMonthlyUsd, hardMonthlyUsd });
}

async function transitionLifecycleConditional(db, { abilityId, state, reason, nowMs }) {
  const cleanReason = String(reason || '').replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 240) || null;
  if (state === 'active') {
    const res = await db
      .prepare(
        "UPDATE ability_lifecycle SET state = 'active', reason = ?, effective_at = ?, superseded_by = NULL, held_commit = NULL, updated_at = ? WHERE ability_id = ? AND state = 'drift-hold'"
      )
      .bind(cleanReason, nowMs, nowMs, abilityId)
      .run();
    return Boolean(res?.meta?.changes > 0);
  }
  if (state === 'quarantined') {
    const res = await db
      .prepare(
        "INSERT INTO ability_lifecycle (ability_id, state, reason, effective_at, superseded_by, held_commit, updated_at) VALUES (?, 'quarantined', ?, ?, NULL, NULL, ?) ON CONFLICT(ability_id) DO UPDATE SET state = 'quarantined', reason = excluded.reason, effective_at = excluded.effective_at, superseded_by = NULL, held_commit = NULL, updated_at = excluded.updated_at WHERE ability_lifecycle.state NOT IN ('quarantined', 'removed')"
      )
      .bind(abilityId, cleanReason, nowMs, nowMs)
      .run();
    return Boolean(res?.meta?.changes > 0);
  }
  if (state === 'tombstoned') {
    const res = await db
      .prepare(
        "INSERT INTO ability_lifecycle (ability_id, state, reason, effective_at, superseded_by, held_commit, updated_at) VALUES (?, 'tombstoned', ?, ?, NULL, NULL, ?) ON CONFLICT(ability_id) DO UPDATE SET state = 'tombstoned', reason = excluded.reason, effective_at = excluded.effective_at, superseded_by = NULL, held_commit = NULL, updated_at = excluded.updated_at WHERE ability_lifecycle.state NOT IN ('quarantined', 'removed', 'tombstoned')"
      )
      .bind(abilityId, cleanReason, nowMs, nowMs)
      .run();
    return Boolean(res?.meta?.changes > 0);
  }
  if (state === 'drift-hold') {
    const res = await db
      .prepare(
        "INSERT INTO ability_lifecycle (ability_id, state, reason, effective_at, superseded_by, held_commit, updated_at) VALUES (?, 'drift-hold', ?, ?, NULL, NULL, ?) ON CONFLICT(ability_id) DO UPDATE SET state = 'drift-hold', reason = excluded.reason, effective_at = excluded.effective_at, superseded_by = NULL, held_commit = NULL, updated_at = excluded.updated_at WHERE ability_lifecycle.state = 'active'"
      )
      .bind(abilityId, cleanReason, nowMs, nowMs)
      .run();
    return Boolean(res?.meta?.changes > 0);
  }
  return false;
}

/**
 * Probes a hosted `remote-mcp` endpoint via Streamable HTTP `initialize`.
 * Follows at most 1 validated HTTPS redirect hop; rejects HTTP downgrades,
 * cross-namespace redirects, TLS cert errors (`hijack: true`), unverified 403s,
 * and 401s lacking `WWW-Authenticate`. Always cancels response bodies.
 */
export async function probeRemoteMcpEndpoint(
  item,
  { fetchImpl = globalThis.fetch, nowMs = Date.now() } = {}
) {
  const remoteUrl = item?.source?.remoteUrl;
  const mcpNamespace = item?.source?.namespace || item?.source?.mcpNamespace || null;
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

  let currentUrl = parsedInitial;
  for (let hop = 0; hop < 2; hop += 1) {
    let res;
    try {
      res = await fetchImpl(currentUrl.toString(), {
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
      const msg = `${err?.cause?.code || ''} ${err?.cause?.message || ''} ${err?.message || err}`;
      const hijack = TLS_OR_CERT_ERROR_RE.test(msg);
      return {
        ok: false,
        hijack,
        status: null,
        reason: String(err?.message || err).slice(0, 200),
        checkedAt: nowMs,
      };
    }

    try {
      const status = Number(res?.status || 0);

      // Guard against fetch adapters that transparently followed redirects
      if (typeof res?.url === 'string' && res.url && res.url !== currentUrl.toString()) {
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

      if (status >= 300 && status < 400) {
        const location = res.headers?.get?.('location') || '';
        if (!location) {
          return { ok: false, hijack: false, status, reason: 'Redirect missing Location header', checkedAt: nowMs };
        }
        let resolved;
        try {
          resolved = new URL(location, currentUrl.toString()).toString();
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
        if (hop === 1) {
          return { ok: false, hijack: false, status, reason: 'Exceeded maximum redirect hop count', checkedAt: nowMs };
        }
        currentUrl = parsedTarget;
        continue;
      }

      if (status >= 200 && status < 300) {
        return { ok: true, hijack: false, status, reason: null, checkedAt: nowMs };
      }
      if (status === 401 && authMode !== 'none' && res.headers?.get?.('www-authenticate')) {
        return { ok: true, hijack: false, status, reason: null, checkedAt: nowMs };
      }
      return { ok: false, hijack: false, status, reason: `Endpoint returned HTTP ${status}`, checkedAt: nowMs };
    } finally {
      await cancelBody(res);
    }
  }

  return { ok: false, hijack: false, status: null, reason: 'Redirect limit exceeded', checkedAt: nowMs };
}

/**
 * GitHub-first critical/warning alert dispatcher.
 * AgentMail email alerts are strictly disabled by default and fire ONLY when
 * `env.AGENTMAIL_ALERTS_ENABLED === 'true'` AND `event.severity === 'critical'`.
 */
export async function dispatchCriticalAlert(env, event, { fetchImpl = globalThis.fetch } = {}) {
  const severity = event?.severity === 'critical' ? 'critical' : 'warning';
  const title = stripHeaderControls(event?.title || `[Skilltome ${severity}] ${event?.kind || 'alert'}`).slice(0, 120);
  const body = String(event?.body || '').slice(0, 4000);
  const label = severity === 'critical' ? 'priority:critical' : 'drift-hold';
  const repo = validateRepo(env?.GITHUB_DISPATCH_REPO);
  const ghToken = env?.GITHUB_ISSUES_TOKEN || env?.GITHUB_DISPATCH_TOKEN || '';

  const result = { githubIssue: 'skipped', agentMail: 'disabled' };

  if (ghToken && repo) {
    let listRes = null;
    try {
      const headers = {
        Authorization: `Bearer ${ghToken}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'User-Agent': 'skilltome-cron-alerts/1.0',
      };
      listRes = await fetchImpl(
        `https://api.github.com/repos/${repo}/issues?state=open&labels=${encodeURIComponent(label)}&per_page=100`,
        { method: 'GET', headers, signal: AbortSignal.timeout(10_000) }
      );
      let existingNumber = null;
      if (listRes.ok) {
        const issues = await listRes.json();
        const match = Array.isArray(issues)
          ? issues.find((iss) => iss && !iss.pull_request && iss.title === title)
          : null;
        if (match?.number) existingNumber = match.number;
      } else {
        await cancelBody(listRes);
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
        await cancelBody(patchRes);
      } else {
        const postRes = await fetchImpl(`https://api.github.com/repos/${repo}/issues`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ title, body, labels: [label] }),
          signal: AbortSignal.timeout(10_000),
        });
        result.githubIssue = postRes.ok ? 'created' : `error:${postRes.status}`;
        await cancelBody(postRes);
      }
    } catch (err) {
      if (listRes) await cancelBody(listRes);
      result.githubIssue = `error:${err?.message || err}`;
    }
  } else if (ghToken && !repo) {
    result.githubIssue = 'error:invalid-repo';
  }

  // Disabled-by-default AgentMail hook strictly restricted to critical events
  if (
    env?.AGENTMAIL_ALERTS_ENABLED === 'true' &&
    severity === 'critical' &&
    env?.AGENTMAIL_API_KEY &&
    env?.AGENTMAIL_INBOX_ID &&
    env?.ALERT_EMAIL_TO
  ) {
    let mailRes = null;
    try {
      mailRes = await fetchImpl(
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
    } finally {
      if (mailRes) await cancelBody(mailRes);
    }
  }

  return result;
}

function didDeliverAlert(alertResult) {
  if (!alertResult || typeof alertResult !== 'object') return false;
  const gh = String(alertResult.githubIssue || '');
  return gh === 'created' || gh.startsWith('updated:') || alertResult.agentMail === 'sent';
}

/**
 * Runs health probes for every `source.kind === 'remote-mcp'` catalog item using
 * conditional SQL transitions (prevents TOCTOU overwrites of manual admin overrides).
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
    const mcpNamespace = item?.source?.namespace || item?.source?.mcpNamespace || null;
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
    const tlsVerified = probe.ok ? 1 : probe.hijack ? 0 : (prev?.tls_host_verified ?? 0);

    if (probe.ok) {
      summary.healthy += 1;
      nextFailures = 0;
      nextFirstFailureAt = null;
      nextLastOkAt = nowMs;

      // Conditional update: ONLY restores drift-hold -> active; NEVER touches quarantined/tombstoned/removed
      if (current.state === 'drift-hold') {
        const changed = await transitionLifecycleConditional(db, {
          abilityId: item.id,
          state: 'active',
          reason: 'Remote MCP endpoint recovered on scheduled health probe.',
          nowMs,
        });
        if (changed) {
          lifecycleMap.set(item.id, { ...current, state: 'active', updatedAt: nowMs });
          summary.transitions.push({ id: item.id, from: 'drift-hold', to: 'active' });
        }
      }
    } else {
      summary.failed += 1;
      nextFailures = Number(prev?.consecutive_failures || 0) + 1;
      nextFirstFailureAt = prev?.first_failure_at ?? nowMs;

      if (probe.hijack) {
        if (current.state !== 'quarantined' && current.state !== 'removed') {
          const changed = await transitionLifecycleConditional(db, {
            abilityId: item.id,
            state: 'quarantined',
            reason: `Remote MCP hijack/TLS violation: ${probe.reason}`,
            nowMs,
          });
          if (changed) {
            lifecycleMap.set(item.id, { ...current, state: 'quarantined', updatedAt: nowMs });
            summary.transitions.push({ id: item.id, from: current.state, to: 'quarantined' });
            if (typeof alertFn === 'function') {
              const alertRes = await alertFn(
                env,
                {
                  severity: 'critical',
                  kind: 'remote-mcp-hijack',
                  title: `[Skilltome critical] Quarantine ${item.id} (remote MCP TLS/hijack)`,
                  body: `Ability \`${item.id}\` (${item.source.remoteUrl}) failed TLS/host/redirect verification:\n\n${probe.reason}\n\nState set to \`quarantined\`. Manual investigation required before re-enabling.`,
                },
                { fetchImpl }
              );
              if (didDeliverAlert(alertRes)) summary.alertsSent += 1;
            }
          }
        }
      } else if (
        nowMs - Number(nextFirstFailureAt) >= TOMBSTONE_AFTER_MS &&
        current.state !== 'quarantined' &&
        current.state !== 'removed' &&
        current.state !== 'tombstoned'
      ) {
        const changed = await transitionLifecycleConditional(db, {
          abilityId: item.id,
          state: 'tombstoned',
          reason: `Remote MCP endpoint unreachable for >= 14 days (${probe.reason}).`,
          nowMs,
        });
        if (changed) {
          lifecycleMap.set(item.id, { ...current, state: 'tombstoned', updatedAt: nowMs });
          summary.transitions.push({ id: item.id, from: current.state, to: 'tombstoned' });
          if (typeof alertFn === 'function') {
            const alertRes = await alertFn(
              env,
              {
                severity: 'warning',
                kind: 'remote-mcp-tombstoned',
                title: `[Skilltome drift-hold] Tombstoned ${item.id} after 14d outage`,
                body: `Ability \`${item.id}\` (${item.source.remoteUrl}) remained unreachable for >= 14 days.\nLast error: ${probe.reason}`,
              },
              { fetchImpl }
            );
            if (didDeliverAlert(alertRes)) summary.alertsSent += 1;
          }
        }
      } else if (
        nextFailures >= DRIFT_HOLD_FAILURE_THRESHOLD &&
        current.state === 'active'
      ) {
        const changed = await transitionLifecycleConditional(db, {
          abilityId: item.id,
          state: 'drift-hold',
          reason: `Remote MCP probe failed ${nextFailures} consecutive times (${probe.reason}).`,
          nowMs,
        });
        if (changed) {
          lifecycleMap.set(item.id, { ...current, state: 'drift-hold', updatedAt: nowMs });
          summary.transitions.push({ id: item.id, from: 'active', to: 'drift-hold' });
          if (typeof alertFn === 'function') {
            const alertRes = await alertFn(
              env,
              {
                severity: 'warning',
                kind: 'remote-mcp-drift-hold',
                title: `[Skilltome drift-hold] Remote MCP ${item.id} unavailable`,
                body: `Ability \`${item.id}\` (${item.source.remoteUrl}) hit ${nextFailures} consecutive probe failures.\nLast error: ${probe.reason}`,
              },
              { fetchImpl }
            );
            if (didDeliverAlert(alertRes)) summary.alertsSent += 1;
          }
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
          mcpNamespace,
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
  const repo = validateRepo(env?.GITHUB_DISPATCH_REPO);
  if (!repo) {
    return { dispatched: false, skipped: false, status: null, error: 'Invalid GITHUB_DISPATCH_REPO' };
  }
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
  await cancelBody(res);
  if (!res.ok) {
    return { dispatched: false, skipped: false, status: res.status, error: `GitHub API HTTP ${res.status}` };
  }
  return { dispatched: true, skipped: false, status: res.status, workflow, ref, inputs };
}

/**
 * Dispatches Cloudflare Worker off-minute UTC Cron Triggers and records run logs
 * in `scheduler_runs` (rejects unknown cron expressions cleanly).
 */
export async function handleCronTrigger(
  event,
  env,
  {
    runCleanup,
    resolveCatalog,
    fetchImpl = globalThis.fetch,
    nowMs = Date.now(),
    finishNow = () => Date.now(),
    alertFn = dispatchCriticalAlert,
  } = {}
) {
  const cronExpr = String(event?.cron ?? '');
  let jobKind = null;
  if (cronExpr === CRON_SCHEDULES.CLEANUP) jobKind = 'cleanup';
  else if (cronExpr === CRON_SCHEDULES.OFFICIAL_SYNC) jobKind = 'official_sync';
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
        .bind(cronExpr || 'unknown', jobKind || 'unknown', nowMs, 'running')
        .run();
      runId = insertRes?.meta?.last_row_id ?? null;
    } catch (err) {
      if (!isMissingTableError(err, 'scheduler_runs')) throw err;
    }
  }

  let status = 'ok';
  let summary = null;

  try {
    if (!jobKind) {
      status = 'error';
      summary = { error: `Unknown cron expression "${cronExpr}"` };
    } else if (jobKind === 'cleanup') {
      const out = typeof runCleanup === 'function' ? await runCleanup(env, nowMs) : { skipped: true };
      summary = out === undefined ? { ok: true } : out;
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

  const finishedAt = Math.max(nowMs, Number(finishNow()) || nowMs);
  if (db && runId !== null) {
    try {
      await db
        .prepare(
          'UPDATE scheduler_runs SET finished_at = ?, status = ?, summary_json = ? WHERE id = ?'
        )
        .bind(finishedAt, status, summary === undefined || summary === null ? null : JSON.stringify(summary), runId)
        .run();
    } catch (err) {
      if (!isMissingTableError(err, 'scheduler_runs')) throw err;
    }
  }

  return { cronExpr, jobKind: jobKind || 'unknown', status, summary };
}
