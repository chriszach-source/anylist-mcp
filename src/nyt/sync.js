// One sync pass from the NYT Cooking Recipe Box into AnyList. Add-only: never
// deletes or overwrites an AnyList recipe, and ignores recipes unsaved in NYT.

import { mapNytRecipe, nytIdFromUrl } from "./mapper.js";
import { NytAuthError, NytRateLimitError } from "./client.js";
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
 */
export async function syncRecipeBox({ anylist, nyt, store, save, limit = 3, all = false, ids = null, sleep = defaultSleep, delayMs = 2000 }) {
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
      const mapped = mapNytRecipe(await nyt.recipe(c.id));
      if (names.has(mapped.name.toLowerCase())) {
        const row = { nytId: c.id, name: mapped.name, status: "skipped_name_conflict", anylistName: mapped.name, error: null };
        result.skipped.push({ ...row, reason: "an AnyList recipe already has this name; left it alone" });
        if (save) store.recordItem(row);
        continue;
      }
      if (!save) { result.previews.push(mapped); continue; }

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
      store.recordItem({ nytId: c.id, name: mapped.name, status: "synced", anylistName: created.name, error: null });
      result.added.push({ name: created.name, warning: photo.warning, nytNoteCount: mapped.nytNoteCount });
    } catch (err) {
      if (err instanceof NytAuthError) { result.stoppedReason = err.message; break; }
      if (isRateLimit(err)) { result.stoppedReason = `Stopped on a rate limit: ${err.message} Try again later.`; break; }
      if (save) store.recordItem({ nytId: c.id, name: c.name, status: "failed", anylistName: null, error: err.message });
      result.failed.push({ nytId: c.id, name: c.name, error: err.message });
    }
  }

  if (save && result.added.length > 0) {
    const addedNames = result.added.map(a => a.name);
    try {
      const collections = await anylist.getRecipeCollections();
      let match = collections.find(col => col.name.toLowerCase() === COLLECTION_NAME.toLowerCase());
      if (!match) match = await anylist.createRecipeCollection(COLLECTION_NAME, []);
      const change = await anylist.addRecipesToCollection(match.name, addedNames);
      result.collection = change.notFound?.length
        ? `${match.name} (could not find to add: ${change.notFound.join(", ")})`
        : match.name;
    } catch (err) {
      result.collection = `not updated: ${err.message}`;
    }
  }
  return result;
}
