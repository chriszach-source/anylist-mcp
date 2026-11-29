// One sync pass from the NYT Cooking Recipe Box into AnyList. Add-only: never
// deletes or overwrites an AnyList recipe, and ignores recipes unsaved in NYT.

import { mapNytRecipe, nytIdFromUrl, plainText } from "./mapper.js";
import { NytAuthError, NytRateLimitError, notesFromPage } from "./client.js";
import { toIngredient, resolvePhoto } from "../tools/recipes.js";

export const COLLECTION_NAME = "NYT Cooking";
// NYT tags that file into a differently named collection (lowercase): tag → collection.
const TAG_ALIASES = { stew: "soup" };
const PAGE_SIZE = 48;
const defaultSleep = (ms) => new Promise(r => setTimeout(r, ms));

// One sync at a time per user, so a manual run and the daily run can't add the same recipe twice.
const running = new Set();
export async function runExclusive(key, fn) {
  if (running.has(key)) throw new Error("A sync is already running for this account; try again in a few minutes.");
  running.add(key);
  try { return await fn(); } finally { running.delete(key); }
}

/** Every saved recipe in the Recipe Box: [{ id, name, url }]. */
export async function listRecipeBox(nyt, { sleep = defaultSleep, delayMs = 2000 } = {}) {
  const all = [];
  for (let page = 1; ; page++) {
    const res = await nyt.recipeBox(page, PAGE_SIZE);
    const items = res?.collectables || [];
    for (const i of items) if (i?.id) all.push({ id: String(i.id), name: i.name || "", url: i.url || "" });
    const total = Number(res?.collectables_count) || 0;
    if (items.length === 0 || all.length >= total || items.length < PAGE_SIZE) return all;
    await sleep(delayMs);
  }
}

/**
 * File synced recipes into collections: every one into NYT Cooking, and each into any existing
 * collection whose name matches one of its NYT tags (for example "Dessert" or "Soup"). One account
 * download to read the collections and one request to add, since each collection call downloads
 * the whole AnyList account and bursts of those get rate-limited. Runs on every save, so recipes a
 * 429 left out are filed next run.
 * @returns {Promise<string>} a one-line report
 */
export async function fileIntoCollections({ anylist, store }) {
  try {
    const plan = await planCollections({ anylist, store });
    if (!Object.keys(plan).length) return "up to date";
    await anylist.addRecipesToCollections(plan);
    // Report what AnyList actually saved, not what was sent.
    const still = await planCollections({ anylist, store });
    const parts = Object.entries(plan).map(([name, list]) => `${name} +${list.length - (still[name]?.length || 0)}`);
    const left = Object.values(still).reduce((n, l) => n + l.length, 0);
    return parts.join(", ") + (left ? `; ${left} not saved yet, retried next run` : "");
  } catch (err) {
    if (isRateLimit(err)) return "not updated (AnyList rate limit); the next run will file these";
    return `not updated: ${err.message}`;
  }
}

/** Which synced recipes each collection is still missing: { collectionName: [recipe names] }. */
async function planCollections({ anylist, store }) {
  const collections = await anylist.getRecipeCollections();
  if (!collections.some(c => c.name.toLowerCase() === COLLECTION_NAME.toLowerCase())) {
    collections.push({ ...(await anylist.createRecipeCollection(COLLECTION_NAME, [])), recipeNames: [] });
  }
  const synced = [...store.getItems().values()].filter(i => i.status === "synced" && i.anylistName);
  const plan = {};
  for (const col of collections) {
    const key = col.name.toLowerCase();
    const have = new Set((col.recipeNames || []).map(n => n.toLowerCase()));
    const want = synced.filter(i => !have.has(i.anylistName.toLowerCase()) && (
      key === COLLECTION_NAME.toLowerCase() ||
      Object.values(i.tags || {}).flat().some(t => (TAG_ALIASES[t.toLowerCase()] || t.toLowerCase()) === key || t.toLowerCase() === key)
    )).map(i => i.anylistName);
    if (want.length) plan[col.name] = want;
  }
  return plan;
}

/**
 * Overwrite an AnyList recipe that already came from NYT with a fresh build from NYT: ingredients,
 * steps, note, nutrition, times, servings, photo, and source. Keeps the AnyList name, and keeps the
 * old note at the end of the new one so nothing written there is lost. Only call with approval.
 */
export async function rebuildRecipe({ anylist, nyt, store, nytId, summarize = null, sleep = defaultSleep, delayMs = 2000 }) {
  const name = await findSyncedRecipe(anylist, store, nytId);
  if (!name) throw new Error(`No AnyList recipe found for NYT recipe ${nytId}.`);
  const payload = await nyt.recipe(nytId);
  const mapped = mapNytRecipe(payload);
  await sleep(delayMs);
  let tipsWarning = "";
  try {
    const { helpful } = notesFromPage(await nyt.recipePage(payload.url || nytId));
    const tips = summarize && helpful.length ? await summarize(mapped.name, helpful) : null;
    if (tips) mapped.note = upsertReaderTips(mapped.note, tips);
  } catch (err) {
    if (err instanceof NytAuthError || isRateLimit(err)) throw err;
    tipsWarning = ` (reader tips skipped: ${err.message})`;
  }
  let old = (await anylist.getRecipeDetails(name)).note?.trim() || "";
  // A note this tool wrote (it has the "NYT tags:" line) is replaced whole; only the user's own
  // note it kept from an earlier rebuild carries over.
  const kept = old.match(/\n*Previous note \(kept when rebuilt from NYT[^\n]*\n([\s\S]*)$/);
  if (/^NYT tags: /m.test(old)) old = kept ? kept[1].trim() : "";
  const words = (t) => plainText(t).toLowerCase().replace(/[^a-z0-9/ ]+/g, " ").replace(/\s+/g, " ").trim();
  // Keep the old note only if it says something the new one doesn't (importers copy NYT's intro).
  const keepOld = old && !words(mapped.note).includes(words(old));
  const date = new Date().toISOString().slice(0, 10);
  const note = keepOld ? `${mapped.note}\n\nPrevious note (kept when rebuilt from NYT, ${date}):\n${old}` : mapped.note;
  const photo = mapped.photoUrl ? await resolvePhoto(anylist, mapped.photoUrl) : { photoIds: [], photoUrls: [], warning: "" };
  await anylist.updateRecipe(name, {
    ingredients: mapped.ingredients.map(toIngredient),
    preparationSteps: mapped.steps,
    note,
    sourceName: mapped.sourceName,
    sourceUrl: mapped.sourceUrl,
    prepTime: mapped.prepMinutes ? mapped.prepMinutes * 60 : null,
    cookTime: mapped.cookMinutes ? mapped.cookMinutes * 60 : null,
    servings: mapped.servings,
    photoIds: photo.photoIds,
    photoUrls: photo.photoUrls,
    nutritionalInfo: mapped.nutrition,
  });
  store.recordItem({ nytId: String(nytId), name: mapped.name, status: "synced", anylistName: name, error: null, tags: mapped.tags });
  return { name, nytName: mapped.name, warning: photo.warning + tipsWarning };
}

/** Fill in NYT tags for recorded recipes that lack them (synced before tags were saved). */
export async function backfillTags({ nyt, store, max = 60, sleep = defaultSleep, delayMs = 2000 }) {
  const lacking = [...store.getItems().values()].filter(i => !i.tags).slice(0, max);
  for (const [i, item] of lacking.entries()) {
    if (i > 0) await sleep(delayMs);
    const tags = mapNytRecipe(await nyt.recipe(item.nytId)).tags;
    store.recordItem({ ...item, tags });
  }
  return { filled: lacking.length, remaining: [...store.getItems().values()].filter(i => !i.tags).length };
}

const isRateLimit = (err) => err instanceof NytRateLimitError || /\b429\b/.test(err?.message || "");

/**
 * @param {object} opts
 * @param {object} opts.anylist  AnyListClient (connected)
 * @param {object} opts.nyt      NytCookingClient
 * @param {object} opts.store    { getItems(): Map<nytId,row>, recordItem(row) }
 * @param {boolean} opts.save    false = dry run: map and report, write nothing anywhere
 * @param {number} [opts.limit]  most new recipes to process; ignored when all is true
 * @param {boolean} [opts.all]   process every new recipe
 * @param {string[]} [opts.ids]  only these NYT recipe ids (must be saved, or not: no box check)
 * @param {Function} [opts.summarize]  from makeSummarizer(); when set, reader tips go into each note
 */
export async function syncRecipeBox({ anylist, nyt, store, save, limit = 3, all = false, ids = null, summarize = null, sleep = defaultSleep, delayMs = 2000 }) {
  const result = { boxTotal: null, newCount: 0, previews: [], added: [], skipped: [], failed: [], stoppedReason: null, collection: null };

  const known = store.getItems();
  let candidates;
  if (ids?.length) {
    candidates = ids.map(id => ({ id: String(id), name: "", url: "" }));
  } else {
    const box = await listRecipeBox(nyt, { sleep, delayMs });
    result.boxTotal = box.length;
    candidates = box.filter(b => !known.has(b.id) || known.get(b.id).status === "failed");
    result.newCount = candidates.length;
  }
  if (!all) candidates = candidates.slice(0, limit);

  // What AnyList already has: by NYT id (from source URL) and by name.
  const existing = await anylist.getRecipes();
  const byNytId = new Map();
  const names = new Set();
  for (const r of existing) {
    const id = nytIdFromUrl(r.sourceUrl);
    if (id) byNytId.set(id, r.name);
    if (r.name) names.add(r.name.toLowerCase());
  }

  for (const [index, c] of candidates.entries()) {
    if (byNytId.has(c.id)) {
      const row = { nytId: c.id, name: c.name || byNytId.get(c.id), status: "skipped_existing", anylistName: byNytId.get(c.id), error: null };
      result.skipped.push({ ...row, reason: `already in AnyList as "${byNytId.get(c.id)}" (same NYT recipe)` });
      if (save) store.recordItem(row);
      continue;
    }
    try {
      if (index > 0) await sleep(delayMs);
      const payload = await nyt.recipe(c.id);
      // The recipe page carries the reader notes; missing them shouldn't block the recipe.
      let pageNotes = { helpful: [] };
      try {
        await sleep(delayMs);
        pageNotes = notesFromPage(await nyt.recipePage(payload.url || c.id));
      } catch (err) {
        if (err instanceof NytAuthError || isRateLimit(err)) throw err;
      }
      const mapped = mapNytRecipe(payload);
      let tipsWarning = "";
      if (summarize && pageNotes.helpful.length) {
        try {
          const tips = await summarize(mapped.name, pageNotes.helpful);
          if (tips) { mapped.note = upsertReaderTips(mapped.note, tips); mapped.readerTips = true; }
        } catch (err) {
          tipsWarning = ` (reader tips skipped: ${err.message})`;
        }
      }
      if (names.has(mapped.name.toLowerCase())) {
        const row = { nytId: c.id, name: mapped.name, status: "skipped_name_conflict", anylistName: mapped.name, error: null, tags: mapped.tags };
        result.skipped.push({ ...row, reason: "an AnyList recipe already has this name; left it alone" });
        if (save) store.recordItem(row);
        continue;
      }
      if (!save) { result.previews.push({ ...mapped, tipsWarning }); continue; }

      const photo = mapped.photoUrl ? await resolvePhoto(anylist, mapped.photoUrl) : { photoIds: [], photoUrls: [], warning: "" };
      const created = await anylist.createRecipe({
        name: mapped.name,
        ingredients: mapped.ingredients.map(toIngredient),
        preparationSteps: mapped.steps,
        note: mapped.note || null,
        sourceName: mapped.sourceName,
        sourceUrl: mapped.sourceUrl,
        prepTime: mapped.prepMinutes ? mapped.prepMinutes * 60 : null,
        cookTime: mapped.cookMinutes ? mapped.cookMinutes * 60 : null,
        servings: mapped.servings,
        photoIds: photo.photoIds,
        photoUrls: photo.photoUrls,
        nutritionalInfo: mapped.nutrition,
      });
      names.add(created.name.toLowerCase());
      store.recordItem({ nytId: c.id, name: mapped.name, status: "synced", anylistName: created.name, error: null, tags: mapped.tags });
      const tipLines = mapped.readerTips ? (mapped.note.split("Reader tips (")[1] || "").split("\n").slice(1).filter(l => l.startsWith("- ")) : [];
      result.added.push({ name: created.name, nytId: c.id, warning: photo.warning + tipsWarning, readerTips: Boolean(mapped.readerTips), tipLines });
    } catch (err) {
      if (err instanceof NytAuthError) { result.stoppedReason = err.message; break; }
      if (isRateLimit(err)) { result.stoppedReason = `Stopped on a rate limit: ${err.message} Try again later.`; break; }
      if (save) store.recordItem({ nytId: c.id, name: c.name, status: "failed", anylistName: null, error: err.message });
      result.failed.push({ nytId: c.id, name: c.name, error: err.message });
    }
  }

  if (save) result.collection = await fileIntoCollections({ anylist, store });
  return result;
}

const TIPS_HEADER = "Reader tips (summarized from NYT Cooking's most helpful notes";
const TIPS_SECTION = /Reader tips \(summarized from NYT Cooking's most helpful notes[^\n]*\n(?:- [^\n]*(?:\n|$))*/;

/** Put a Reader tips section at the end of a note, replacing an earlier one; the rest is kept. */
export function upsertReaderTips(note, tips, date = new Date().toISOString().slice(0, 10)) {
  const bullets = String(tips).split("\n").map(l => l.trim().replace(/^[-*•]\s*/, "")).filter(Boolean).map(l => `- ${l}`);
  if (bullets.length === 0) throw new Error("tips is empty.");
  const section = `${TIPS_HEADER}, ${date}):\n${bullets.join("\n")}`;
  const rest = (note || "").replace(TIPS_SECTION, "").trimEnd();
  return rest ? `${rest}\n\n${section}` : section;
}

/** The AnyList recipe synced from an NYT id: from sync state, else by source URL. */
export async function findSyncedRecipe(anylist, store, nytId) {
  const row = store.getItems().get(String(nytId));
  const recipes = await anylist.getRecipes();
  if (row?.anylistName && recipes.some(r => r.name === row.anylistName)) return row.anylistName;
  return recipes.find(r => nytIdFromUrl(r.sourceUrl) === String(nytId))?.name || null;
}
