import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_DAILY_STAGE2_CALL_CAP = 100;
export const SOFT_MONTHLY_USD_ALERT = 15;
export const HARD_MONTHLY_USD_STOP = 25;

export const HAIKU_55_PRICING = Object.freeze({
  inputPerMillionUsd: 1.0,
  outputPerMillionUsd: 5.0,
  cacheWritePerMillionUsd: 1.25,
  cacheReadPerMillionUsd: 0.1,
});

function nonNegInt(val) {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

function nonNegFloat(val) {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function utcDayKey(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function utcMonthKey(ms) {
  return new Date(ms).toISOString().slice(0, 7);
}

function emptyBucket() {
  return {
    stage2Calls: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    estimatedUsd: 0,
    softAlertSent: false,
    hardStopTriggered: false,
  };
}

function isValidBucket(b) {
  if (!isPlainObject(b)) return false;
  for (const key of ['stage2Calls', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'estimatedUsd']) {
    if (b[key] !== undefined && (typeof b[key] !== 'number' || !Number.isFinite(b[key]) || b[key] < 0)) {
      return false;
    }
  }
  return true;
}

/**
 * Estimates Anthropic Claude Haiku 5.5 cost (USD) for a single Stage 2 grading call.
 */
export function estimateAnthropicHaikuCostUsd({
  inputTokens = 0,
  outputTokens = 0,
  cacheReadTokens = 0,
  cacheWriteTokens = 0,
  pricing = HAIKU_55_PRICING,
} = {}) {
  const total =
    (nonNegInt(inputTokens) / 1_000_000) * pricing.inputPerMillionUsd +
    (nonNegInt(outputTokens) / 1_000_000) * pricing.outputPerMillionUsd +
    (nonNegInt(cacheReadTokens) / 1_000_000) * pricing.cacheReadPerMillionUsd +
    (nonNegInt(cacheWriteTokens) / 1_000_000) * pricing.cacheWritePerMillionUsd;
  return Number(total.toFixed(6));
}

export class SpendCapExceededError extends Error {
  constructor(message, { code, snapshot }) {
    super(message);
    this.name = 'SpendCapExceededError';
    this.code = code;
    this.snapshot = snapshot;
  }
}

/**
 * Spend circuit breaker enforcing:
 *  - Daily Stage 2 call cap (default 100/day, UTC rollover)
 *  - Monthly soft warning alert at $15 USD (fires once per UTC month)
 *  - Monthly hard stop at $25 USD (refuses further paid LLM calls until next UTC month or reset)
 *  - Fail-closed protection on corrupt/unreadable ledger files (`CORRUPT_LEDGER`)
 *
 * Persists atomically (`0600`, random temp suffix, unlink on failure) to `ledgerPath`.
 */
export class SpendCircuitBreaker {
  constructor({
    ledgerPath = null,
    dailyCallCap = DEFAULT_DAILY_STAGE2_CALL_CAP,
    softMonthlyUsd = SOFT_MONTHLY_USD_ALERT,
    hardMonthlyUsd = HARD_MONTHLY_USD_STOP,
    pricing = HAIKU_55_PRICING,
    now = () => Date.now(),
    onSoftAlert = null,
    onHardStop = null,
    shardDivisor = 1,
  } = {}) {
    this.ledgerPath = ledgerPath;
    this.dailyCallCap = Number.isFinite(Number(dailyCallCap))
      ? Math.max(0, Math.floor(Number(dailyCallCap)))
      : DEFAULT_DAILY_STAGE2_CALL_CAP;
    this.softMonthlyUsd = Number.isFinite(Number(softMonthlyUsd))
      ? Math.max(0, Number(softMonthlyUsd))
      : SOFT_MONTHLY_USD_ALERT;
    this.hardMonthlyUsd = Number.isFinite(Number(hardMonthlyUsd))
      ? Math.max(0, Number(hardMonthlyUsd))
      : HARD_MONTHLY_USD_STOP;
    this.shardDivisor = Number.isInteger(Number(shardDivisor)) && Number(shardDivisor) >= 1
      ? Number(shardDivisor)
      : 1;
    this.pricing = pricing;
    this.now = now;
    this.onSoftAlert = onSoftAlert;
    this.onHardStop = onHardStop;
    this.corruptLedger = false;
    this.corruptReason = null;

    this.state = {
      days: {},
      months: {},
    };
    this.#load();
    this.initialDayCalls = new Map();
    this.initialMonthUsd = new Map();
    for (const [k, b] of Object.entries(this.state.days)) {
      this.initialDayCalls.set(k, nonNegInt(b.stage2Calls));
    }
    for (const [k, b] of Object.entries(this.state.months)) {
      this.initialMonthUsd.set(k, nonNegFloat(b.estimatedUsd));
    }
  }

  #effectiveCaps(dayKey, monthKey) {
    if (this.shardDivisor <= 1) {
      return { dailyCap: this.dailyCallCap, hardUsd: this.hardMonthlyUsd };
    }
    const baseCalls = this.initialDayCalls.get(dayKey) ?? 0;
    const baseUsd = this.initialMonthUsd.get(monthKey) ?? 0;
    return {
      dailyCap: baseCalls + Math.floor(Math.max(0, this.dailyCallCap - baseCalls) / this.shardDivisor),
      hardUsd: Number(
        (baseUsd + Math.max(0, this.hardMonthlyUsd - baseUsd) / this.shardDivisor).toFixed(6)
      ),
    };
  }

  #load() {
    if (!this.ledgerPath || !fs.existsSync(this.ledgerPath)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.ledgerPath, 'utf8'));
      if (!isPlainObject(parsed) || !isPlainObject(parsed.days) || !isPlainObject(parsed.months)) {
        throw new Error('Spend ledger JSON missing days/months objects');
      }
      for (const b of Object.values(parsed.days)) {
        if (!isValidBucket(b)) throw new Error('Invalid day bucket in spend ledger');
      }
      for (const b of Object.values(parsed.months)) {
        if (!isValidBucket(b)) throw new Error('Invalid month bucket in spend ledger');
      }
      this.state.days = { ...parsed.days };
      this.state.months = { ...parsed.months };
    } catch (err) {
      // Fail closed on corrupt/unreadable ledger instead of resetting spend to $0
      this.corruptLedger = true;
      this.corruptReason = String(err?.message || err);
    }
  }

  #persist() {
    if (!this.ledgerPath || this.corruptLedger) return;
    fs.mkdirSync(path.dirname(this.ledgerPath), { recursive: true });
    const tmpPath = `${this.ledgerPath}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
    try {
      fs.writeFileSync(tmpPath, JSON.stringify(this.state, null, 2) + '\n', {
        encoding: 'utf8',
        mode: 0o600,
      });
      fs.renameSync(tmpPath, this.ledgerPath);
    } catch (err) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // Ignore cleanup failure
      }
      throw err;
    }
  }

  #safeNotify(fn, payload) {
    if (typeof fn !== 'function') return;
    try {
      fn(payload);
    } catch {
      // Never let alert callback exceptions mask SpendCapExceededError or discard billed results
    }
  }

  #ensureDay(dayKey) {
    if (!isPlainObject(this.state.days[dayKey])) {
      this.state.days[dayKey] = emptyBucket();
    }
    return this.state.days[dayKey];
  }

  #ensureMonth(monthKey) {
    if (!isPlainObject(this.state.months[monthKey])) {
      this.state.months[monthKey] = emptyBucket();
    }
    return this.state.months[monthKey];
  }

  getSnapshot(atMs = this.now()) {
    const dayKey = utcDayKey(atMs);
    const monthKey = utcMonthKey(atMs);
    const day = this.state.days[dayKey] ?? emptyBucket();
    const month = this.state.months[monthKey] ?? emptyBucket();
    return {
      dayKey,
      monthKey,
      dailyCalls: nonNegInt(day.stage2Calls),
      dailyCallCap: this.dailyCallCap,
      dailyUsd: Number(nonNegFloat(day.estimatedUsd).toFixed(6)),
      monthlyCalls: nonNegInt(month.stage2Calls),
      monthlyUsd: Number(nonNegFloat(month.estimatedUsd).toFixed(6)),
      softMonthlyUsd: this.softMonthlyUsd,
      hardMonthlyUsd: this.hardMonthlyUsd,
      softAlertSent: Boolean(month.softAlertSent),
      hardStopTriggered: Boolean(month.hardStopTriggered || this.corruptLedger),
      corruptLedger: this.corruptLedger,
      ...(this.corruptReason ? { corruptReason: this.corruptReason } : {}),
    };
  }

  checkCanSpend(atMs = this.now()) {
    if (this.corruptLedger) {
      const snapshot = this.getSnapshot(atMs);
      this.#safeNotify(this.onHardStop, { code: 'CORRUPT_LEDGER', snapshot });
      throw new SpendCapExceededError(
        `Spend ledger is corrupt or unreadable; failing closed (${this.corruptReason})`,
        { code: 'CORRUPT_LEDGER', snapshot }
      );
    }

    const dayKey = utcDayKey(atMs);
    const monthKey = utcMonthKey(atMs);
    const day = this.#ensureDay(dayKey);
    const month = this.#ensureMonth(monthKey);
    const { dailyCap, hardUsd } = this.#effectiveCaps(dayKey, monthKey);

    if (nonNegFloat(month.estimatedUsd) >= hardUsd) {
      const shouldNotify = !month.hardStopTriggered;
      month.hardStopTriggered = true;
      this.#persist();
      const snapshot = this.getSnapshot(atMs);
      if (shouldNotify) {
        this.#safeNotify(this.onHardStop, { code: 'MONTHLY_HARD_STOP', snapshot });
      }
      throw new SpendCapExceededError(
        `Monthly Stage 2 spend hard stop reached ($${snapshot.monthlyUsd.toFixed(4)} >= $${hardUsd})`,
        { code: 'MONTHLY_HARD_STOP', snapshot }
      );
    }

    if (nonNegInt(day.stage2Calls) >= dailyCap) {
      const snapshot = this.getSnapshot(atMs);
      throw new SpendCapExceededError(
        `Daily Stage 2 call cap reached (${snapshot.dailyCalls} >= ${dailyCap})`,
        { code: 'DAILY_CALL_CAP', snapshot }
      );
    }

    return this.getSnapshot(atMs);
  }

  recordUsage(
    { inputTokens = 0, outputTokens = 0, cacheReadTokens = 0, cacheWriteTokens = 0 } = {},
    atMs = this.now()
  ) {
    if (this.corruptLedger) {
      return {
        snapshot: this.getSnapshot(atMs),
        costUsd: 0,
        softAlertTriggered: false,
        hardStopTriggered: true,
      };
    }

    const dayKey = utcDayKey(atMs);
    const monthKey = utcMonthKey(atMs);
    const day = this.#ensureDay(dayKey);
    const month = this.#ensureMonth(monthKey);

    const inTok = nonNegInt(inputTokens);
    const outTok = nonNegInt(outputTokens);
    const crTok = nonNegInt(cacheReadTokens);
    const cwTok = nonNegInt(cacheWriteTokens);
    const usd = estimateAnthropicHaikuCostUsd({
      inputTokens: inTok,
      outputTokens: outTok,
      cacheReadTokens: crTok,
      cacheWriteTokens: cwTok,
      pricing: this.pricing,
    });

    for (const bucket of [day, month]) {
      bucket.stage2Calls = nonNegInt(bucket.stage2Calls) + 1;
      bucket.inputTokens = nonNegInt(bucket.inputTokens) + inTok;
      bucket.outputTokens = nonNegInt(bucket.outputTokens) + outTok;
      bucket.cacheReadTokens = nonNegInt(bucket.cacheReadTokens) + crTok;
      bucket.cacheWriteTokens = nonNegInt(bucket.cacheWriteTokens) + cwTok;
      bucket.estimatedUsd = Number((nonNegFloat(bucket.estimatedUsd) + usd).toFixed(6));
    }

    let softAlertTriggered = false;
    if (!month.softAlertSent && month.estimatedUsd >= this.softMonthlyUsd) {
      month.softAlertSent = true;
      softAlertTriggered = true;
    }

    let hardStopTriggered = false;
    if (!month.hardStopTriggered && month.estimatedUsd >= this.hardMonthlyUsd) {
      month.hardStopTriggered = true;
      hardStopTriggered = true;
    }

    this.#persist();
    const snapshot = this.getSnapshot(atMs);
    if (softAlertTriggered) {
      this.#safeNotify(this.onSoftAlert, { code: 'MONTHLY_SOFT_ALERT', snapshot });
    }
    if (hardStopTriggered) {
      this.#safeNotify(this.onHardStop, { code: 'MONTHLY_HARD_STOP', snapshot });
    }
    return {
      snapshot,
      costUsd: usd,
      softAlertTriggered,
      hardStopTriggered,
    };
  }
}
