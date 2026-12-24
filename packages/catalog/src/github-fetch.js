const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);
const BACKOFF_MS = [2_000, 8_000, 20_000, 45_000];
const MAX_WAIT_MS = 90_000;

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Returns how long GitHub asked us to wait in ms, or null when it did not say. */
function requestedWaitMs(res, now) {
  const retryAfter = res.headers?.get?.('retry-after');
  if (retryAfter) {
    const seconds = Number(retryAfter);
    const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retryAfter) - now;
    if (Number.isFinite(ms)) return Math.max(0, ms);
  }
  if (res.headers?.get?.('x-ratelimit-remaining') === '0') {
    const reset = Number(res.headers.get('x-ratelimit-reset'));
    if (Number.isFinite(reset) && reset > 0) return Math.max(0, reset * 1000 - now);
  }
  return null;
}

/**
 * Fetches a read-only GitHub URL, waiting and retrying on rate limits, 5xx responses, and
 * dropped connections. GitHub also reports rate limits as 403, so a 403 is retried only when
 * its headers say so. Waits longer than 90s (an exhausted hourly quota) are not attempted:
 * the last response is returned so the caller reports the real status.
 */
export async function fetchGitHubWithRetry(
  url,
  { headers, timeoutMs = 20_000, fetchImpl = globalThis.fetch, sleep = defaultSleep, now = Date.now } = {}
) {
  for (let attempt = 0; ; attempt += 1) {
    const lastAttempt = attempt >= BACKOFF_MS.length;
    let wait = BACKOFF_MS[attempt] * (1 + Math.random() * 0.25);
    try {
      const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
      if (res.ok || lastAttempt) return res;
      const asked = requestedWaitMs(res, now());
      if (!RETRYABLE_STATUS.has(res.status) && !(res.status === 403 && asked !== null)) return res;
      if (asked !== null) {
        if (asked > MAX_WAIT_MS) return res;
        wait = Math.max(wait, asked);
      }
    } catch (err) {
      if (lastAttempt) throw err;
    }
    await sleep(wait);
  }
}
