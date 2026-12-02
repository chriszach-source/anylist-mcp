import { createRequire } from 'node:module';
import AnyList from '../anylist-js/lib/index.js';
import { normalizeRecipe } from './recipe-normalizer.js';
import { installDownloadGuard, READ_MAX_AGE_MS, WRITE_MAX_AGE_MS } from './anylist-download-guard.js';

// Load the helpers the anylist-js library uses, resolved the same way it resolves them.
const requireFromAnyList = createRequire(new URL('../anylist-js/lib/index.js', import.meta.url));
const FormData = requireFromAnyList('form-data');
const uuid = requireFromAnyList('./uuid');

class AnyListClient {
  /**
   * @param {{ username?: string, password?: string, defaultListName?: string }} [credentials]
   *   Optional credentials. Falls back to ANYLIST_USERNAME / ANYLIST_PASSWORD / ANYLIST_LIST_NAME
   *   environment variables when not provided (stdio mode).
   */
  constructor({ username, password, defaultListName } = {}) {
    this.client = null;
    this.targetList = null;
    this._username = username || null;
    this._password = password || null;
    this.defaultListName = defaultListName || null;
  }

  async connect(listName = null) {
    const username = this._username || process.env.ANYLIST_USERNAME;
    const password = this._password || process.env.ANYLIST_PASSWORD;
    const targetListName = listName || this.defaultListName || process.env.ANYLIST_LIST_NAME;

    if (!username || !password) {
      const error = new Error('Missing AnyList credentials. Provide username and password.');
      console.error(error.message);
      throw error;
    }

    if (!targetListName) {
      const error = new Error('No list name provided and no default list configured');
      console.error(error.message);
      throw error;
    }

    // If already connected to the same list, skip reconnection
    if (this.client && this.targetList && this.targetList.name === targetListName) {
      await this._syncLists();
      return true;
    }

    try {
      // Create AnyList client if not already authenticated
      if (!this.client) {
        await this._authenticate(username, password);
      }

      // Find the target list
      console.error(`Looking for list: "${targetListName}"`);
      this.targetList = this.client.getListByName(targetListName);

      if (!this.targetList) {
        const error = new Error(`List "${targetListName}" not found. Available lists: ${this.getAvailableListNames().join(', ')}`);
        console.error(error.message);
        throw error;
      }

      console.error(`Connected to list: "${this.targetList.name}"`);

      return true;

    } catch (error) {
      const wrappedError = new Error(`Failed to connect to AnyList: ${error.message}`);
      console.error(wrappedError.message);
      throw wrappedError;
    }
  }

  /**
   * Rebuild the lists when a newer account download exists than the one they were built from,
   * downloading again if the cached copy is older than the read max age. Between downloads the
   * List objects keep the library's local edits, so nothing this server wrote is lost.
   */
  async _syncLists() {
    if (!this._guard) return;
    await this.client._getUserData(true, READ_MAX_AGE_MS, 'lists');
    if (this._guard.version === this._listsVersion) return;
    const name = this.targetList.name;
    await this.client.getLists(false);
    this._listsVersion = this._guard.version;
    this.targetList = this.client.getListByName(name) || this.targetList;
  }

  /** Recipes from the cached account download, refreshed when older than maxAgeMs. */
  async _recipes(maxAgeMs, reason) {
    if (!this._guard) return this.client.getRecipes();
    await this.client._getUserData(true, maxAgeMs, reason);
    // The library keeps its own recipe array (updated by its saves and deletes); rebuild it only
    // when a newer account download has arrived since it was built.
    if (this._recipesVersion !== this._guard.version) {
      this.client.recipes = null;
      this._recipesVersion = this._guard.version;
    }
    return this.client.getRecipes(false);
  }

  /** Put a saved recipe into the cached download (or take it out), so the next read sees it without downloading. */
  _cacheRecipe(recipe, { remove = false } = {}) {
    const recipeData = this.client?._userData?.recipeDataResponse;
    if (!recipeData) return;
    const recipes = recipeData.recipes || (recipeData.recipes = []);
    const index = recipes.findIndex(r => r.identifier === recipe.identifier);
    if (remove) {
      if (index >= 0) recipes.splice(index, 1);
      return;
    }
    const plain = {
      identifier: recipe.identifier,
      timestamp: recipe.timestamp,
      name: recipe.name,
      note: recipe.note,
      sourceName: recipe.sourceName,
      sourceUrl: recipe.sourceUrl,
      ingredients: (recipe.ingredients || []).map(i => (typeof i.toJSON === 'function' ? i.toJSON() : i)),
      preparationSteps: recipe.preparationSteps,
      photoIds: recipe.photoIds,
      photoUrls: recipe.photoUrls,
      adCampaignId: recipe.adCampaignId,
      scaleFactor: recipe.scaleFactor,
      rating: recipe.rating,
      creationTimestamp: recipe.creationTimestamp,
      nutritionalInfo: recipe.nutritionalInfo,
      cookTime: recipe.cookTime,
      prepTime: recipe.prepTime,
      servings: recipe.servings,
      paprikaIdentifier: recipe.paprikaIdentifier,
    };
    if (index >= 0) recipes[index] = plain;
    else recipes.push(plain);
  }

  /** After a failed or partial write, make the next read download fresh data. */
  _invalidate() {
    this._guard?.invalidate();
  }

  /**
   * Authenticate without selecting a list, e.g. to verify credentials.
   * Throws "Failed to connect to AnyList: ..." on bad credentials.
   */
  async login() {
    const username = this._username || process.env.ANYLIST_USERNAME;
    const password = this._password || process.env.ANYLIST_PASSWORD;

    if (!username || !password) {
      throw new Error('Missing AnyList credentials. Provide username and password.');
    }
    if (this.client) return true;

    try {
      await this._authenticate(username, password);
      return true;
    } catch (error) {
      const wrappedError = new Error(`Failed to connect to AnyList: ${error.message}`);
      console.error(wrappedError.message);
      throw wrappedError;
    }
  }

  async _authenticate(username, password) {
    const client = new AnyList({
      email: username,
      password: password
    });
    const guard = installDownloadGuard(client, { account: username.toLowerCase() });

    // Authenticate. No websocket: the library re-downloads the whole account on every list
    // change pushed over it, and nothing here uses those pushes. Lists refresh from the
    // shared cached download instead (see _syncLists).
    console.error(`Connecting to AnyList as ${username}...`);
    await client.login(false);
    console.error('Successfully authenticated with AnyList');

    try {
      await client.getLists();
    } catch (error) {
      // Don't keep a half-connected client (e.g. after a 429): with no lists loaded, every
      // later call would fail with "List not found" instead of trying again.
      client.teardown?.();
      throw error;
    }
    this.client = client;
    this._guard = guard;
    this._listsVersion = guard.version;
  }

  getAvailableListNames() {
    if (!this.client || !this.client.lists) return [];
    return this.client.lists.map(list => list.name);
  }

  getLists() {
    if (!this.client || !this.client.lists) return [];
    return this.client.lists.map(list => ({
      name: list.name,
      uncheckedCount: list.items ? list.items.filter(item => !item.checked).length : 0
    }));
  }

  // Known limitation: quantity only sticks for NEW items (set via _encode during
  // creation, below). For an existing item we fall back to existingItem.save(),
  // which emits a `set-list-item-quantity` op — that handler does NOT populate
  // quantityPb.rawQuantity, so the AnyList apps render no quantity change even
  // though this server reports success. Fixing it needs a full `update-list-item`
  // op (see Item.assignToCustomCategory), which is unsafe until Item._encode
  // round-trips recipeId / rawIngredient / prices / photoIds. Workaround for
  // callers: delete the item and re-add it with the new quantity.
  async addItem(itemName, quantity = 1, notes = null, category = "other", store = null) {
    if (!this.targetList) {
      const error = new Error('Not connected to any list. Call connect() first.');
      console.error(error.message);
      throw error;
    }

    try {
      // First, check if item already exists
      const existingItem = this.targetList.getItemByName(itemName);

      if (existingItem) {
        // Item exists - check if it's checked (completed)

        if (existingItem.checked) {
          // Uncheck the item to make it active again
          existingItem.checked = false;
          existingItem.quantity = quantity; // Update quantity if needed
          if (notes !== null) {
            existingItem.details = notes;
          }

          console.error(`Unchecked existing item: ${existingItem.name}`);
          existingItem.save();
        } else {

          // Item already exists and is unchecked, no action needed
          console.error(`Item "${itemName}" already exists and is active`);
          existingItem.quantity = quantity;
          if (notes !== null) {
            existingItem.details = notes;
          }
          // Category not used if item already has a category

          existingItem.save();
        }
      } else {
        // Item doesn't exist, create new one
        const itemOptions = { name: itemName };
        if (notes !== null) {
          itemOptions.details = notes;
        }
        if (category !== "other") {
          itemOptions.categoryMatchId = category;
        }
        // Carry the quantity through creation so it lands in quantityPb.rawQuantity
        // (List.addItem encodes the item). Bare "1" is AnyList's default, so skip it.
        const rawQuantity = quantity == null ? "" : String(quantity).trim();
        if (rawQuantity !== "" && rawQuantity !== "1") {
          itemOptions.quantity = rawQuantity;
        }

        const newItem = this.client.createItem(itemOptions);
        await this.targetList.addItem(newItem);

        console.error(`Added new item: ${newItem.name}`);
      }

      if (store) {
        await this.setItemStore(itemName, store);
      }

    } catch (error) {
      const wrappedError = new Error(`Failed to add item "${itemName}": ${error.message}`);
      console.error(wrappedError.message);
      throw wrappedError;
    }
  }

  async deleteItem(itemName) {
    if (!this.targetList) {
      const error = new Error('Not connected to any list. Call connect() first.');
      console.error(error.message);
      throw error;
    }

    try {
      const existingItem = this.targetList.getItemByName(itemName);

      if (!existingItem) {
        const error = new Error(`Item "${itemName}" not found in list, so can't delete it`);
        console.error(error.message);
        throw error;
      }

      await this.targetList.removeItem(existingItem);
      console.error(`Deleted item: ${existingItem.name}`);

    } catch (error) {
      const wrappedError = new Error(`Failed to delete item "${itemName}": ${error.message}`);
      console.error(wrappedError.message);
      throw wrappedError;
    }
  }

  async removeItem(itemName) {
    if (!this.targetList) {
      const error = new Error('Not connected to any list. Call connect() first.');
      console.error(error.message);
      throw error;
    }

    try {
      // Find the item by name
      const existingItem = this.targetList.getItemByName(itemName);

      if (!existingItem) {
        const error = new Error(`Item "${itemName}" not found in list, so can't check it`);
        console.error(error.message);
        throw error;
      }

      // Check the item (mark as completed) instead of deleting
      if (!existingItem.checked) {
        existingItem.checked = true;
        await existingItem.save();
        console.error(`Checked off item: ${existingItem.name}`);
      } else {
        console.error(`Item "${itemName}" is already checked off`);
      }
    } catch (error) {
      const wrappedError = new Error(`Failed to remove item "${itemName}": ${error.message}`);
      console.error(wrappedError.message);
      throw wrappedError;
    }
  }

  async uncheckItem(itemName) {
    if (!this.targetList) {
      const error = new Error('Not connected to any list. Call connect() first.');
      console.error(error.message);
      throw error;
    }

    try {
      const existingItem = this.targetList.getItemByName(itemName);

      if (!existingItem) {
        const error = new Error(`Item "${itemName}" not found in list, so can't uncheck it`);
        console.error(error.message);
        throw error;
      }

      // Uncheck the item (mark as active again). No-op if already unchecked.
      if (existingItem.checked) {
        existingItem.checked = false;
        await existingItem.save();
        console.error(`Unchecked item: ${existingItem.name}`);
      } else {
        console.error(`Item "${itemName}" is already unchecked`);
      }
    } catch (error) {
      const wrappedError = new Error(`Failed to uncheck item "${itemName}": ${error.message}`);
      console.error(wrappedError.message);
      throw wrappedError;
    }
  }

  async getItems(includeChecked = false, includeNotes = false) {
    if (!this.targetList) {
      const error = new Error('Not connected to any list. Call connect() first.');
      console.error(error.message);
      throw error;
    }

    try {
      // Get all items from the list
      const items = this.targetList.items || [];

      // Filter based on checked status
      const filteredItems = includeChecked
        ? items
        : items.filter(item => !item.checked);

      // Map to a clean format
      return filteredItems.map(item => {
        const result = {
          name: item.name,
          quantity: item.quantity ?? null,
          checked: item.checked || false,
          category: item.categoryMatchId || 'other'
        };
        if (includeNotes && item.details) {
          result.note = item.details;
        }
        const store = (this.targetList.stores || []).find(s => s.identifier === item.storeIds[0]);
        result.store = store ? store.name : null;
        
        return result;
      });
    } catch (error) {
      const wrappedError = new Error(`Failed to get items: ${error.message}`);
      console.error(wrappedError.message);
      throw wrappedError;
    }
  }

  _buildCategoryMap() {
    const categoryMap = {};
    try {
      // Access the raw user data from the client to get category groups
      const userData = this.client._userData;
      if (userData && userData.shoppingListsResponse && userData.shoppingListsResponse.categoryGroupResponses) {
        for (const groupResponse of userData.shoppingListsResponse.categoryGroupResponses) {
          if (groupResponse.categoryGroup && groupResponse.categoryGroup.categories) {
            for (const category of groupResponse.categoryGroup.categories) {
              if (category.identifier && category.name) {
                categoryMap[category.identifier] = category.name;
              }
            }
          }
        }
      }
    } catch (error) {
      console.error(`Failed to build category map: ${error.message}`);
    }
    return categoryMap;
  }

  // ===== STORES =====

  getStores() {
    if (!this.targetList) {
      throw new Error('Not connected to any list. Call connect() first.');
    }
    return this.targetList.stores || [];
  }

  async setItemStore(itemName, storeName) {
    if (!this.targetList) {
      throw new Error('Not connected to any list. Call connect() first.');
    }
    const item = this.targetList.getItemByName(itemName);
    if (!item) {
      throw new Error(`Item "${itemName}" not found in list`);
    }
    let storeIds = [];
    if (storeName) {
      const store = this.targetList.findStoreByName(storeName);
      if (!store) {
        const available = (this.targetList.stores || []).map(s => s.name).join(', ') || 'none';
        throw new Error(`Store "${storeName}" not found. Available stores: ${available}`);
      }
      storeIds = [store.identifier];
    }
    await item.setStores(storeIds);
  }

  async createStore(storeName) {
    if (!this.targetList) {
      throw new Error('Not connected to any list. Call connect() first.');
    }
    try {
      const store = await this.targetList.createStore(storeName);
      console.error(`Created store: ${store.name}`);
      return store;
    } catch (error) {
      throw new Error(`Failed to create store "${storeName}": ${error.message}`);
    }
  }

  async deleteStore(storeName) {
    if (!this.targetList) {
      throw new Error('Not connected to any list. Call connect() first.');
    }
    const store = this.targetList.findStoreByName(storeName);
    if (!store) {
      throw new Error(`Store "${storeName}" not found`);
    }
    try {
      await this.targetList.deleteStore(store.identifier);
      console.error(`Deleted store: ${storeName}`);
    } catch (error) {
      throw new Error(`Failed to delete store "${storeName}": ${error.message}`);
    }
  }

  // ===== RECIPES =====

  async getRecipes(searchQuery = null) {
    if (!this.client) {
      throw new Error('Not connected. Call connect() first.');
    }
    try {
      const recipes = await this._recipes(READ_MAX_AGE_MS, 'recipes.list');
      let results = recipes.map(r => ({
        identifier: r.identifier,
        name: r.name,
        note: r.note || null,
        sourceName: r.sourceName || null,
        sourceUrl: r.sourceUrl || null,
        rating: r.rating || null,
        prepTime: r.prepTime || null,
        cookTime: r.cookTime || null,
        servings: r.servings || null,
        ingredientCount: r.ingredients ? r.ingredients.length : 0,
        stepCount: r.preparationSteps ? r.preparationSteps.length : 0,
      }));
      if (searchQuery) {
        const q = searchQuery.toLowerCase();
        results = results.filter(r => r.name && r.name.toLowerCase().includes(q));
      }
      return results;
    } catch (error) {
      throw new Error(`Failed to get recipes: ${error.message}`);
    }
  }

  async getRecipeDetails(recipeName) {
    if (!this.client) {
      throw new Error('Not connected. Call connect() first.');
    }
    try {
      const recipes = await this._recipes(READ_MAX_AGE_MS, 'recipes.get');
      const recipe = recipes.find(r => r.name && r.name.toLowerCase() === recipeName.toLowerCase());
      if (!recipe) {
        throw new Error(`Recipe "${recipeName}" not found`);
      }
      return {
        identifier: recipe.identifier,
        name: recipe.name,
        note: recipe.note || null,
        sourceName: recipe.sourceName || null,
        sourceUrl: recipe.sourceUrl || null,
        rating: recipe.rating || null,
        prepTime: recipe.prepTime || null,
        cookTime: recipe.cookTime || null,
        servings: recipe.servings || null,
        nutritionalInfo: recipe.nutritionalInfo || null,
        createdAt: recipe.creationTimestamp
          ? new Date(recipe.creationTimestamp * 1000).toISOString()
          : (recipe.timestamp ? new Date(recipe.timestamp * 1000).toISOString() : null),
        ingredients: recipe.ingredients ? recipe.ingredients.map(i => ({
          rawIngredient: i.rawIngredient || null,
          name: i.name || null,
          quantity: i.quantity || null,
          note: i.note || null,
          isHeading: Boolean(i.isHeading),
        })) : [],
        photoUrls: recipe.photoUrls || [],
        photoIds: recipe.photoIds || [],
        preparationSteps: recipe.preparationSteps || [],
      };
    } catch (error) {
      throw new Error(`Failed to get recipe details: ${error.message}`);
    }
  }

  async importRecipeFromUrl(url) {
    if (!this.client) {
      throw new Error('Not connected. Call connect() first.');
    }

    // Try AnyList's native web import first
    let nativeError = null;
    try {
      const result = await this.client.client.post('data/recipes/web-import?url=' + encodeURIComponent(url));
      const decoded = this.client.protobuf.PBRecipeWebImportResponse.decode(result.body);

      if (decoded.statusCode === 0 && decoded.recipe) {
        // Native import succeeded
        const recipe = await this.client.createRecipe({
          name: decoded.recipe.name,
          note: decoded.recipe.note || null,
          sourceName: decoded.recipe.sourceName || null,
          sourceUrl: decoded.recipe.sourceUrl || url,
          prepTime: decoded.recipe.prepTime || null,
          cookTime: decoded.recipe.cookTime || null,
          servings: decoded.recipe.servings || null,
          nutritionalInfo: decoded.recipe.nutritionalInfo || null,
          rating: decoded.recipe.rating || null,
          ingredients: decoded.recipe.ingredients || [],
          preparationSteps: decoded.recipe.preparationSteps || [],
          photoIds: decoded.recipe.photoIds || [],
          photoUrls: decoded.recipe.photoUrls || [],
        });
        recipe.isNewRecipeFromWebImport = true;
        recipe.creationTimestamp = Date.now() / 1000;
        await recipe.save();
        this._cacheRecipe(recipe);
        console.error(`Imported recipe from URL (native): ${recipe.name}`);

        return {
          name: recipe.name,
          identifier: recipe.identifier,
          ingredientCount: decoded.recipe.ingredients?.length || 0,
          stepCount: decoded.recipe.preparationSteps?.length || 0,
          source: decoded.recipe.sourceName || null,
          sourceUrl: decoded.recipe.sourceUrl || url,
          isPremiumUser: decoded.isPremiumUser,
          freeImportsRemaining: decoded.freeRecipeImportsRemainingCount,
          method: 'native',
        };
      }
      nativeError = decoded.siteSpecificHelpText || 'Native import returned no recipe';
    } catch (error) {
      nativeError = error.message;
    }

    // Fallback: use normalizer
    console.error(`Native import failed (${nativeError}), trying normalizer fallback...`);
    try {
      const normalized = await normalizeRecipe({ url });
      const created = await this.createRecipe({
        name: normalized.name,
        ingredients: normalized.ingredients,
        preparationSteps: normalized.preparationSteps,
        note: normalized.note,
        sourceName: normalized.sourceName,
        sourceUrl: normalized.sourceUrl || url,
        prepTime: normalized.prepTime,
        cookTime: normalized.cookTime,
        servings: normalized.servings,
      });
      console.error(`Imported recipe from URL (normalizer fallback): ${created.name}`);

      return {
        name: created.name,
        identifier: created.identifier,
        ingredientCount: normalized.ingredients.length,
        stepCount: normalized.preparationSteps.length,
        source: normalized.sourceName || null,
        sourceUrl: normalized.sourceUrl || url,
        method: 'normalizer',
      };
    } catch (fallbackError) {
      throw new Error(`Failed to import recipe from URL: native import failed (${nativeError}), normalizer also failed (${fallbackError.message})`);
    }
  }

  async createRecipe({ name, ingredients = [], preparationSteps = [], note = null, sourceName = null, sourceUrl = null, prepTime = null, cookTime = null, servings = null, photoIds = [], photoUrls = [], nutritionalInfo = null }) {
    if (!this.client) {
      throw new Error('Not connected. Call connect() first.');
    }
    try {
      const nowSecs = Date.now() / 1000;
      const recipeObj = { name, creationTimestamp: nowSecs };
      if (note) recipeObj.note = note;
      if (sourceName) recipeObj.sourceName = sourceName;
      if (sourceUrl) recipeObj.sourceUrl = sourceUrl;
      if (prepTime) recipeObj.prepTime = prepTime;
      if (cookTime) recipeObj.cookTime = cookTime;
      if (servings) recipeObj.servings = servings;
      if (photoIds.length > 0) recipeObj.photoIds = photoIds;
      if (photoUrls.length > 0) recipeObj.photoUrls = photoUrls;
      if (nutritionalInfo) recipeObj.nutritionalInfo = nutritionalInfo;
      if (preparationSteps.length > 0) recipeObj.preparationSteps = preparationSteps;
      if (ingredients.length > 0) {
        recipeObj.ingredients = ingredients.map(i => ({
          rawIngredient: typeof i === 'string' ? i : i.rawIngredient || `${i.quantity || ''} ${i.name || ''}`.trim(),
          name: typeof i === 'string' ? i : (i.name || i.rawIngredient || null),
          quantity: typeof i === 'string' ? null : i.quantity || null,
          note: typeof i === 'string' ? null : i.note || null,
          isHeading: typeof i === 'string' ? false : Boolean(i.isHeading),
        }));
      }
      const recipe = await this.client.createRecipe(recipeObj);
      await recipe.save();
      this._cacheRecipe(recipe);
      console.error(`Created recipe: ${recipe.name}`);
      return { identifier: recipe.identifier, name: recipe.name };
    } catch (error) {
      this._invalidate();
      throw new Error(`Failed to create recipe: ${error.message}`);
    }
  }

  /**
   * Download an image and store it in AnyList's own photo storage, so the
   * recipe keeps its photo even if the source link later breaks. Endpoint and
   * form fields follow anylist_rs: POST data/photos/upload with `filename`
   * ("<photoId>.jpg") and the image bytes in `photo`.
   *
   * @param {string} url - image URL to download
   * @returns {Promise<string>} the new photo id, for a recipe's photoIds
   */
  async uploadPhotoFromUrl(url) {
    if (!this.client) {
      throw new Error('Not connected. Call connect() first.');
    }
    // Browser-like User-Agent: many recipe-site CDNs refuse Node's default.
    const response = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15' },
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) {
      throw new Error(`image download failed (HTTP ${response.status})`);
    }
    const contentType = response.headers.get('content-type') || '';
    if (!contentType.startsWith('image/')) {
      throw new Error(`URL is not an image (content type "${contentType || 'unknown'}")`);
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    const photoId = uuid();
    const filename = `${photoId}.jpg`;
    const form = new FormData();
    form.append('filename', filename);
    form.append('photo', bytes, { filename, contentType });
    await this.client.client.post('data/photos/upload', { body: form });
    console.error(`Uploaded photo ${photoId} (${bytes.length} bytes) from ${url}`);
    return photoId;
  }

  /**
   * Partially update an existing recipe in place.
   *
   * Only the fields present in `fields` are changed; every other field
   * (identifier, note, photos, rating, timestamps, and any field not passed)
   * is carried over from the existing recipe. This is a real in-place update
   * (`save-recipe` on the same identifier), NOT a delete + recreate, so recipe
   * collection membership and meal-plan links that reference the recipe id
   * survive untouched.
   *
   * `ingredients` and `preparationSteps`, when provided, REPLACE the existing
   * array wholesale — they are not merged item-by-item.
   *
   * @param {string} recipeName - name identifying the recipe to update
   * @param {object} fields - subset of { name, note, sourceName, sourceUrl,
   *   prepTime, cookTime, servings, ingredients, preparationSteps }; keys with an
   *   `undefined` value are ignored. `name` renames the recipe in place.
   */
  async updateRecipe(recipeName, fields = {}) {
    if (!this.client) {
      throw new Error('Not connected. Call connect() first.');
    }
    try {
      const recipes = await this._recipes(WRITE_MAX_AGE_MS, 'recipes.update');
      const matches = recipes.filter(r => r.name && r.name.toLowerCase() === recipeName.toLowerCase());
      if (matches.length === 0) {
        throw new Error(`Recipe "${recipeName}" not found`);
      }
      if (matches.length > 1) {
        throw new Error(`Multiple recipes named "${recipeName}" (${matches.length}) exist. Rename or remove the duplicates so the target is unambiguous, then try again.`);
      }
      const existing = matches[0];
      if (fields.name !== undefined && recipes.some(r => r !== existing && r.name && r.name.toLowerCase() === fields.name.toLowerCase())) {
        throw new Error(`Cannot rename to "${fields.name}": a recipe with that name already exists.`);
      }

      // Start from every existing field so nothing is lost on save, then
      // override only the provided fields. Existing ingredients are serialized
      // via toJSON() to preserve their identifiers and headings.
      const merged = {
        identifier: existing.identifier,
        name: existing.name,
        note: existing.note,
        sourceName: existing.sourceName,
        sourceUrl: existing.sourceUrl,
        prepTime: existing.prepTime,
        cookTime: existing.cookTime,
        servings: existing.servings,
        rating: existing.rating,
        nutritionalInfo: existing.nutritionalInfo,
        scaleFactor: existing.scaleFactor,
        paprikaIdentifier: existing.paprikaIdentifier,
        creationTimestamp: existing.creationTimestamp,
        photoIds: existing.photoIds,
        photoUrls: existing.photoUrls,
        preparationSteps: existing.preparationSteps,
        ingredients: existing.ingredients.map(i => i.toJSON()),
      };

      for (const key of ['name', 'note', 'sourceName', 'sourceUrl', 'prepTime', 'cookTime', 'servings', 'preparationSteps', 'photoIds', 'photoUrls', 'nutritionalInfo']) {
        if (fields[key] !== undefined) merged[key] = fields[key];
      }
      if (fields.ingredients !== undefined) {
        merged.ingredients = fields.ingredients.map(i => ({
          rawIngredient: typeof i === 'string' ? i : i.rawIngredient || `${i.quantity || ''} ${i.name || ''}`.trim(),
          name: typeof i === 'string' ? i : (i.name || i.rawIngredient || null),
          quantity: typeof i === 'string' ? null : i.quantity || null,
          note: typeof i === 'string' ? null : i.note || null,
          isHeading: typeof i === 'string' ? false : Boolean(i.isHeading),
        }));
      }

      const recipe = await this.client.createRecipe(merged);
      await recipe.save();
      this._cacheRecipe(recipe);
      console.error(`Updated recipe: ${recipe.name}`);
      return { identifier: recipe.identifier, name: recipe.name };
    } catch (error) {
      this._invalidate();
      throw new Error(`Failed to update recipe: ${error.message}`);
    }
  }

  async deleteRecipe(recipeName) {
    if (!this.client) {
      throw new Error('Not connected. Call connect() first.');
    }
    try {
      const recipes = await this._recipes(WRITE_MAX_AGE_MS, 'recipes.delete');
      const recipe = recipes.find(r => r.name && r.name.toLowerCase() === recipeName.toLowerCase());
      if (!recipe) {
        throw new Error(`Recipe "${recipeName}" not found`);
      }
      await recipe.delete();
      this._cacheRecipe(recipe, { remove: true });
      console.error(`Deleted recipe: ${recipe.name}`);
    } catch (error) {
      this._invalidate();
      throw new Error(`Failed to delete recipe: ${error.message}`);
    }
  }

  // ===== MEAL PLANNING =====

  async getMealPlanEvents() {
    if (!this.client) {
      throw new Error('Not connected. Call connect() first.');
    }
    try {
      // Re-derive from the shared download, which is re-fetched when older than the write max age.
      const events = await this.client.getMealPlanningCalendarEvents(true);
      return events.map(e => ({
        identifier: e.identifier,
        date: e.date instanceof Date ? e.date.toISOString().slice(0, 10) : String(e.date),
        title: e.title || null,
        details: e.details || null,
        labelName: e.label ? e.label.name : null,
        labelColor: e.label ? e.label.hexColor : null,
        recipeName: e.recipe ? e.recipe.name : null,
        recipeId: e.recipeId || null,
      }));
    } catch (error) {
      throw new Error(`Failed to get meal plan events: ${error.message}`);
    }
  }

  async getMealPlanLabels() {
    if (!this.client) {
      throw new Error('Not connected. Call connect() first.');
    }
    try {
      // Re-derive from the shared download, as in getMealPlanEvents().
      await this.client.getMealPlanningCalendarEvents(true);
      return (this.client.mealPlanningCalendarEventLabels || []).map(l => ({
        identifier: l.identifier,
        name: l.name,
        hexColor: l.hexColor,
        sortIndex: l.sortIndex,
      }));
    } catch (error) {
      throw new Error(`Failed to get meal plan labels: ${error.message}`);
    }
  }

  async createMealPlanEvent({ date, title = null, recipeId = null, labelId = null, details = null }) {
    if (!this.client) {
      throw new Error('Not connected. Call connect() first.');
    }
    try {
      const eventObj = { date: new Date(`${date}T12:00:00`) };
      if (title) eventObj.title = title;
      if (recipeId) eventObj.recipeId = recipeId;
      if (labelId) eventObj.labelId = labelId;
      if (details) eventObj.details = details;
      const event = await this.client.createEvent(eventObj);
      await event.save();
      this._invalidate(); // the new event isn't in the cached download
      console.error(`Created meal plan event for ${date}`);
      return { identifier: event.identifier, date: date };
    } catch (error) {
      throw new Error(`Failed to create meal plan event: ${error.message}`);
    }
  }

  async deleteMealPlanEvent(eventId) {
    if (!this.client) {
      throw new Error('Not connected. Call connect() first.');
    }
    try {
      const events = await this.client.getMealPlanningCalendarEvents(true);
      const event = events.find(e => e.identifier === eventId);
      if (!event) {
        throw new Error(`Meal plan event "${eventId}" not found`);
      }
      await event.delete();
      this._invalidate();
      console.error(`Deleted meal plan event: ${eventId}`);
    } catch (error) {
      throw new Error(`Failed to delete meal plan event: ${error.message}`);
    }
  }

  // ===== FAVORITES & RECENTS =====

  async getFavoriteItems(listName) {
    if (!this.client) {
      throw new Error('Not connected. Call connect() first.');
    }
    try {
      await this.connect(listName);
      const favList = this.client.getFavoriteItemsByListId(this.targetList.identifier);
      if (!favList || !favList.items) {
        return [];
      }
      return favList.items.map(i => ({
        name: i.name,
        details: i.details || null,
      }));
    } catch (error) {
      throw new Error(`Failed to get favorite items: ${error.message}`);
    }
  }

  async getRecentItems(listName) {
    if (!this.client) {
      throw new Error('Not connected. Call connect() first.');
    }
    try {
      await this.connect(listName);
      const items = this.client.getRecentItemsByListId(this.targetList.identifier);
      if (!items) {
        return [];
      }
      return items.map(i => ({
        name: i.name,
        details: i.details || null,
      }));
    } catch (error) {
      throw new Error(`Failed to get recent items: ${error.message}`);
    }
  }

  // ===== RECIPE COLLECTIONS =====

  async getRecipeCollections() {
    if (!this.client) {
      throw new Error('Not connected. Call connect() first.');
    }
    try {
      const userData = await this.client._getUserData(true, READ_MAX_AGE_MS, 'collections.list');
      const collections = userData.recipeDataResponse.recipeCollections || [];
      const recipes = await this._recipes(READ_MAX_AGE_MS, 'collections.list'); // same download
      return collections.map(c => ({
        identifier: c.identifier,
        name: c.name,
        recipeCount: c.recipeIds ? c.recipeIds.length : 0,
        recipeNames: (c.recipeIds || []).map(id => {
          const r = recipes.find(r => r.identifier === id);
          return r ? r.name : id;
        }),
      }));
    } catch (error) {
      throw new Error(`Failed to get recipe collections: ${error.message}`);
    }
  }

  async createRecipeCollection(name, recipeNames = []) {
    if (!this.client) {
      throw new Error('Not connected. Call connect() first.');
    }
    try {
      const recipeIds = [];
      // Always load recipes: it also sets the recipeDataId the new collection needs.
      const recipes = await this._recipes(READ_MAX_AGE_MS, 'collections.create');
      if (recipeNames.length > 0) {
        for (const rName of recipeNames) {
          const r = recipes.find(r => r.name && r.name.toLowerCase() === rName.toLowerCase());
          if (r) recipeIds.push(r.identifier);
        }
      }
      const collection = await this.client.createRecipeCollection({ name, recipeIds });
      await collection.save();
      const recipeData = this.client._userData?.recipeDataResponse;
      if (recipeData) {
        (recipeData.recipeCollections || (recipeData.recipeCollections = [])).push({
          identifier: collection.identifier,
          timestamp: collection.timestamp,
          name: collection.name,
          recipeIds: [...collection.recipeIds],
          collectionSettings: collection.collectionSettings,
        });
      }
      console.error(`Created recipe collection: ${name}`);
      return { identifier: collection.identifier, name: collection.name };
    } catch (error) {
      this._invalidate();
      throw new Error(`Failed to create recipe collection: ${error.message}`);
    }
  }

  /**
   * Add recipes to, or remove them from, an existing collection.
   *
   * AnyList's web app sends one operation per recipe, with the collection's
   * recipeIds narrowed to that recipe. The server adds or removes exactly the
   * IDs it receives, so sending the full list on a remove would remove every
   * recipe in the collection. The anylist library's RecipeCollection.addRecipe
   * and removeRecipe send the full list, so they are not used here.
   *
   * @param {'add'|'remove'} mode
   * @param {string} collectionName
   * @param {string[]} recipeNames
   * @returns {Promise<{name: string, changed: string[], unchanged: string[], notFound: string[]}>}
   *   changed: recipes added (or removed); unchanged: already in (or not in) the collection
   */
  async _changeRecipeCollection(mode, collectionName, recipeNames) {
    if (!this.client) {
      throw new Error('Not connected. Call connect() first.');
    }
    const verb = mode === 'add' ? 'add recipes to' : 'remove recipes from';
    try {
      const userData = await this.client._getUserData(true, WRITE_MAX_AGE_MS, `collections.${mode}`);
      const recipeData = userData.recipeDataResponse;
      const raw = (recipeData.recipeCollections || []).find(c => c.name && c.name.toLowerCase() === collectionName.toLowerCase());
      if (!raw) throw new Error(`Recipe collection "${collectionName}" not found`);

      const inCollection = new Set(raw.recipeIds || []);
      const recipes = recipeData.recipes || [];
      const changed = [];
      const unchanged = [];
      const notFound = [];
      const ids = [];
      for (const rName of recipeNames) {
        const r = recipes.find(r => r.name && r.name.toLowerCase() === rName.toLowerCase());
        if (!r) { notFound.push(rName); continue; }
        const isIn = inCollection.has(r.identifier);
        if ((mode === 'add') === isIn || ids.includes(r.identifier)) { unchanged.push(r.name); continue; }
        ids.push(r.identifier);
        changed.push(r.name);
      }

      if (ids.length > 0) {
        const pb = this.client.protobuf;
        const handlerId = mode === 'add' ? 'add-recipes-to-collection' : 'remove-recipes-from-collection';
        const operations = ids.map(id => {
          const op = new pb.PBRecipeOperation();
          op.setMetadata({ operationId: uuid(), handlerId, userId: this.client.uid });
          op.setRecipeDataId(recipeData.recipeDataId);
          op.setRecipeCollection(new pb.PBRecipeCollection({
            identifier: raw.identifier,
            timestamp: raw.timestamp,
            name: raw.name,
            recipeIds: [id],
            collectionSettings: raw.collectionSettings,
          }));
          return op;
        });
        const ops = new pb.PBRecipeOperationList();
        ops.setOperations(operations);
        const form = new FormData();
        form.append('operations', ops.toBuffer());
        await this.client.client.post('data/user-recipe-data/update', { body: form });
        raw.recipeIds = mode === 'add'
          ? [...(raw.recipeIds || []), ...ids]
          : (raw.recipeIds || []).filter(id => !ids.includes(id));
        console.error(`${mode === 'add' ? 'Added' : 'Removed'} ${ids.length} recipe(s) ${mode === 'add' ? 'to' : 'from'} collection: ${raw.name}`);
      }
      return { name: raw.name, changed, unchanged, notFound };
    } catch (error) {
      this._invalidate();
      throw new Error(`Failed to ${verb} collection: ${error.message}`);
    }
  }

  /**
   * Add recipes to several existing collections with one account download and one request.
   * @param {Object<string, string[]>} plan collection name → recipe names
   * @returns {Promise<{added: Object<string, string[]>, missingCollections: string[], notFound: string[]}>}
   */
  async addRecipesToCollections(plan) {
    if (!this.client) {
      throw new Error('Not connected. Call connect() first.');
    }
    try {
      const userData = await this.client._getUserData(true, WRITE_MAX_AGE_MS, 'collections.add_many');
      const recipeData = userData.recipeDataResponse;
      const recipes = recipeData.recipes || [];
      const pb = this.client.protobuf;
      const opsByCollection = {};
      const membership = new Map(); // raw collection → its recipe IDs after the adds
      const added = {};
      const missingCollections = [];
      const notFound = new Set();
      for (const [collectionName, recipeNames] of Object.entries(plan)) {
        const raw = (recipeData.recipeCollections || []).find(c => c.name && c.name.toLowerCase() === collectionName.toLowerCase());
        if (!raw) { missingCollections.push(collectionName); continue; }
        const inCollection = membership.get(raw) || new Set(raw.recipeIds || []);
        membership.set(raw, inCollection);
        for (const rName of recipeNames) {
          const r = recipes.find(r => r.name && r.name.toLowerCase() === rName.toLowerCase());
          if (!r) { notFound.add(rName); continue; }
          if (inCollection.has(r.identifier)) continue;
          inCollection.add(r.identifier);
          const op = new pb.PBRecipeOperation();
          op.setMetadata({ operationId: uuid(), handlerId: 'add-recipes-to-collection', userId: this.client.uid });
          op.setRecipeDataId(recipeData.recipeDataId);
          op.setRecipeCollection(new pb.PBRecipeCollection({
            identifier: raw.identifier,
            timestamp: raw.timestamp,
            name: raw.name,
            recipeIds: [r.identifier],
            collectionSettings: raw.collectionSettings,
          }));
          (opsByCollection[raw.name] ||= []).push(op);
          (added[raw.name] ||= []).push(r.name);
        }
      }
      // AnyList applied only part of one large request across many collections (2026-11-28), so
      // send one request per collection, at most 25 operations each, a second apart.
      let first = true;
      for (const [name, operations] of Object.entries(opsByCollection)) {
        for (let i = 0; i < operations.length; i += 25) {
          if (!first) await new Promise(r => setTimeout(r, 1000));
          first = false;
          const ops = new pb.PBRecipeOperationList();
          ops.setOperations(operations.slice(i, i + 25));
          const form = new FormData();
          form.append('operations', ops.toBuffer());
          await this.client.client.post('data/user-recipe-data/update', { body: form });
        }
        console.error(`Added ${operations.length} recipe(s) to collection: ${name}`);
      }
      for (const [raw, ids] of membership) raw.recipeIds = [...ids];
      return { added, missingCollections, notFound: [...notFound] };
    } catch (error) {
      this._invalidate();
      throw new Error(`Failed to add recipes to collections: ${error.message}`);
    }
  }

  async addRecipesToCollection(collectionName, recipeNames) {
    return this._changeRecipeCollection('add', collectionName, recipeNames);
  }

  async removeRecipesFromCollection(collectionName, recipeNames) {
    return this._changeRecipeCollection('remove', collectionName, recipeNames);
  }

  async deleteRecipeCollection(name) {
    if (!this.client) {
      throw new Error('Not connected. Call connect() first.');
    }
    try {
      const userData = await this.client._getUserData(true, WRITE_MAX_AGE_MS, 'collections.delete');
      const collections = userData.recipeDataResponse.recipeCollections || [];
      const raw = collections.find(c => c.name && c.name.toLowerCase() === name.toLowerCase());
      if (!raw) throw new Error(`Recipe collection "${name}" not found`);
      const collection = await this.client.createRecipeCollection(raw);
      await collection.delete();
      collections.splice(collections.indexOf(raw), 1);
      console.error(`Deleted recipe collection: ${name}`);
    } catch (error) {
      this._invalidate();
      throw new Error(`Failed to delete recipe collection: ${error.message}`);
    }
  }

  async disconnect() {
    if (this.client) {
      try {
        await this.client.teardown();
        console.error('Disconnected from AnyList');
      } catch (error) {
        const wrappedError = new Error(`Error during disconnect: ${error.message}`);
        console.error(wrappedError.message);
        throw wrappedError;
      }
    }
    this.client = null;
    this.targetList = null;
  }
}

export default AnyListClient;
