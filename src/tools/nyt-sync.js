import { z } from "zod";
import { textResponse, errorResponse } from "./helpers.js";
import NytCookingClient, { notesFromPage } from "../nyt/client.js";
import { syncRecipeBox, COLLECTION_NAME, upsertReaderTips, findSyncedRecipe, rebuildRecipe, backfillTags, fileIntoCollections, runExclusive } from "../nyt/sync.js";
import { makeSummarizer } from "../nyt/summarize.js";
import { nytIdFromUrl } from "../nyt/mapper.js";

// Top-level fields of a recipe fetched without signing in (2026-11-28). Anything else that shows
// up when signed in is reported by inspect.
const ANONYMOUS_RECIPE_KEYS = new Set(["id", "byline", "name", "url", "uuid", "published_at", "type", "plan_id", "yield", "content_attribution", "cooking_time", "kicker", "user_relationship", "rank", "has_video", "image", "avg_rating", "num_ratings", "attribution", "updated_at", "topnote", "suggestions", "tag_categories", "video", "parts", "part_metrics", "directions", "direction_metrics", "related_articles", "notes", "nutritional_information", "scaled_yields", "scaled_parts", "scaled_part_metrics", "scaled_directions", "scaled_direction_metrics", "hands_free", "rating", "cook_time", "prep_time", "vertical_video", "collection_ids", "rights_category", "adapt_eligible", "user_relationship_ids"]);

const STATUS_LABELS = { synced: "added to AnyList", skipped_existing: "already in AnyList", skipped_name_conflict: "skipped (name taken in AnyList)", failed: "failed (retried next run)" };

function formatPreview(r) {
  const lines = [`### ${r.name}`];
  const facts = [r.servings && `Servings: ${r.servings}`, r.prepMinutes && `Prep: ${r.prepMinutes} min`, r.cookMinutes && `Cook: ${r.cookMinutes} min`,
    `Photo: ${r.photoUrl ? "yes" : "none"}`, `Nutrition: ${r.nutrition ? "yes" : "none"}`, `NYT tips: ${r.tipCount}`,
    `Reader tips: ${r.readerTips ? "yes" : "none"}${r.tipsWarning || ""}`].filter(Boolean);
  lines.push(facts.join(" | "));
  lines.push("Ingredients (quantity | item | note):");
  for (const i of r.ingredients) lines.push(i.heading ? `  [heading] ${i.name}` : `  - ${i.quantity || "—"} | ${i.name} | ${i.note || ""}`);
  lines.push(`Steps: ${r.steps.length}${r.steps.some(s => s.startsWith("# ")) ? " (with headings)" : ""}`);
  if (r.note) {
    // Show the whole Reader tips section; trim only the text before it.
    const at = r.note.indexOf("Reader tips (");
    const head = at === -1 ? r.note : r.note.slice(0, at).trimEnd();
    lines.push(`Note: ${head.length > 300 ? `${head.slice(0, 300)}…` : head}`);
    if (at !== -1) lines.push(r.note.slice(at));
  }
  return lines.join("\n");
}

function formatResult(result, save) {
  const out = [];
  if (result.boxTotal !== null) out.push(`Recipe Box: ${result.boxTotal} saved recipes, ${result.newCount} not yet synced.`);
  if (!save) {
    out.push(`Dry run: nothing was written.${result.previews.length ? "" : " No new recipes to preview."}`);
    for (const p of result.previews) out.push("", formatPreview(p));
  }
  if (result.added.length) {
    out.push("", `Added to AnyList (${result.added.length}):`);
    for (const a of result.added) out.push(`- ${a.name} (NYT ${a.nytId})${a.warning}`);
    out.push(`Collection: ${result.collection}`);
    const samples = result.added.filter(a => a.tipLines?.length).slice(0, 2);
    if (samples.length) {
      out.push("", "Sample reader tips:");
      for (const a of samples) out.push(`${a.name}:`, ...a.tipLines.slice(0, 3).map(l => `  ${l}`));
    }
    const withoutTips = result.added.filter(a => !a.readerTips);
    if (withoutTips.length) out.push(`No reader tips saved for ${withoutTips.length}. To add them by hand, call reader_notes with recipe_ids [${withoutTips.map(a => `"${a.nytId}"`).join(", ")}].`);
  }
  if (result.skipped.length) {
    out.push("", `Skipped (${result.skipped.length}):`);
    for (const s of result.skipped) out.push(`- ${s.name || s.nytId}: ${s.reason}`);
  }
  if (result.failed.length) {
    out.push("", `Failed (${result.failed.length}):`);
    for (const f of result.failed) out.push(`- ${f.name || f.nytId}: ${f.error}`);
  }
  if (result.stoppedReason) out.push("", `Stopped early. ${result.stoppedReason}`);
  return out.join("\n");
}

/**
 * HTTP mode only: needs per-user NYT credentials and sync state.
 * @param {object} store  from db.nytStoreFor(userId)
 */
export function register(server, getClient, store, { createNytClient = (creds) => new NytCookingClient(creds), sleep, summarize = makeSummarizer() } = {}) {
  const wait = sleep || ((ms) => new Promise(r => setTimeout(r, ms)));
  server.registerTool("nyt_sync", {
    title: "NYT Cooking Sync",
    description: `Copy recipes saved in the user's NYT Cooking Recipe Box into AnyList. Add-only: never deletes or overwrites AnyList recipes. New recipes also go into the "${COLLECTION_NAME}" collection. Actions:
- status: Whether NYT Cooking is connected, and counts of synced, skipped, and failed recipes
- inspect: Check the NYT connection and report what the Recipe Box and a signed-in recipe return (writes nothing)
- dry_run: Show how new Recipe Box recipes would look in AnyList, without saving
- run: Add new Recipe Box recipes to AnyList
- reader_notes: Fetch the most helpful public reader notes for up to 5 recipes ('recipe_ids'), most recommended first, for you to summarize
- existing: List AnyList recipes that came from NYT before the sync (skipped by it), with the AnyList name next to NYT's, so renamed ones can be reviewed before a rebuild. No AnyList calls
- rebuild: Overwrite those AnyList recipes ('recipe_ids', up to 10, only with the user's approval for each) with a fresh build from NYT; keeps the AnyList name and the old note at the end
- tags: Count NYT tags across all recorded recipes (filling in missing tags from NYT first), to plan collections. No AnyList calls
Recipes also go into any existing collection whose name matches one of their NYT tags, such as "Dessert" or "Soup".
- add_reader_tips: Save your summary ('tips', one tip per line) for one synced recipe ('recipe_ids' with one id) as a "Reader tips" section at the end of its AnyList note. Replaces only an earlier Reader tips section; the rest of the note is kept
When summarizing reader notes, keep tested changes and practical feedback (timing, amounts, substitutions, what worked), say how many readers backed a point when it matters, skip notes that only argue about authenticity, and paraphrase rather than quote.
'limit' caps how many new recipes are processed (default 3); 'all' processes every new one; 'recipe_ids' targets specific NYT recipe ids. Credentials are entered at /setup/nyt on this server, never in chat.`,
    inputSchema: {
      action: z.enum(["status", "inspect", "dry_run", "run", "reader_notes", "add_reader_tips", "existing", "rebuild", "tags"]).describe("The sync action"),
      limit: z.number().int().positive().optional().describe("Most new recipes to process (dry_run, run; default 3), or reader notes per recipe (reader_notes; default 8)"),
      all: z.boolean().optional().describe("Process every new recipe, ignoring limit (dry_run, run)"),
      recipe_ids: z.array(z.string()).optional().describe("NYT recipe ids or cooking.nytimes.com URLs (dry_run, run: only these; reader_notes: required, up to 5; add_reader_tips: exactly one)"),
      tips: z.string().optional().describe("Summary of reader tips, one per line (add_reader_tips)"),
    },
  }, async ({ action, limit, all, recipe_ids, tips }) => {
    try {
      const creds = store.getCredentials();
      if (action === "status") {
        const items = [...store.getItems().values()];
        const counts = {};
        for (const i of items) counts[i.status] = (counts[i.status] || 0) + 1;
        const lines = [creds
          ? `NYT Cooking: connected (credentials saved ${new Date(creds.updatedAt * 1000).toISOString().slice(0, 10)}).`
          : "NYT Cooking: not connected. Enter your NYT-S cookie and user id at /setup/nyt on this server."];
        if (creds?.lastAuto) {
          const when = new Date(creds.lastAuto.at * 1000).toLocaleString("en-US", { timeZone: process.env.NYT_SYNC_TZ || "America/Los_Angeles" });
          lines.push(`Last daily sync (${when}): ${creds.lastAuto.ok ? "" : "PROBLEM: "}${creds.lastAuto.result}`);
        } else if (process.env.NYT_SYNC_DAILY_AT) {
          lines.push(`Daily sync is on (after ${process.env.NYT_SYNC_DAILY_AT}); it hasn't run yet.`);
        }
        if (items.length === 0) lines.push("No recipes synced yet.");
        for (const [status, n] of Object.entries(counts)) lines.push(`- ${STATUS_LABELS[status] || status}: ${n}`);
        for (const f of items.filter(i => i.status === "failed")) lines.push(`  - ${f.name || f.nytId}: ${f.error}`);
        return textResponse(lines.join("\n"));
      }

      if (!creds) return errorResponse("NYT Cooking is not connected. Enter your NYT-S cookie and user id at /setup/nyt on this server.");
      const nyt = createNytClient({ cookie: creds.cookie, userId: creds.userId });

      if (action === "inspect") {
        const box = await nyt.recipeBox(1, 5);
        const items = box?.collectables || [];
        const lines = [`Cookie accepted. Recipe Box: ${box?.collectables_count ?? "?"} saved recipes.`];
        lines.push(`Recipe Box fields: ${Object.keys(box || {}).join(", ")}`);
        if (items[0]) lines.push(`Saved-recipe fields: ${Object.keys(items[0]).join(", ")}`);
        // Shown so folder support can be built from what NYT actually returns.
        for (const key of ["aggregations", "filters", "meta"]) {
          if (box?.[key] !== undefined) lines.push(`Recipe Box ${key}: ${JSON.stringify(box[key]).slice(0, 1500)}`);
        }
        lines.push("First on page 1:", ...items.map(i => `- ${i.name} (${i.id})`));
        if (items[0]) {
          const recipe = await nyt.recipe(items[0].id);
          const extra = Object.keys(recipe).filter(k => !ANONYMOUS_RECIPE_KEYS.has(k));
          const notes = Array.isArray(recipe.notes) ? recipe.notes : [];
          lines.push("", `Signed-in recipe check (${recipe.name}):`,
            `- Fields not seen when signed out: ${extra.length ? extra.join(", ") : "none"}`,
            `- user_relationship: ${JSON.stringify(recipe.user_relationship)}`,
            `- NYT tips: ${notes.length}`,
            `- Photo: ${recipe.image?.crops?.length ? "yes" : "no"} | Nutrition: ${recipe.nutritional_information?.length ? "yes" : "no"} | Metric amounts: ${recipe.part_metrics?.length ? "yes" : "no"}`);
          for (const k of extra) lines.push(`  - ${k}: ${JSON.stringify(recipe[k]).slice(0, 300)}`);
          try {
            const page = await nyt.recipePage(items[0].id);
            const readerNotes = notesFromPage(page);
            lines.push(`- Recipe page: ${readerNotes.helpfulTotal} helpful reader notes`);
          } catch (err) {
            lines.push(`- Recipe page check failed: ${err.message}`);
          }
        }
        return textResponse(lines.join("\n"));
      }

      const ids = recipe_ids?.map(v => nytIdFromUrl(v) || v.trim()).filter(Boolean);

      if (action === "existing") {
        const rows = [...store.getItems().values()].filter(i => i.status === "skipped_existing" || i.status === "skipped_name_conflict");
        if (!rows.length) return textResponse("No earlier NYT imports recorded yet. They're recorded as the sync skips them.");
        const same = rows.filter(r => r.status === "skipped_existing" && r.name?.toLowerCase() === r.anylistName?.toLowerCase());
        const renamed = rows.filter(r => r.status === "skipped_existing" && r.name?.toLowerCase() !== r.anylistName?.toLowerCase());
        const conflicts = rows.filter(r => r.status === "skipped_name_conflict");
        const out = [];
        if (renamed.length) out.push(`Renamed in AnyList (${renamed.length}), review before rebuilding:`, ...renamed.map(r => `- ${r.anylistName} (NYT: ${r.name}; id ${r.nytId})`), "");
        if (same.length) out.push(`Same name as NYT (${same.length}):`, ...same.map(r => `- ${r.anylistName} (id ${r.nytId})`), "");
        if (conflicts.length) out.push(`Same name but no NYT link in AnyList (${conflicts.length}); may be a different recipe:`, ...conflicts.map(r => `- ${r.anylistName} (NYT id ${r.nytId})`));
        return textResponse(out.join("\n").trim());
      }

      if (action === "tags") {
        const { filled, remaining } = await backfillTags({ nyt, store, ...(sleep ? { sleep } : {}) });
        const counts = {};
        for (const item of store.getItems().values()) {
          for (const [cat, list] of Object.entries(item.tags || {})) for (const t of list) {
            const key = `${cat}: ${t}`;
            counts[key] = (counts[key] || 0) + 1;
          }
        }
        const top = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 80);
        const out = [`Tags filled in for ${filled} recipes${remaining ? `; ${remaining} still missing (run tags again)` : ""}.`, "Most common NYT tags (category: tag, count):", ...top.map(([k, n]) => `- ${k}: ${n}`)];
        return textResponse(out.join("\n"));
      }

      if (action === "reader_notes") {
        if (!ids?.length) return errorResponse('Action "reader_notes" requires recipe_ids.');
        if (ids.length > 5) return errorResponse('Action "reader_notes" takes at most 5 recipe_ids at a time.');
        const perRecipe = limit || 8;
        const out = [];
        for (const [i, id] of ids.entries()) {
          if (i > 0) await wait(2000);
          const page = await nyt.recipePage(id);
          const { helpful, helpfulTotal } = notesFromPage(page);
          const name = page.scoopRecipe?.title || page.meta?.title || `NYT recipe ${id}`;
          out.push(`## ${name} (NYT ${id}): top ${Math.min(perRecipe, helpful.length)} of ${helpfulTotal} helpful notes`);
          for (const n of helpful.slice(0, perRecipe)) {
            const text = n.text.replace(/\s+/g, " ").trim();
            out.push(`- (${n.recommendedCount} found helpful) ${text.length > 600 ? `${text.slice(0, 600)}…` : text}`);
          }
          if (!helpful.length) out.push("- No helpful notes yet.");
          out.push("");
        }
        out.push("Summarize the tested changes and key feedback per recipe, then call add_reader_tips once per recipe.");
        return textResponse(out.join("\n"));
      }

      const anylist = await getClient();
      await anylist.connect(null);

      if (action === "rebuild") {
        if (!ids?.length) return errorResponse('Action "rebuild" requires recipe_ids.');
        if (ids.length > 10) return errorResponse('Action "rebuild" takes at most 10 recipe_ids at a time.');
        const out = [];
        for (const [i, id] of ids.entries()) {
          if (i > 0) await wait(2000);
          try {
            const r = await rebuildRecipe({ anylist, nyt, store, nytId: id, summarize, ...(sleep ? { sleep } : {}) });
            out.push(`- Rebuilt "${r.name}" from NYT's "${r.nytName}"${r.warning}`);
          } catch (err) {
            out.push(`- NYT ${id}: ${err.message}`);
            if (/\b429\b/.test(err.message)) { out.push("Stopped on a rate limit."); break; }
          }
        }
        out.push(`Collections: ${await fileIntoCollections({ anylist, store })}`);
        return textResponse(out.join("\n"));
      }

      if (action === "add_reader_tips") {
        if (ids?.length !== 1) return errorResponse('Action "add_reader_tips" requires exactly one recipe id in recipe_ids.');
        if (!tips?.trim()) return errorResponse('Action "add_reader_tips" requires tips.');
        const name = await findSyncedRecipe(anylist, store, ids[0]);
        if (!name) return errorResponse(`No AnyList recipe found for NYT recipe ${ids[0]}. Sync it first.`);
        const details = await anylist.getRecipeDetails(name);
        await anylist.updateRecipe(name, { note: upsertReaderTips(details.note, tips) });
        return textResponse(`Added reader tips to "${name}".`);
      }
      const save = action === "run";
      const doSync = () => syncRecipeBox({ anylist, nyt, store, save, limit: limit || 3, all: Boolean(all), ids, summarize, ...(sleep ? { sleep } : {}) });
      const result = save ? await runExclusive(store.userId ?? "default", doSync) : await doSync();
      const text = formatResult(result, save);
      return result.stoppedReason && !result.added.length && !result.previews.length ? errorResponse(text) : textResponse(text);
    } catch (error) {
      return errorResponse(`NYT sync ${action} failed: ${error.message}`);
    }
  });
}
