// Turn an NYT Cooking recipe payload (/api/v2/recipes/{id}) into the fields the
// AnyList client's createRecipe takes: ingredients split into quantity, item, and
// note; NYT ingredient groups as headings; metric amounts in the note.

const FRACTIONS = { "½": "1/2", "⅓": "1/3", "⅔": "2/3", "¼": "1/4", "¾": "3/4", "⅕": "1/5", "⅖": "2/5", "⅗": "3/5", "⅘": "4/5", "⅙": "1/6", "⅚": "5/6", "⅛": "1/8", "⅜": "3/8", "⅝": "5/8", "⅞": "7/8" };
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

const NUM = String.raw`(?:\d+ \d+\/\d+|\d+\/\d+|\d+(?:\.\d+)?)`; // mixed number first, so "1 1/2" isn't read as "1"
const UNITS = [
  "teaspoons?", "tsp\\.?", "tablespoons?", "tbsp\\.?", "cups?", "ounces?", "oz\\.?", "pounds?", "lbs?\\.?",
  "grams?", "g", "kilograms?", "kg", "milliliters?", "ml", "liters?", "quarts?", "pints?", "gallons?",
  "pinch(?:es)?", "dash(?:es)?", "sticks?", "cans?", "packages?", "bunch(?:es)?", "sprigs?", "heads?",
].join("|");
const QTY_RE = new RegExp(
  String.raw`^(${NUM}(?:\s*(?:to|-|–|or)\s*${NUM})?)` + // amount or range
  String.raw`(\s*\([^)]*\))?` + // size, as in "1 (15-ounce) can"
  String.raw`(?:\s+(${UNITS})\b(\/${NUM}\s*(?:${UNITS})\b)?)?` + // unit, as in "pound/4 ounces"
  String.raw`(\s+plus\s+${NUM}\s+(?:${UNITS})\b)?` + // "1/2 cup plus 1 tablespoon"
  String.raw`(?:\s+of\b)?\s*`,
  "i"
);
const METRIC_UNITS = { gram: "g", grams: "g", g: "g", kilogram: "kg", kilograms: "kg", kg: "kg", milliliter: "ml", milliliters: "ml", ml: "ml", liter: "l", liters: "l" };

/** Plain text: no tags or entities, fractions in ASCII ("1½" → "1 1/2"), single spaces. */
export function plainText(value) {
  if (typeof value !== "string") return "";
  let text = value.replace(/<[^>]+>/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&([a-z]+);/gi, (m, name) => ENTITIES[name.toLowerCase()] ?? m);
  text = text.replace(/(\d?)([½⅓⅔¼¾⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞])/g, (_, digit, f) => `${digit ? `${digit} ` : " "}${FRACTIONS[f]}`);
  return text.replace(/\s+/g, " ").replace(/\s+([,;.)])/g, "$1").replace(/\(\s+/g, "(").trim();
}

// "FOR THE CREAM:" → "For the cream"
function headingText(name) {
  const text = plainText(name).replace(/:$/, "").trim();
  return text === text.toUpperCase() ? text.charAt(0) + text.slice(1).toLowerCase() : text;
}

// Split "garlic cloves (about 3), thinly sliced" into item and note at the first
// comma outside parentheses; parentheticals in the item move to the note.
function splitItem(rest) {
  // "boneless, skinless chicken thighs": that comma is part of the item.
  rest = rest.replace(/^(boneless|skinless),\s+(boneless|skinless)\b/i, "$1 $2");
  let depth = 0;
  let cut = -1;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "(") depth++;
    else if (rest[i] === ")") depth = Math.max(0, depth - 1);
    else if (rest[i] === "," && depth === 0) { cut = i; break; }
  }
  let item = cut === -1 ? rest : rest.slice(0, cut);
  const notes = [];
  item = item.replace(/\s*\(([^)]*)\)/g, (_, inner) => { notes.push(inner.trim()); return ""; }).trim();
  if (cut !== -1) notes.push(rest.slice(cut + 1).trim());
  return { item, note: notes.filter(Boolean).join("; ") };
}

/** Parse one plain ingredient line into { quantity, name, note }. */
export function parseIngredientLine(line) {
  const text = plainText(line);
  const bare = text.match(/^(a\s+)?(pinch|dash)(?:\s+of)?\s+/i); // "Pinch ground nutmeg"
  if (bare) {
    const { item, note } = splitItem(text.slice(bare[0].length));
    if (item) return { quantity: bare[2].toLowerCase(), name: item, note };
  }
  const m = text.match(QTY_RE);
  const quantity = m ? [m[1], m[2]?.trim(), m[3], m[4], m[5]?.trim()].filter(Boolean).join(" ").replace(/\s+\//, "/") : "";
  const rest = m ? text.slice(m[0].length) : text;
  const { item, note } = splitItem(rest);
  if (!item) return { quantity: "", name: text, note: "" }; // nothing left to call the item
  return { quantity, name: item, note };
}

// "285 grams medium-grain paella rice" → "285 g"; null when the line has no metric weight or volume.
function metricAmount(line) {
  const m = plainText(line).match(new RegExp(String.raw`^(${NUM})\s+(grams?|g|kilograms?|kg|milliliters?|ml|liters?)\b`, "i"));
  return m ? `${m[1]} ${METRIC_UNITS[m[2].toLowerCase()]}` : null;
}

function joinQuantity(displayQuantity, displayText) {
  const q = (displayQuantity || "").trim();
  if (!q) return displayText || "";
  // NYT splits "1½ cups" into quantity "1" and text "½ cups ...".
  return /^[½⅓⅔¼¾⅕⅖⅗⅘⅙⅚⅛⅜⅝⅞]/.test(displayText || "") ? `${q}${displayText}` : `${q} ${displayText || ""}`;
}

function mapIngredients(parts, metricParts) {
  const out = [];
  (parts || []).forEach((group, gi) => {
    if (group?.name && plainText(group.name)) out.push({ name: headingText(group.name), heading: true });
    (group?.ingredients || []).forEach((ing, ii) => {
      const parsed = parseIngredientLine(joinQuantity(ing.display_quantity, ing.display_text));
      // "1 cup/140 grams": grams go in Quantity and the volume in the note.
      const dual = parsed.quantity.match(new RegExp(String.raw`^(.+?)\/(${NUM})\s*(?:grams?|g)$`, "i"));
      if (dual) {
        parsed.quantity = `${dual[2]} g`;
        parsed.note = [dual[1].trim(), parsed.note].filter(Boolean).join("; ");
      }
      const metric = metricAmount(metricParts?.[gi]?.ingredients?.[ii]?.display_text);
      const notes = [parsed.note];
      // Skip when the quantity already carries a metric amount ("1 cup/227 grams").
      if (metric && !/\d\s*(?:grams?|g|kilograms?|kg|milliliters?|ml|liters?)\b/i.test(parsed.quantity)) notes.unshift(metric);
      out.push({ name: parsed.name, quantity: parsed.quantity || undefined, note: notes.filter(Boolean).join("; ") || undefined });
    });
  });
  return out;
}

function mapSteps(directions) {
  const steps = [];
  for (const group of directions || []) {
    if (group?.name && plainText(group.name)) steps.push(`# ${headingText(group.name)}`);
    for (const step of group?.steps || []) {
      const text = plainText(step.description);
      if (text) steps.push(text);
    }
  }
  return steps;
}

// "611 calories; 21 grams fat; 1298 milligrams sodium" → "Calories: 611\nFat: 21 g\nSodium: 1298 mg"
export function mapNutrition(info) {
  const entry = Array.isArray(info) ? info[0] : null;
  if (!entry?.description) return null;
  const units = { grams: "g", gram: "g", milligrams: "mg", milligram: "mg", micrograms: "mcg" };
  const lines = plainText(entry.description).split(";").map(part => {
    const p = part.trim();
    const cal = p.match(/^([\d.]+)\s+calories$/i);
    if (cal) return `Calories: ${cal[1]}`;
    const m = p.match(/^([\d.]+)\s+(grams?|milligrams?|micrograms)\s+(.+)$/i);
    if (!m) return p;
    const label = m[3].charAt(0).toUpperCase() + m[3].slice(1);
    return `${label}: ${m[1]} ${units[m[2].toLowerCase()]}`;
  }).filter(Boolean);
  const header = plainText(entry.header || "");
  return [header, ...lines].filter(Boolean).join("\n");
}

const CROP_PREFERENCE = ["ipad_jumbo_retina", "rotd", "ipad_jumbo_nonretina", "recipe_detail"];
export function pickImage(image) {
  const crops = image?.crops || [];
  for (const name of CROP_PREFERENCE) {
    const crop = crops.find(c => c.name === name && c.url);
    if (crop) return crop.url;
  }
  return crops.filter(c => c.url).sort((a, b) => (b.width || 0) - (a.width || 0))[0]?.url || null;
}

// The recipe JSON's `notes` field holds NYT's own tips, as [{ description }] (checked 2026-11-28).
function noteTexts(notes) {
  if (!Array.isArray(notes)) return [];
  return notes.map(n => plainText(typeof n === "string" ? n : n?.description ?? n?.content ?? n?.text ?? ""))
    .filter(Boolean);
}

const minutes = (t) => {
  const n = Number(t?.minutes);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
};

/**
 * @param {object} payload NYT recipe JSON
 * @returns {{nytId: string, name: string, ingredients: object[], steps: string[], note: string,
 *   sourceName: string, sourceUrl: string, prepMinutes: number|null, cookMinutes: number|null,
 *   servings: string|null, photoUrl: string|null, nutrition: string|null, tipCount: number,
 *   tags: Object<string, string[]>}}  tags: NYT's tag categories, e.g. { Course: ["Dessert"] }
 */
export function mapNytRecipe(payload) {
  if (!payload || !payload.name) throw new Error("Unexpected NYT recipe payload (no name).");
  const byline = payload.content_attribution?.primary_byline?.names?.join(", ") || payload.byline || "";
  const nytNotes = noteTexts(payload.notes);
  const totalDisplay = plainText(payload.cooking_time?.display || "");
  const noteParts = [];
  if (byline) noteParts.push(`By ${plainText(byline)}`);
  if (totalDisplay) noteParts.push(`Total time: ${totalDisplay}`);
  const topnote = plainText(payload.topnote?.content ?? payload.topnote ?? "");
  if (topnote) noteParts.push(topnote);
  if (nytNotes.length) noteParts.push(`${nytNotes.length === 1 ? "Tip" : "Tips"}:\n${nytNotes.map(n => `- ${n}`).join("\n")}`);
  const tags = nytTags(payload.tag_categories);
  const tagList = [...new Set(Object.values(tags).flat())];
  if (tagList.length) noteParts.push(`NYT tags: ${tagList.join(", ")}`);
  return {
    nytId: String(payload.id),
    name: plainText(payload.name),
    ingredients: mapIngredients(payload.parts, payload.part_metrics),
    steps: mapSteps(payload.directions),
    note: noteParts.join("\n\n"),
    sourceName: "NYT Cooking",
    sourceUrl: payload.url || `https://cooking.nytimes.com/recipes/${payload.id}`,
    prepMinutes: minutes(payload.prep_time),
    cookMinutes: minutes(payload.cook_time) ?? minutes(payload.cooking_time),
    servings: plainText(payload.yield || "") || null,
    photoUrl: pickImage(payload.image),
    nutrition: mapNutrition(payload.nutritional_information),
    tipCount: nytNotes.length,
    tags,
  };
}

/** NYT's tag categories as { Course: ["Dessert"], ... }, without NYT's internal shopping flags. */
export function nytTags(categories) {
  return Object.fromEntries((categories || [])
    .filter(c => c?.name && c.tags?.length)
    .map(c => [c.name, c.tags.filter(t => t && !/^not-shoppable/i.test(t))])
    .filter(([, t]) => t.length));
}

/** NYT recipe id from a cooking.nytimes.com URL, or null. */
export function nytIdFromUrl(url) {
  const m = String(url || "").match(/cooking\.nytimes\.com\/recipes\/(\d+)/);
  return m ? m[1] : null;
}
