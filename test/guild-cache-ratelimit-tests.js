// Tests for the guild member-list rate-limit retry
// (src/guild-cache.js, Dec 30, 2026): in the minutes after a
// container restart Discord rate-limits the gateway member-list
// fetch (retry-after windows of roughly 3-26 seconds seen), and
// every caller of the shared fetch - the reminder sweep, the
// Staff Hub's all-cards Refresh chain, the boot pass - failed
// the same way, posting Bot-Health failure notes for cards that
// were not broken. The shared fetch now waits out the window a
// rate-limit-shaped error carries and retries ONCE; a second
// failure reports failed as before, and a non-rate-limit error
// is never retried. Run with: node test/guild-cache-ratelimit-tests.js
const assert = require('node:assert');

// A fresh module per scenario: the cache and the in-flight
// fetch are module state, and each scenario starts clean.
function freshCache() {
  const p = require.resolve('../src/guild-cache');
  delete require.cache[p];
  return require('../src/guild-cache');
}

let passed = 0; let failed = 0; const queue = [];
const test = (n, f) => queue.push(async () => { try { await f(); passed++; console.log(`ok - ${n}`); } catch (e) { failed++; console.log(`FAIL - ${n}: ${e.message}`); } });

// ---- rateLimitWaitMs: the shape and the wait math -------------------------

test('rateLimitWaitMs reads the window the error carries', () => {
  const { rateLimitWaitMs } = freshCache();
  // The gateway's field: retry_after in seconds, plus the buffer.
  assert.strictEqual(rateLimitWaitMs({ retry_after: 22 }), 22500);
  assert.strictEqual(rateLimitWaitMs({ retry_after: 3 }), 3500);
  // A bare 429 status is shaped too; with no window carried, the
  // default wait stands.
  assert.strictEqual(rateLimitWaitMs({ status: 429 }), 5500);
  assert.strictEqual(rateLimitWaitMs({ code: 429 }), 5500);
  // retryAfter at or above 1000 reads as milliseconds.
  assert.strictEqual(rateLimitWaitMs({ retryAfter: 4000 }), 4500);
  // A message that names the limit and states the seconds.
  assert.strictEqual(rateLimitWaitMs(new Error('Request Guild Members rate limited, retry after 12 seconds')), 12500);
  assert.strictEqual(rateLimitWaitMs(new Error('Too Many Requests')), 5500);
  // The gateway's own shape, exactly as Discord sends it (the
  // Dec 15, 2026 journal): the error name plus the seconds in
  // the message.
  const gw = new Error('Request with opcode 8 was rate limited. Retry after 22 seconds.');
  gw.name = 'GatewayRateLimitError';
  assert.strictEqual(rateLimitWaitMs(gw), 22500);
});

test('rateLimitWaitMs caps the whole wait at 60 seconds', () => {
  const { rateLimitWaitMs, MAX_RATE_LIMIT_WAIT_MS } = freshCache();
  assert.strictEqual(MAX_RATE_LIMIT_WAIT_MS, 60000);
  assert.strictEqual(rateLimitWaitMs({ retry_after: 120 }), 60000);
  assert.strictEqual(rateLimitWaitMs({ retry_after: 3600 }), 60000);
});

test('rateLimitWaitMs refuses errors that are not rate-limit-shaped', () => {
  const { rateLimitWaitMs } = freshCache();
  assert.strictEqual(rateLimitWaitMs(null), null);
  assert.strictEqual(rateLimitWaitMs(new Error('boom')), null);
  assert.strictEqual(rateLimitWaitMs({ status: 500 }), null);
  assert.strictEqual(rateLimitWaitMs({ code: 10008 }), null); // Unknown Message: a gone, not a limit
});

// ---- The fetch itself: one retry, no more ---------------------------------

function guildWith(fetchFn) {
  return { id: 'g-ratelimit', members: { fetch: fetchFn } };
}

test('a 429 then success returns the list and records no failure', async () => {
  const gc = freshCache();
  const members = new Map([['u1', { id: 'u1' }]]);
  let calls = 0;
  const guild = guildWith(async () => {
    calls += 1;
    if (calls === 1) { const e = new Error('rate limited'); e.status = 429; e.retry_after = 0; throw e; }
    return members;
  });
  const got = await gc.getMembers(guild);
  assert.strictEqual(got, members, 'the retry lands the list');
  assert.strictEqual(calls, 2, 'exactly one retry');
  assert.strictEqual(gc.getLastMembersFetchError(), null, 'no failure recorded');
});

test('a persistent 429 still reports failed, after exactly one retry', async () => {
  const gc = freshCache();
  let calls = 0;
  const guild = guildWith(async () => {
    calls += 1;
    const e = new Error('rate limited, retry after 0'); e.status = 429; e.retry_after = 0; throw e;
  });
  const got = await gc.getMembers(guild);
  assert.strictEqual(got, null, 'no list, no stale cache to serve');
  assert.strictEqual(calls, 2, 'the first try and the one retry, never a third');
  assert.ok(/rate limited/.test(gc.getLastMembersFetchError() || ''), 'the failure is recorded as before');
});

test('a non-rate-limit failure is never retried', async () => {
  const gc = freshCache();
  let calls = 0;
  const guild = guildWith(async () => { calls += 1; throw new Error('boom'); });
  const got = await gc.getMembers(guild);
  assert.strictEqual(got, null);
  assert.strictEqual(calls, 1, 'one try only');
  assert.strictEqual(gc.getLastMembersFetchError(), 'boom');
});

test('retryWaitMs: the chunk timeout gets the default wait, plain errors get none', () => {
  const { retryWaitMs, isMembersFetchTimeout } = freshCache();
  // The shape the first in-window proof run actually hit
  // (Dec 30, 2026): the gateway sent no chunks and discord.js
  // gave up on the wait. No retry-after is carried - the long
  // chunk wait was the window - so the default wait stands.
  const timeout = new Error("Members didn't arrive in time.");
  assert.strictEqual(isMembersFetchTimeout(timeout), true);
  assert.strictEqual(retryWaitMs(timeout), 5500);
  assert.strictEqual(isMembersFetchTimeout(new Error('boom')), false);
  assert.strictEqual(retryWaitMs(new Error('boom')), null);
  // A rate-limit shape still waits out its own window.
  assert.strictEqual(retryWaitMs({ retry_after: 22 }), 22500);
});

test('a chunk timeout then success returns the list and records no failure', async () => {
  const gc = freshCache();
  const members = new Map([['u3', { id: 'u3' }]]);
  let calls = 0;
  const guild = guildWith(async () => {
    calls += 1;
    if (calls === 1) throw new Error("Members didn't arrive in time.");
    return members;
  });
  const got = await gc.getMembers(guild);
  assert.strictEqual(got, members, 'the retry lands the list');
  assert.strictEqual(calls, 2, 'exactly one retry');
  assert.strictEqual(gc.getLastMembersFetchError(), null, 'no failure recorded');
});

test('a persistent chunk timeout still reports failed, after exactly one retry', async () => {
  const gc = freshCache();
  let calls = 0;
  const guild = guildWith(async () => { calls += 1; throw new Error("Members didn't arrive in time."); });
  const got = await gc.getMembers(guild);
  assert.strictEqual(got, null);
  assert.strictEqual(calls, 2, 'the first try and the one retry, never a third');
  assert.ok(/arrive in time/.test(gc.getLastMembersFetchError() || ''), 'the failure is recorded as before');
});

test('the strict door shares the same retry', async () => {
  const gc = freshCache();
  const members = new Map([['u2', { id: 'u2' }]]);
  let calls = 0;
  const guild = guildWith(async () => {
    calls += 1;
    if (calls === 1) { const e = new Error('Too Many Requests'); e.code = 429; e.retry_after = 0; throw e; }
    return members;
  });
  const got = await gc.getMembersStrict(guild);
  assert.strictEqual(got, members);
  assert.strictEqual(calls, 2);
});

(async () => {
  for (const f of queue) await f();
  console.log(`${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
