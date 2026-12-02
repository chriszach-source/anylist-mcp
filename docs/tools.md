# Tool Reference

Functionality is organized into **5 domain-grouped tools**. Every domain tool takes an `action` enum plus action-specific parameters.

```json
{ "name": "shopping", "arguments": { "action": "add_item", "name": "Milk", "quantity": 2 } }
```

---

## `health_check`

Tests the connection to AnyList and verifies access to the target list.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `list_name` | string | No | List to test (defaults to configured default) |

---

## `shopping`

Manage shopping lists and items.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `action` | enum | Yes | See actions below |
| `list_name` | string | No | Target list (defaults to configured default) |
| `name` | string | For item actions | Item name; the new store's or category's name for create_store and create_category |
| `quantity` | number | No | Item quantity (add_item only, default 1) |
| `notes` | string | No | Item notes (add_item only) |
| `include_checked` | boolean | No | Include checked-off items (list_items only) |
| `include_notes` | boolean | No | Include item notes in output (list_items only) |
| `store_name` | string | No | add_item, add_items, set_item_store: store to assign (omit on set_item_store to clear). list_items: show only that store's items. set_item_price: set that store's price |
| `category` | string | No | Category name as shown in AnyList, built-in or custom, or a built-in slug such as `dairy` (add_item, add_items, set_item_category). Applies to new items; use set_item_category for an item already on the list |
| `price` | number | No | Price per item, e.g. 3.49 (set_item_price, add_item; 0 clears it). The item's main price unless store_name is given on set_item_price. Also accepted per entry in add_items |

**Actions:**

```json
// List all shopping lists with item counts
{ "name": "shopping", "arguments": { "action": "list_lists" } }

// List items on a list, grouped by category
{ "name": "shopping", "arguments": { "action": "list_items", "list_name": "Costco", "include_notes": true } }

// Add an item
{ "name": "shopping", "arguments": { "action": "add_item", "name": "Eggs", "quantity": 2, "notes": "organic", "store_name": "Costco", "category": "Dairy", "price": 4.99 } }

// List only the items assigned to one store
{ "name": "shopping", "arguments": { "action": "list_items", "store_name": "Costco" } }

// Check off an item (supports partial name matching)
{ "name": "shopping", "arguments": { "action": "check_item", "name": "Eggs" } }

// Uncheck a checked-off item (supports partial matching against checked items)
{ "name": "shopping", "arguments": { "action": "uncheck_item", "name": "Eggs" } }

// Delete an item permanently
{ "name": "shopping", "arguments": { "action": "delete_item", "name": "Eggs" } }

// Get favorite items for a list
{ "name": "shopping", "arguments": { "action": "get_favorites" } }

// Get recently added items for a list
{ "name": "shopping", "arguments": { "action": "get_recents" } }

// Set store for an item (omit store_name to clear it)
{ "name": "shopping", "arguments": { "action": "set_item_store", "name": "Milk", "store_name": "Costco" } }

// List stores, or add one
{ "name": "shopping", "arguments": { "action": "list_stores" } }
{ "name": "shopping", "arguments": { "action": "create_store", "name": "Trader Joe's" } }

// List the list's categories (built-in and custom), or add a custom one
{ "name": "shopping", "arguments": { "action": "list_categories" } }
{ "name": "shopping", "arguments": { "action": "create_category", "name": "Bulk Bins" } }

// Move an item already on the list to another category
{ "name": "shopping", "arguments": { "action": "set_item_category", "name": "Milk", "category": "Dairy" } }

// Set an item's main price, the one AnyList shows when the list isn't filtered
// to a store. With store_name, set that store's price instead (AnyList shows it
// only under that store's filter). 0 clears a price. list_items shows the main
// price, then any store prices in brackets: "Apples $1.39 (Trader Joe's $1.99)".
{ "name": "shopping", "arguments": { "action": "set_item_price", "name": "Milk", "price": 3.49 } }
{ "name": "shopping", "arguments": { "action": "set_item_price", "name": "Milk", "price": 2.99, "store_name": "Costco" } }

// Change an item already on the list: rename it, set its quantity, or set or
// clear (with "") its notes. Only what you pass changes. A rename keeps the
// item's remembered categories under the new name.
{ "name": "shopping", "arguments": { "action": "update_item", "name": "Milk", "new_name": "Whole milk", "quantity": "2 gallons", "notes": "" } }

// A store's own category set (its aisles, say). In AnyList a store gets one
// through its store filter; set that up in the app first. With store_name,
// list_categories, set_item_category, and create_category work in that set,
// and list_items groups that store's items by it.
{ "name": "shopping", "arguments": { "action": "list_categories", "store_name": "Costco" } }
{ "name": "shopping", "arguments": { "action": "create_category", "name": "Aisle 12", "store_name": "Costco" } }
{ "name": "shopping", "arguments": { "action": "set_item_category", "name": "Milk", "category": "Aisle 12", "store_name": "Costco" } }
```

After set_item_category, AnyList is told to remember the item's category (its
categorization rule), so the item lands there the next time anyone adds it,
unless the list's "remember item categories" setting is off.

---

## `recipes`

Manage AnyList recipes, including URL import and text parsing.

`create` refuses a name an existing recipe already has (case doesn't matter) and says to use `update`, which keeps the recipe's collections and meal-plan links.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `action` | enum | Yes | See actions below |
| `name` | string | For most actions | Recipe name |
| `new_name` | string | No | Rename the recipe (update only) |
| `search` | string | No | Filter recipes by name (list only) |
| `ingredients` | array | No | `[{ name, quantity?, note?, heading? }]` in order (create, update — replaces list on update). `note` is optional per ingredient; `heading: true` makes the entry a section heading (omit `quantity`) |
| `steps` | string[] | No | Preparation steps (create, update — replaces list on update). A step that is only `# Sauce` is an unnumbered section heading; `**bold**` and `_italic_` render; a multi-line step is one entry with `\n\n` between its lines. Don't send the web editor's leading `>`: it is stored as a literal character |
| `note` | string | No | Recipe notes (create, update) |
| `source_name` | string | No | Source attribution (create, update) |
| `source_url` | string | No | Source URL (create, update) |
| `prep_time` | number | No | Prep time in minutes (create, update) |
| `cook_time` | number | No | Cook time in minutes (create, update) |
| `servings` | string | No | e.g. `"4"` or `"4-6"` (create, update) |
| `nutrition` | string | No | Nutrition facts as plain text (create, update — `""` clears it) |
| `photo_url` | string | No | Recipe photo URL (create, update). The server downloads the image and uploads it into AnyList's photo storage, so it survives the link breaking; if the upload fails it is saved as a link and the reply says so. On update it replaces the photo (`""` removes it) |
| `url` | string | For import/normalize | URL to fetch recipe from |
| `text` | string | For normalize | Raw recipe text to parse |
| `save` | boolean | No | Save normalized result to AnyList (normalize only) |
| `since` | string | No | `YYYY-MM-DD`: only recipes created on or after it (list_ingredients) |
| `edits` | array | For edit_ingredients | `[{ recipe, line, current_name, quantity?, name?, note?, heading? }]` |

**Actions:**

```json
// Browse all recipes (summaries: name, rating, times, servings)
{ "name": "recipes", "arguments": { "action": "list" } }

// Search recipes
{ "name": "recipes", "arguments": { "action": "list", "search": "chicken" } }

// Get full details — ingredients and steps
{ "name": "recipes", "arguments": { "action": "get", "name": "Chicken Tikka Masala" } }

// Create a recipe
{ "name": "recipes", "arguments": {
    "action": "create",
    "name": "Simple Pasta",
    "ingredients": [
      { "name": "spaghetti", "quantity": "1 lb" },
      { "name": "garlic cloves", "quantity": "2" },
      { "name": "olive oil", "quantity": "1/4 cup" }
    ],
    "steps": ["Boil pasta", "Sauté garlic in oil", "Toss together"],
    "servings": "4"
} }

// Partially update a recipe — only the fields you pass change; the rest
// (identifier, note, photos, collection membership, meal-plan links) are kept.
// ingredients and steps, when provided, replace the whole array.
{ "name": "recipes", "arguments": { "action": "update", "name": "Simple Pasta", "servings": "6", "note": "Doubled the garlic" } }

// Rename a recipe in place (fails if another recipe already has the new name)
{ "name": "recipes", "arguments": { "action": "update", "name": "Simple Pasta", "new_name": "Garlic Pasta" } }

// Delete a recipe
{ "name": "recipes", "arguments": { "action": "delete", "name": "Simple Pasta" } }

// Import a recipe from a website URL
{ "name": "recipes", "arguments": { "action": "import_url", "url": "https://..." } }

// Parse and preview a recipe without saving (set save=true to also save)
{ "name": "recipes", "arguments": { "action": "normalize", "url": "https://..." } }
{ "name": "recipes", "arguments": { "action": "normalize", "text": "Pasta\n\n1 lb spaghetti\n\n1. Boil pasta", "save": true } }

// Every ingredient line across recipes: recipe | line | quantity | name | note.
// Filter by text (search), one recipe (name), or creation date (since).
{ "name": "recipes", "arguments": { "action": "list_ingredients", "search": "salt" } }

// Edit lines in place across recipes. current_name is the line's name now, from
// list_ingredients; an edit whose line no longer has that name is skipped and
// reported. Lines keep their position and identity, so shopping-list items stay
// linked to them. One save per recipe.
{ "name": "recipes", "arguments": { "action": "edit_ingredients", "edits": [
    { "recipe": "Salsa", "line": 3, "current_name": "1 tsp kosher salt", "quantity": "6 g", "name": "kosher salt", "note": "about 1 tsp" }
] } }

// Check recipes against the style guide (all, or one by name). Reports only.
{ "name": "recipes", "arguments": { "action": "audit" } }
```

### Style guide

Set `STYLE_GUIDE_FILE` to a Markdown file describing how recipes and items are
written in your AnyList (on Render, upload it as a Secret File and point the
variable at `/etc/secrets/<name>`; this fork instead builds `style-guide.md` from the repo root into the image at `/app/style-guide.md`, so a commit updates it). The server then sends it as its MCP
instructions, adds a `style_guide` tool that returns it, and enables
`recipes` → `audit`. The file is re-read on each use. A ```` ```json ```` block
in it sets the audit's mechanical rules, all optional:

| Rule | Checks |
|------|--------|
| `titleLowercaseWords` | Title case, keeping these words lowercase unless first |
| `spellings` | `{ "wrong": "right" }`, matched as whole words |
| `prepInNote` | `true`: text after a comma in a name ("Onion, diced") belongs in the note |
| `requireGrams` | `true`: each ingredient needs a gram weight in its quantity or note |
| `noQuantityOk` | Names allowed without a quantity or gram weight, e.g. `["salt", "pepper"]` |
| `requireNutrition` | `true`: each recipe needs nutrition facts |

Always checked: stray spaces, quantities typed into the name, headings with a
quantity, duplicate lines, empty or hand-numbered steps. See
`style-guide.example.md`.

---

## `meal_plan`

Manage the AnyList meal planning calendar.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `action` | enum | Yes | See actions below |
| `date` | string | For create | Date in `YYYY-MM-DD` format |
| `title` | string | No | Event title (use this or `recipe_id`) |
| `recipe_id` | string | No | Link an existing recipe by ID |
| `label_id` | string | No | Meal type label ID (get from `list_labels`) |
| `details` | string | No | Additional notes |
| `event_id` | string | For delete | Event ID to delete |

**Actions:**

```json
// View all meal plan events, sorted by date
{ "name": "meal_plan", "arguments": { "action": "list_events" } }

// Get available labels (Breakfast, Lunch, Dinner, etc.) with their IDs
{ "name": "meal_plan", "arguments": { "action": "list_labels" } }

// Schedule a meal
{ "name": "meal_plan", "arguments": {
    "action": "create_event",
    "date": "2025-02-15",
    "title": "Pizza Night",
    "label_id": "<id from list_labels>"
} }

// Delete an event
{ "name": "meal_plan", "arguments": { "action": "delete_event", "event_id": "<id>" } }
```

---

## `recipe_collections`

Organize recipes into named collections.

| Parameter | Type | Required | Description |
|-----------|------|----------|-------------|
| `action` | enum | Yes | `list`, `create`, `add_recipes`, `remove_recipes`, or `delete` |
| `name` | string | For create, add_recipes, remove_recipes, delete | Collection name |
| `recipe_names` | string[] | For add_recipes, remove_recipes | Recipes to include on creation, or to add or remove |

**Actions:**

```json
// List all collections
{ "name": "recipe_collections", "arguments": { "action": "list" } }

// Create a collection
{ "name": "recipe_collections", "arguments": {
    "action": "create",
    "name": "Weeknight Dinners",
    "recipe_names": ["Simple Pasta", "Chicken Tikka Masala"]
} }

// Add recipes to an existing collection (recipes already in it are skipped)
{ "name": "recipe_collections", "arguments": {
    "action": "add_recipes",
    "name": "Weeknight Dinners",
    "recipe_names": ["Sheet Pan Gnocchi"]
} }

// Remove recipes from a collection (the recipes themselves are kept)
{ "name": "recipe_collections", "arguments": {
    "action": "remove_recipes",
    "name": "Weeknight Dinners",
    "recipe_names": ["Simple Pasta"]
} }
```

---

## `nyt_sync` (HTTP server only)

Copies recipes saved in your NYT Cooking Recipe Box into AnyList. Add-only: it never deletes or overwrites an AnyList recipe, and recipes you unsave in NYT stay in AnyList. Every recipe it adds also goes into the **NYT Cooking** collection (created on first use), in one request per run, since every collection call downloads the whole AnyList account and bursts of those get rate-limited. Each `run` also files any synced recipe a rate limit left out earlier. Recipes also go into any existing collection whose name matches one of their NYT tags (case doesn't matter), such as `Dessert`, `Main Course`, or `Soup`; recipes tagged `Stew` also go into `Soup`. The note ends with an "NYT tags:" line listing all of them.

NYT Cooking has no official API; this reads the same JSON endpoints the site uses, with your own signed-in cookie. Check NYT's terms of service before using it.

**Connect first:** sign in to the server and open `/setup/nyt`. Paste the `NYT-S` cookie from a browser signed in to cooking.nytimes.com, and your numeric NYT user id (the `regi_id` digits). The server checks them against your Recipe Box, then stores both encrypted with `SERVER_SECRET_KEY`. Repeat when the cookie expires.

| Action | What it does |
|--------|--------------|
| `status` | Connected or not, and counts of recipes added, skipped, and failed |
| `inspect` | Checks the cookie, reads one Recipe Box page and one signed-in recipe, and lists the fields that came back. Writes nothing |
| `dry_run` | Shows how new Recipe Box recipes would look in AnyList (quantity, item, and note per ingredient). Writes nothing |
| `run` | Adds new Recipe Box recipes to AnyList |
| `reader_notes` | Fetches the most helpful public reader notes (most recommended first) for up to 5 recipes, for Claude to summarize |
| `existing` | Lists AnyList recipes that came from NYT before the sync (it skips those), with the AnyList name next to NYT's so renamed ones can be reviewed. No AnyList calls |
| `rebuild` | Overwrites approved earlier imports (`recipe_ids`, up to 10) with a fresh build from NYT. Keeps the AnyList name, and keeps the old note at the end of the new one |
| `tags` | Counts NYT tags across recorded recipes, filling in missing ones from NYT first, to plan collections. No AnyList calls |
| `add_reader_tips` | Saves a summary (`tips`, one per line) for one synced recipe as a "Reader tips" section at the end of its AnyList note. Replaces only an earlier Reader tips section |

| Parameter | Type | Description |
|-----------|------|-------------|
| `limit` | number | Most new recipes to process (default 3) |
| `all` | boolean | Process every new recipe |
| `recipe_ids` | string[] | NYT recipe ids or cooking.nytimes.com URLs: only these (`dry_run`, `run`), up to 5 (`reader_notes`), or exactly one (`add_reader_tips`) |
| `tips` | string | Reader tips summary, one per line (`add_reader_tips`) |

How a recipe is mapped: NYT ingredient groups become ingredient headings; each ingredient's US amount goes in Quantity, the part before the first comma in Item, and the rest (prep, parentheticals, and the metric amount, such as `285 g`) in Note. Steps keep NYT's order, with step groups as `# ` headings. The note holds the byline, total time, NYT's introduction, and NYT's tips for the recipe. Your private NYT notes are not copied: NYT serves them only through an internal API this tool doesn't use. Nutrition, servings, times, source, and the main photo (uploaded into AnyList) are filled in.

**Daily sync:** set `NYT_SYNC_DAILY_AT` (for example `05:30`) on the server and it runs `run` once a day after that time, in `NYT_SYNC_TZ` (default `America/Los_Angeles`), for every user who connected NYT Cooking, up to `NYT_SYNC_DAILY_LIMIT` new recipes (default 15). It tries once a day, so a rate limit isn't retried every few minutes; anything missed is picked up the next day. `status` shows the last daily run, flagged as a problem when it failed, for example when the NYT cookie expired. Manual and daily runs never overlap.

**Automatic reader tips:** when the server has an `ANTHROPIC_API_KEY` environment variable, `dry_run` and `run` send each recipe's most helpful reader notes (up to 15) to the Claude API (`ANTHROPIC_MODEL`, default `claude-haiku-5-5`) and add the summary as a Reader tips section at the end of the note. Without a key, or if the call fails, the recipe is still added and `reader_notes` plus `add_reader_tips` do the same by hand.

Skipped without changes: a recipe whose NYT URL is already the source of an AnyList recipe, and a recipe whose name an AnyList recipe already has. Failed recipes are retried on the next run. A 429 from NYT or AnyList stops the run.

---

## AnyList download limits

AnyList's only read call downloads the whole account (every list, item, recipe, meal plan, and collection). AnyList freezes syncing for an hour when an account downloads too much, so the server limits these downloads:

- Reads reuse the last download for up to `ANYLIST_CACHE_READ_MINUTES` (default 5). Updates, deletes, and collection changes reuse it for up to `ANYLIST_CACHE_WRITE_MINUTES` (default 3), since they merge with stored data. A recipe edited in the AnyList app within that window may not be seen yet.
- The server's own recipe and collection changes are applied to the cached copy, so a read right after a write sees it without downloading.
- Calls that arrive together share one download.
- At most `ANYLIST_DOWNLOADS_PER_HOUR` downloads per account per hour (default 20). Past that, the cached copy is used; with no cached copy the call fails and says when to retry.
- After AnyList returns HTTP 429, every AnyList call fails fast for `ANYLIST_429_PAUSE_MINUTES` (default 61), so retries can't extend the freeze.
- The server no longer opens AnyList's live websocket, which re-downloaded the account on every shopping-list change. Shopping lists refresh from the shared download instead: reading the list's items accepts a copy up to `ANYLIST_CACHE_LIST_MINUTES` old (default 1), and a store, category, price, or quantity change makes the next read download.
- Each download is logged with its size and the action that caused it.

## Typical multi-step interaction

1. **Browse recipes** — `recipes` → `list`
2. **Get details** — `recipes` → `get` with `name`
3. **Plan the meal** — `meal_plan` → `create_event` with date and title
4. **Add ingredients** — `shopping` → `add_item` for each ingredient
