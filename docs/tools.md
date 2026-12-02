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
| `name` | string | For item actions | Item name |
| `quantity` | number | No | Item quantity (add_item only, default 1) |
| `notes` | string | No | Item notes (add_item only) |
| `include_checked` | boolean | No | Include checked-off items (list_items only) |
| `include_notes` | boolean | No | Include item notes in output (list_items only) |
| `store_name` | string | No | Filter items by store (add_items, set_item_category only) |
| `category` | string | No | Category for item (add_item only) |

**Actions:**

```json
// List all shopping lists with item counts
{ "name": "shopping", "arguments": { "action": "list_lists" } }

// List items on a list, grouped by category
{ "name": "shopping", "arguments": { "action": "list_items", "list_name": "Costco", "include_notes": true } }

// Add an item
{ "name": "shopping", "arguments": { "action": "add_item", "name": "Eggs", "quantity": 2, "notes": "organic", "store": "Costco"} }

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

// Set store for an item
{ "name": "shopping", "arguments": { "action": "set_item_store", "name": "Milk", "store_name": "Costco" } }

// Set category for an item
```

---

## `recipes`

Manage AnyList recipes, including URL import and text parsing.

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
```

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
- The server no longer opens AnyList's live websocket, which re-downloaded the account on every shopping-list change. Shopping lists refresh from the shared download instead.
- Each download is logged with its size and the action that caused it.

## Typical multi-step interaction

1. **Browse recipes** — `recipes` → `list`
2. **Get details** — `recipes` → `get` with `name`
3. **Plan the meal** — `meal_plan` → `create_event` with date and title
4. **Add ingredients** — `shopping` → `add_item` for each ingredient
