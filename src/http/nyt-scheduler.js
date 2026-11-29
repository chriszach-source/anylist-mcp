// Daily NYT Cooking sync: once a day after NYT_SYNC_DAILY_AT (local time in NYT_SYNC_TZ), run
// nyt_sync for every user who connected NYT Cooking. Off unless NYT_SYNC_DAILY_AT is set.

import NytCookingClient from "../nyt/client.js";
import { syncRecipeBox, runExclusive } from "../nyt/sync.js";
import { makeSummarizer } from "../nyt/summarize.js";

const CHECK_EVERY_MS = 10 * 60 * 1000;

/** Local date ("2026-11-29") and minutes since midnight for `now` in time zone `tz`. */
export function localClock(now, tz) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(now).map(p => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

/** True when today's run is due: past the daily time and not yet run today. */
export function isDue({ now, at, tz, lastDate }) {
  const [h, m] = at.split(":").map(Number);
  const { date, minutes } = localClock(now, tz);
  return date !== lastDate && minutes >= h * 60 + m;
}

/** One line for status: what the last automatic run did. */
export function summarize(result) {
  if (result.stoppedReason && !result.added.length) return `stopped: ${result.stoppedReason}`;
  const parts = [`${result.added.length} added`];
  if (result.skipped.length) parts.push(`${result.skipped.length} skipped`);
  if (result.failed.length) parts.push(`${result.failed.length} failed`);
  if (result.newCount > result.added.length + result.skipped.length + result.failed.length) parts.push(`${result.newCount - result.added.length - result.skipped.length - result.failed.length} left for the next run`);
  if (result.stoppedReason) parts.push(`stopped early: ${result.stoppedReason}`);
  return parts.join(", ");
}

/**
 * @param {object} deps
 * @param {() => {userId: string}[]} deps.listUsers         users with NYT credentials
 * @param {(userId: string) => object} deps.storeFor         nytStoreFor
 * @param {(userId: string) => Promise<object>} deps.getAnyList  connected AnyList client
 * @param {(userId: string, row: object) => void} deps.recordRun
 */
export async function runDueSyncs({ now = new Date(), at, tz, limit, listUsers, storeFor, getAnyList, recordRun,
  createNytClient = (c) => new NytCookingClient(c), summarizeTips = makeSummarizer(), sleep }) {
  for (const { userId, lastAutoDate } of listUsers()) {
    if (!isDue({ now, at, tz, lastDate: lastAutoDate })) continue;
    const { date } = localClock(now, tz);
    const store = storeFor(userId);
    let row;
    try {
      const creds = store.getCredentials();
      const nyt = createNytClient({ cookie: creds.cookie, userId: creds.userId });
      const anylist = await getAnyList(userId);
      await anylist.connect(null);
      const result = await runExclusive(userId, () =>
        syncRecipeBox({ anylist, nyt, store, save: true, limit, summarize: summarizeTips, ...(sleep ? { sleep } : {}) }));
      const ok = !result.stoppedReason;
      row = { date, ok, result: `${summarize(result)}${result.collection ? `; collections: ${result.collection}` : ""}` };
    } catch (err) {
      row = { date, ok: false, result: `failed: ${err.message}` };
    }
    // Recorded even on failure: one attempt a day, so a rate limit isn't hammered every 10 minutes.
    // Anything missed is picked up by the next day's run.
    recordRun(userId, row);
    console.error(`NYT daily sync for ${userId}: ${row.result}`);
  }
}

export function startNytScheduler(deps) {
  const at = process.env.NYT_SYNC_DAILY_AT;
  if (!at) return null;
  if (!/^\d{1,2}:\d{2}$/.test(at)) {
    console.error(`NYT_SYNC_DAILY_AT must look like 06:30; got "${at}". Daily NYT sync is off.`);
    return null;
  }
  const tz = process.env.NYT_SYNC_TZ || "America/Los_Angeles";
  const limit = Number(process.env.NYT_SYNC_DAILY_LIMIT) || 15;
  console.error(`Daily NYT sync on: after ${at} ${tz}, up to ${limit} recipes per run.`);
  const tick = () => runDueSyncs({ at, tz, limit, ...deps }).catch(err => console.error(`NYT daily sync: ${err.message}`));
  return setInterval(tick, CHECK_EVERY_MS);
}
