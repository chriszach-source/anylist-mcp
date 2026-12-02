// Limits how often the server downloads the whole AnyList account.
//
// The anylist library has one read call, data/user-data/get, which returns every list, item,
// recipe, meal plan, and collection in the account. Its methods re-download it on almost every
// call. AnyList freezes syncing for an hour when an account downloads "an unusually large amount
// of data" (emails of 2026-11-28 and 2026-12-01), so this guard:
//   - reuses the last download while it is younger than the caller's max age,
//   - shares one download between calls that arrive at the same time,
//   - caps downloads per hour, serving the cached copy past the cap,
//   - stops every AnyList call for an hour after a 429, so retries can't extend a freeze,
//   - logs each download with its size and reason.

const MINUTE = 60 * 1000;
const envMinutes = (name, fallback) => (Number(process.env[name]) || fallback) * MINUTE;

export const DEFAULTS = {
  // Max age for the library's own internal refreshes, and for writes that merge with stored data.
  defaultMaxAgeMs: envMinutes('ANYLIST_CACHE_WRITE_MINUTES', 3),
  hourlyCap: Number(process.env.ANYLIST_DOWNLOADS_PER_HOUR) || 20,
  blockMs: envMinutes('ANYLIST_429_PAUSE_MINUTES', 61),
};
export const READ_MAX_AGE_MS = envMinutes('ANYLIST_CACHE_READ_MINUTES', 5);
export const WRITE_MAX_AGE_MS = DEFAULTS.defaultMaxAgeMs;
export const LIST_READ_MAX_AGE_MS = envMinutes('ANYLIST_CACHE_LIST_MINUTES', 1);

export class AnyListPausedError extends Error {}

// Per-account download history and pause, kept outside any one client so they survive a client
// being rebuilt (after a failed connect, or when an idle session is closed and reopened).
const accounts = new Map();
export function accountState(account) {
  if (!accounts.has(account)) accounts.set(account, { downloads: [], blockedUntil: 0 });
  return accounts.get(account);
}

const is429 = (error) => error?.response?.statusCode === 429 || /\b429\b/.test(error?.message || '');

/**
 * Install the guard on a logged-in-or-not anylist library instance. Replaces its _getUserData
 * and wraps its HTTP client's post, so the library's own methods go through the guard too.
 *
 * @param {object} anylist  instance of the anylist library
 * @param {object} [options]
 * @param {string} [options.account]  account key for the shared download history and pause
 * @param {() => number} [options.now]
 * @param {(msg: string) => void} [options.log]
 * @returns {object} guard state: { version, account: { downloads, blockedUntil }, invalidate() }
 */
export function installDownloadGuard(anylist, { account = 'default', now = Date.now, log = (m) => console.error(m), ...overrides } = {}) {
  const opts = { ...DEFAULTS, ...overrides };
  const state = {
    fetchedAt: 0,
    inFlight: null,
    version: 0, // goes up with every download, so callers can tell fresh data from cached
    account: accountState(account), // { downloads: timestamps in the last hour, blockedUntil }
    invalidate() { this.fetchedAt = 0; },
  };

  const checkPaused = () => {
    if (now() < state.account.blockedUntil) {
      const until = new Date(state.account.blockedUntil).toLocaleTimeString('en-US', { timeZone: process.env.TZ || 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' });
      throw new AnyListPausedError(`AnyList rate-limited this account (HTTP 429), so the connector has paused all AnyList calls until about ${until}. Stop making AnyList calls until then; retrying sooner can extend AnyList's freeze.`);
    }
  };

  const http = anylist.client;
  const post = http.post.bind(http);
  http.post = async (...args) => {
    checkPaused();
    try {
      return await post(...args);
    } catch (error) {
      if (is429(error)) {
        state.account.blockedUntil = now() + opts.blockMs;
        log(`AnyList returned 429 on ${args[0]}; pausing all AnyList calls for ${Math.round(opts.blockMs / MINUTE)} minutes.`);
      }
      throw error;
    }
  };

  const download = async (reason) => {
    const result = await http.post('data/user-data/get');
    anylist._userData = anylist.protobuf.PBUserDataResponse.decode(result.body);
    anylist.calendarId = anylist._userData.mealPlanningCalendarResponse?.calendarId;
    // The library sets this only in getRecipes()/getRecipeCollections(), which now return a cached
    // array without re-reading; a recipe saved without it is lost.
    anylist.recipeDataId = anylist._userData.recipeDataResponse?.recipeDataId || anylist.recipeDataId;
    state.fetchedAt = now();
    state.version += 1;
    state.account.downloads.push(state.fetchedAt);
    const mb = (result.body?.length || 0) / 1e6;
    log(`AnyList account download: ${mb.toFixed(2)} MB (${reason}); ${state.account.downloads.length} in the last hour.`);
    return anylist._userData;
  };

  /**
   * @param {boolean} [refresh=true] false: any cached copy will do
   * @param {number} [maxAgeMs] how old a cached copy may be when refresh is true
   * @param {string} [reason] for the log
   */
  anylist._getUserData = async (refresh = true, maxAgeMs = opts.defaultMaxAgeMs, reason = 'library') => {
    checkPaused();
    const cached = anylist._userData;
    if (cached && (!refresh || now() - state.fetchedAt < maxAgeMs)) return cached;
    if (state.inFlight) return state.inFlight;

    const hourAgo = now() - 60 * MINUTE;
    state.account.downloads = state.account.downloads.filter(t => t > hourAgo);
    if (state.account.downloads.length >= opts.hourlyCap) {
      if (cached) {
        log(`AnyList download skipped (${reason}): ${opts.hourlyCap} downloads in the last hour; using data from ${Math.round((now() - state.fetchedAt) / 1000)}s ago.`);
        return cached;
      }
      const waitMin = Math.ceil((state.account.downloads[0] + 60 * MINUTE - now()) / MINUTE);
      throw new AnyListPausedError(`The connector has downloaded the AnyList account ${opts.hourlyCap} times in the last hour, its safety limit. Try again in about ${waitMin} minutes.`);
    }

    state.inFlight = download(reason).finally(() => { state.inFlight = null; });
    return state.inFlight;
  };

  return state;
}
