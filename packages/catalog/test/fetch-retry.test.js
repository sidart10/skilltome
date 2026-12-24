import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fetchWithRetry } from '../src/fetch-upstream.js';

function sequence(steps) {
  let calls = 0;
  const fetchImpl = async () => {
    const step = steps[Math.min(calls, steps.length - 1)];
    calls += 1;
    if (step instanceof Error) throw step;
    return new Response(null, step);
  };
  return { fetchImpl, calls: () => calls };
}

describe('fetchWithRetry', () => {
  it('recovers from throttling and network errors, honoring a capped Retry-After', async () => {
    const seq = sequence([
      { status: 429, headers: { 'retry-after': '12' } },
      new TypeError('fetch failed'),
      { status: 429, headers: { 'retry-after': '9999' } },
      { status: 200 },
    ]);
    const waits = [];
    const res = await fetchWithRetry('https://example.com', {
      fetchImpl: seq.fetchImpl,
      sleep: async (ms) => waits.push(ms),
    });
    assert.equal(res.status, 200);
    assert.equal(seq.calls(), 4);
    assert.equal(waits[0], 12_000);
    assert.equal(waits[2], 30_000);
  });

  it('stops after the attempt limit and never retries a 404', async () => {
    const sleep = async () => {};
    const throttled = sequence([{ status: 429 }]);
    assert.equal((await fetchWithRetry('https://example.com', { fetchImpl: throttled.fetchImpl, sleep })).status, 429);
    assert.equal(throttled.calls(), 5);

    const offline = sequence([new TypeError('fetch failed')]);
    await assert.rejects(fetchWithRetry('https://example.com', { fetchImpl: offline.fetchImpl, sleep }), /fetch failed/);

    const missing = sequence([{ status: 404 }]);
    assert.equal((await fetchWithRetry('https://example.com', { fetchImpl: missing.fetchImpl, sleep })).status, 404);
    assert.equal(missing.calls(), 1);
  });
});
