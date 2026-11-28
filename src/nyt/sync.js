// One sync pass from the NYT Cooking Recipe Box into AnyList. Add-only: never
// deletes or overwrites an AnyList recipe, and ignores recipes unsaved in NYT.

import { mapNytRecipe, nytIdFromUrl } from "./mapper.js";
import { NytAuthError, NytRateLimitError, notesFromPage } from "./client.js";
import { toIngredient, resolvePhoto } from "../tools/recipes.js";

export const COLLECTION_NAME = "NYT Cooking";
const PAGE_SIZE = 48;
const defaultSleep = (ms) => new Promise(r => setTimeout(r, ms));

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
 * Put every synced recipe that isn't in the NYT Cooking collection yet into it, one recipe per
 * request with a pause between, since a burst of collection writes gets a 429 from AnyList. Runs on
 * every save, so recipes a rate limit left out are filed on the next run.
 * @returns {Promise<string>} a one-line report
 */
export async function fileIntoCollection({ anylist, store, sleep = defaultSleep, delayMs = 1000 }) {
  try {
    const collections = await anylist.getRecipeCollections();
    let match = collections.find(col => col.name.toLowerCase() === COLLECTION_NAME.toLowerCase());
    if (!match) match = { ...(await anylist.createRecipeCollection(COLLECTION_NAME, [])), recipeNames: [] };
    const inCollection = new Set((match.recipeNames || []).map(n => n.toLowerCase()));
    const missing = [...store.getItems().values()]
      .filter(i => i.status === "synced" && i.anylistName && !inCollection.has(i.anylistName.toLowerCase()))
      .map(i => i.anylistName);
    let filed = 0;
    for (const [i, name] of missing.entries()) {
      if (i > 0) await sleep(delayMs);
      try {
        await anylist.addRecipesToCollection(match.name, [name]);
        filed++;
      } catch (err) {
        if (isRateLimit(err)) return `${match.name}: filed ${filed}; ${missing.length - filed} left for the next run (AnyList rate limit)`;
        throw err;
      }
    }
    return missing.length ? `${match.name}: filed ${filed}` : `${match.name}: up to date`;
  } catch (err) {
    return `not updated: ${err.message}`;
  }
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
export async function syncRecipeBox({ anylist, nyt, store, save, limit = 3, all = false, ids = null, summarize = null, sleep = defaultSleep, delayMs = 2000, collectionDelayMs = 1000 }) {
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
        const row = { nytId: c.id, name: mapped.name, status: "skipped_name_conflict", anylistName: mapped.name, error: null };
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
      result.added.push({ name: created.name, nytId: c.id, warning: photo.warning + tipsWarning, readerTips: Boolean(mapped.readerTips) });
    } catch (err) {
      if (err instanceof NytAuthError) { result.stoppedReason = err.message; break; }
      if (isRateLimit(err)) { result.stoppedReason = `Stopped on a rate limit: ${err.message} Try again later.`; break; }
      if (save) store.recordItem({ nytId: c.id, name: c.name, status: "failed", anylistName: null, error: err.message });
      result.failed.push({ nytId: c.id, name: c.name, error: err.message });
    }
  }

  if (save) result.collection = await fileIntoCollection({ anylist, store, sleep, delayMs: collectionDelayMs });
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
