// Shared guild data cache — avoids redundant API fetches.
// Multiple startup jobs and periodic syncs need guild members/channels.
// Instead of each fetching independently, they share one cached fetch
// that's invalidated after a TTL.
const { safeFetch, safeFetchResult } = require('./utils');

const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes

let membersCache = { data: null, at: 0, guildId: null };
let channelsCache = { data: null, at: 0, guildId: null };
let membersFetch = null; // in-flight member fetch, shared by concurrent callers
let lastMembersFetchError = null; // message of the most recent failed fetch

// ---- The rate-limit retry (Dec 30, 2026, the owner's "fix
// everything" order) --------------------------------------------------
// The full member list fetch is a gateway request, and Discord
// rate-limits it hard in the minutes after a container restart
// (the journal shows retry-after windows of roughly 3-26 seconds
// at boot). Every caller of this door - the reminder sweep, the
// Staff Hub's all-cards Refresh chain, the boot pass, the WOM
// Sync panel - failed the same way in that window, and the hub
// chain posted a Bot-Health failure note for cards that were not
// broken. The retry sits HERE, at the one shared fetch, so every
// caller gets it: a rate-limit-shaped failure waits out the
// window the error carries (plus a small buffer, the whole wait
// capped) and the fetch runs ONCE more. A second failure is a
// failure, reported as before; there is no third try, and an
// error that is not rate-limit-shaped is never retried.
//
// The second shape (Dec 30, 2026, the reconcile pass the owner's
// hard-way proof ordered): the same boot-window limit also
// answers with silence - the gateway sends no member chunks at
// all and discord.js gives up on the wait with "Members didn't
// arrive in time." That error carries no retry-after (the chunk
// wait itself was the window), and the first in-window proof run
// on the rate-limit retry alone hit exactly it and posted the
// note again. It is the same transient class at the same door:
// retryWaitMs below gives it the default wait and the same one
// retry.
const MAX_RATE_LIMIT_WAIT_MS = 60 * 1000; // the cap on the whole wait
const RATE_LIMIT_BUFFER_MS = 500; // added past the stated window
const DEFAULT_RATE_LIMIT_WAIT_MS = 5 * 1000; // a 429 carrying no window

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// How long to wait before the one retry, or null when the error
// is not rate-limit-shaped. Rate-limit-shaped means: an HTTP 429
// (status or code), the gateway's own rate-limit error name (the
// opcode 8 failure is a GatewayRateLimitError whose message
// states the seconds: "Request with opcode 8 was rate limited.
// Retry after 22 seconds."), a carried retry-after (retry_after
// in seconds, the gateway's field; retryAfter read as seconds
// under 1000 and as milliseconds at or above it), or a message
// that names a rate limit or a retry-after (with the seconds
// read out of the message when it states them). Pure: the tests
// drive this directly.
function rateLimitWaitMs(err) {
  if (!err) return null;
  let shaped = false;
  let waitMs = null;
  const status = Number.isFinite(err.status) ? err.status : err.code;
  if (status === 429) shaped = true;
  if (err.name === 'GatewayRateLimitError') shaped = true;
  if (Number.isFinite(err.retry_after) && err.retry_after >= 0) {
    shaped = true;
    waitMs = err.retry_after * 1000; // the gateway's field is seconds
  } else if (Number.isFinite(err.retryAfter) && err.retryAfter >= 0) {
    shaped = true;
    waitMs = err.retryAfter >= 1000 ? err.retryAfter : err.retryAfter * 1000;
  }
  const message = typeof err.message === 'string' ? err.message : '';
  if (/rate.?limit|retry.?after|too many requests/i.test(message)) {
    shaped = true;
    if (waitMs === null) {
      const m = /retry[ _-]?after\D{0,12}(\d+(?:\.\d+)?)/i.exec(message);
      if (m) waitMs = Number(m[1]) * 1000;
    }
  }
  if (!shaped) return null;
  if (waitMs === null) waitMs = DEFAULT_RATE_LIMIT_WAIT_MS;
  return Math.min(Math.max(waitMs, 0) + RATE_LIMIT_BUFFER_MS, MAX_RATE_LIMIT_WAIT_MS);
}

// The chunk-timeout shape: discord.js's member fetch gave up
// waiting for the gateway's member chunks ("Members didn't
// arrive in time."). In the boot window this is the rate
// limit's silent form; outside it, a genuinely stalled gateway
// - either way a single retry after a short wait is the same
// medicine, and a second timeout reports failed as before.
function isMembersFetchTimeout(err) {
  return !!err && typeof err.message === 'string' && /didn'?t arrive in time/i.test(err.message);
}

// The one retry decision startMembersFetch makes: how long to
// wait before the one retry, or null for no retry. A
// rate-limit-shaped error waits out its own window
// (rateLimitWaitMs); the chunk timeout waits the default (its
// own long wait already ran); anything else is never retried.
// Pure: the tests drive this directly.
function retryWaitMs(err) {
  const waitMs = rateLimitWaitMs(err);
  if (waitMs !== null) return waitMs;
  if (isMembersFetchTimeout(err)) return DEFAULT_RATE_LIMIT_WAIT_MS + RATE_LIMIT_BUFFER_MS;
  return null;
}

// One live fetch, shared by concurrent callers. Resolves to the
// fresh member collection, or null when the fetch failed - the
// stale-cache decision belongs to the caller (see getMembers).
// The failure's message is kept (lastMembersFetchError) so a caller
// that must surface the failure - the leaver reconcile - can say
// WHY the list is missing instead of only that it is.
function startMembersFetch(guild) {
  if (!membersFetch) {
    membersFetch = (async () => {
      try {
        let { value: members, error } = await safeFetchResult(guild.members.fetch(), 'guild members fetch');
        if (!members && error) {
          const waitMs = retryWaitMs(error);
          if (waitMs !== null) {
            const shape = rateLimitWaitMs(error) !== null ? 'rate limited' : 'timed out waiting for member chunks';
            console.warn(`[guild-cache] member fetch ${shape}; waiting ${waitMs >= 1000 ? `${Math.round(waitMs / 1000)}s` : `${waitMs}ms`} and retrying once`);
            await sleep(waitMs);
            ({ value: members, error } = await safeFetchResult(guild.members.fetch(), 'guild members fetch (boot-window retry)'));
          }
        }
        if (members) {
          membersCache = { data: members, at: Date.now(), guildId: guild.id };
          lastMembersFetchError = null;
          return members;
        }
        lastMembersFetchError = error ? error.message : 'unknown error';
        return null;
      } finally {
        membersFetch = null;
      }
    })();
  }
  return membersFetch;
}

async function getMembers(guild, forceRefresh = false) {
  const now = Date.now();
  if (
    !forceRefresh &&
    membersCache.data &&
    membersCache.guildId === guild.id &&
    now - membersCache.at < CACHE_TTL_MS
  ) {
    return membersCache.data;
  }
  const fresh = await startMembersFetch(guild);
  if (fresh) return fresh;
  // Fetch failed: serve the stale copy only while it is within 2x TTL.
  // Beyond that, return null so callers skip instead of acting on
  // membership that may be badly out of date.
  if (
    membersCache.data &&
    membersCache.guildId === guild.id &&
    Date.now() - membersCache.at < CACHE_TTL_MS * 2
  ) {
    return membersCache.data;
  }
  return null;
}

// Strict variant (Dec 9, 2026 fix pass): a fresh fetch or null,
// NEVER the stale-cache fallback. Callers that take irreversible
// action on who is absent (the leaver reconcile) must not act on a
// list that may be minutes out of date.
async function getMembersStrict(guild) {
  return startMembersFetch(guild);
}

// The most recent member-fetch failure's message, or null when the
// last fetch succeeded (or none has run).
function getLastMembersFetchError() {
  return lastMembersFetchError;
}

async function getChannels(guild, forceRefresh = false) {
  const now = Date.now();
  if (
    !forceRefresh &&
    channelsCache.data &&
    channelsCache.guildId === guild.id &&
    now - channelsCache.at < CACHE_TTL_MS
  ) {
    return channelsCache.data;
  }
  // Channels are already in cache from gateway, no API call needed
  channelsCache = { data: guild.channels.cache, at: now, guildId: guild.id };
  return channelsCache.data;
}

function invalidateCache() {
  membersCache = { data: null, at: 0, guildId: null };
  channelsCache = { data: null, at: 0, guildId: null };
  membersFetch = null;
}

module.exports = { getMembers, getMembersStrict, getLastMembersFetchError, getChannels, invalidateCache, CACHE_TTL_MS, rateLimitWaitMs, retryWaitMs, isMembersFetchTimeout, MAX_RATE_LIMIT_WAIT_MS };
