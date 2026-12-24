import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fetchGitHubWithRetry } from '../src/github-fetch.js';

const reply = (status, headers = {}) => new Response(status === 200 ? 'ok' : '', { status, headers });

async function run(steps) {
  const waits = [];
  let calls = 0;
  const res = await fetchGitHubWithRetry('https://api.github.com/x', {
    fetchImpl: async () => {
      const step = steps[Math.min(calls, steps.length - 1)];
      calls += 1;
      if (step instanceof Error) throw step;
      return step;
    },
    sleep: async (ms) => waits.push(ms),
    now: () => 1_000_000,
  });
  return { status: res.status, calls, waits };
}

describe('fetchGitHubWithRetry', () => {
  it('waits and recovers from 429, 5xx, and dropped connections', async () => {
    const out = await run([reply(429), reply(503), new TypeError('fetch failed'), reply(200)]);
    assert.equal(out.status, 200);
    assert.equal(out.calls, 4);
    assert.ok(out.waits[0] >= 2_000 && out.waits[1] >= 8_000 && out.waits[2] >= 20_000);
  });

  it('honors Retry-After and the rate-limit reset time', async () => {
    assert.deepEqual((await run([reply(429, { 'retry-after': '30' }), reply(200)])).waits, [30_000]);
    const limited = reply(403, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1060' });
    assert.deepEqual((await run([limited, reply(200)])).waits, [60_000]);
  });

  it('does not retry real errors or waits that are too long', async () => {
    assert.equal((await run([reply(404)])).calls, 1);
    assert.equal((await run([reply(403)])).calls, 1);
    const out = await run([reply(429, { 'retry-after': '3000' })]);
    assert.deepEqual([out.status, out.calls], [429, 1]);
  });

  it('gives up after five attempts with the real failure', async () => {
    const out = await run([reply(429)]);
    assert.deepEqual([out.status, out.calls], [429, 5]);
    await assert.rejects(run([new TypeError('fetch failed')]), /fetch failed/);
  });
});
