import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import AnyListClient from '../src/anylist-client.js';
import { installDownloadGuard, AnyListPausedError } from '../src/anylist-download-guard.js';

// These tests count full-account downloads (data/user-data/get) for typical agent work, using
// the real anylist library with its HTTP client replaced by a fake.
const require = createRequire(new URL('../anylist-js/lib/index.js', import.meta.url));
const AnyList = require('./index.js');

const MIN = 60 * 1000;
let accountSeq = 0;

function makeAccount() {
  return {
    recipes: [
      { identifier: 'r-soup', name: 'Soup', note: 'Old note', sourceName: 'Mom', photoIds: ['p1'], ingredients: [{ identifier: 'i1', name: 'salt', rawIngredient: '1 tsp salt', quantity: '1 tsp' }], preparationSteps: ['Boil'] },
      { identifier: 'r-pasta', name: 'Pasta', ingredients: [{ identifier: 'h1', name: 'Sauce', rawIngredient: 'Sauce', isHeading: true }, { identifier: 'i2', name: 'tomatoes', rawIngredient: '2 tomatoes', quantity: '2' }], preparationSteps: [] },
    ],
    collections: [{ identifier: 'c-1', name: 'Weeknight', timestamp: 1, recipeIds: ['r-pasta'] }],
    items: [],
  };
}

function setup({ hourlyCap = 20, failWith = null } = {}) {
  const account = makeAccount();
  const clock = { t: 1_000_000_000_000 };
  const logs = [];
  const posts = [];
  const anylist = new AnyList({ email: 'x@example.com', password: 'pw' });
  const pb = anylist.protobuf;
  anylist.uid = 'user-1';
  anylist.client = {
    post: async (path) => {
      posts.push(path);
      const failure = failWith?.();
      if (failure) throw failure;
      if (path === 'data/user-data/get') {
        const body = new pb.PBUserDataResponse({
          recipeDataResponse: { recipeDataId: 'data-1', recipes: account.recipes, recipeCollections: account.collections },
          shoppingListsResponse: { newLists: [{ identifier: 'l-1', name: 'Groceries', items: account.items }] },
          starterListsResponse: { recentItemListsResponse: { listResponses: [] }, favoriteItemListsResponse: { listResponses: [] } },
          mealPlanningCalendarResponse: { calendarId: 'cal-1' },
        }).toBuffer();
        return { body };
      }
      return { body: Buffer.alloc(0) };
    },
  };
  const guard = installDownloadGuard(anylist, { account: `acct-${++accountSeq}`, now: () => clock.t, log: (m) => logs.push(m), hourlyCap });
  const client = new AnyListClient({ username: 'x@example.com', password: 'pw', defaultListName: 'Groceries' });
  client.client = anylist;
  client._guard = guard;
  const downloads = () => posts.filter(p => p === 'data/user-data/get').length;
  return { client, anylist, guard, clock, logs, posts, account, downloads };
}

async function connect(env) {
  await env.anylist.getLists();
  env.client._listsVersion = env.guard.version;
  env.client.targetList = env.anylist.getListByName('Groceries');
}

describe('AnyList download guard', () => {
  let env;
  beforeEach(async () => {
    env = setup();
    await connect(env);
  });

  it('serves a bulk recipe session from one download, and reads see its own writes', async () => {
    const { client, clock, downloads } = env;
    await client.connect(); // same list: no reconnect
    assert.equal((await client.getRecipes()).length, 2);
    for (let n = 1; n <= 5; n++) {
      clock.t += 30 * 1000; // the fake server keeps no writes, so stay inside the 3-minute write age
      await client.connect();
      await client.createRecipe({ name: `New ${n}`, ingredients: [{ name: 'flour', quantity: '2 cups', note: 'sifted' }], preparationSteps: ['Mix'] });
    }
    const created = await client.getRecipeDetails('New 3');
    assert.equal(created.ingredients[0].note, 'sifted');
    assert.deepEqual(created.preparationSteps, ['Mix']);

    await client.updateRecipe('Soup', { note: 'New note' });
    const soup = await client.getRecipeDetails('soup');
    assert.equal(soup.note, 'New note');
    assert.equal(soup.sourceName, 'Mom', 'fields not passed are kept');
    assert.deepEqual(soup.photoIds, ['p1']);
    assert.equal(soup.ingredients[0].rawIngredient, '1 tsp salt');

    const added = await client.addRecipesToCollection('Weeknight', ['New 1', 'New 2']);
    assert.deepEqual(added.changed, ['New 1', 'New 2']);
    const again = await client.addRecipesToCollection('Weeknight', ['New 1']);
    assert.deepEqual(again.unchanged, ['New 1'], 'collection membership is updated in the cache');

    await client.deleteRecipe('New 5');
    assert.equal((await client.getRecipes()).length, 6);
    assert.equal(downloads(), 1, 'the initial connect download serves every call');
  });

  it('reads headings back, and ingredient edits show without a download', async () => {
    const { client, downloads } = env;
    const pasta = await client.getRecipeDetails('Pasta');
    assert.equal(pasta.ingredients[0].isHeading, true);
    assert.equal(pasta.ingredients[1].isHeading, false);
    const result = await client.editIngredients([{ recipe: 'Pasta', line: 2, currentName: 'tomatoes', note: 'crushed' }]);
    assert.equal(result[0].outcome, 'updated');
    assert.equal((await client.getRecipeDetails('Pasta')).ingredients[1].note, 'crushed');
    assert.equal((await client.listIngredients({ search: 'tomatoes' }))[0].note, 'crushed');
    assert.equal(downloads(), 1);
  });

  it('reads the shopping list within a minute, and downloads only after a failed list operation', async () => {
    const { client, clock, account, downloads } = env;
    account.items.push({ identifier: 'it-1', name: 'Milk', listId: 'l-1' });
    clock.t += 30 * 1000;
    assert.equal((await client.getItems()).length, 0, 'a 30-second-old copy is fresh enough');
    clock.t += 40 * 1000;
    assert.equal((await client.getItems()).length, 1);
    assert.equal(downloads(), 2);
    await client._postListOps([]);
    await client.getItems();
    assert.equal(downloads(), 2, 'a successful list operation keeps the cache');
    const post = env.anylist.client.post;
    env.anylist.client.post = async () => { throw new Error('boom'); };
    await assert.rejects(client._postListOps([]), /boom/);
    env.anylist.client.post = post;
    await client.getItems();
    assert.equal(downloads(), 3, 'a failed one makes the next read download');
  });

  it('sets recipeDataId from every download, so a save never goes out without it', async () => {
    const fresh = setup();
    assert.equal(fresh.anylist.recipeDataId, null);
    await fresh.anylist.getMealPlanningCalendarEvents(true);
    assert.equal(fresh.anylist.recipeDataId, 'data-1');
  });

  it('refuses to create or import a second recipe with an existing name', async () => {
    const { client } = env;
    await assert.rejects(client.createRecipe({ name: 'SOUP' }), /already exists/);
    env.anylist.client.post = async (path) => {
      if (path.startsWith('data/recipes/web-import')) {
        return { body: new env.anylist.protobuf.PBRecipeWebImportResponse({ statusCode: 0, recipe: { identifier: 'web-1', name: 'Pasta' } }).toBuffer() };
      }
      throw new Error('unexpected ' + path);
    };
    await assert.rejects(client.importRecipeFromUrl('https://example.com/pasta'), /Recipe "Pasta" already exists/);
  });

  it('downloads again once the cache is older than the max age', async () => {
    const { client, clock, downloads } = env;
    clock.t += 4 * MIN;
    await client.getRecipeDetails('Soup'); // reads accept 5 minutes
    assert.equal(downloads(), 1);
    await client.updateRecipe('Soup', { note: 'x' }); // writes accept 3 minutes
    assert.equal(downloads(), 2);
    clock.t += 6 * MIN;
    await client.getRecipes();
    assert.equal(downloads(), 3);
  });

  it('shares one download between calls made at the same time', async () => {
    const { client, clock, downloads } = env;
    clock.t += 10 * MIN;
    await Promise.all([client.getRecipes(), client.getRecipeDetails('Soup'), client.getRecipeCollections()]);
    assert.equal(downloads(), 2);
  });

  it('rebuilds the shopping list after a newer download', async () => {
    const { client, clock, account } = env;
    account.items.push({ identifier: 'it-1', name: 'Milk', listId: 'l-1' });
    await client.connect();
    assert.equal(client.targetList.items.length, 0, 'still within the cache age');
    clock.t += 6 * MIN;
    await client.connect();
    assert.equal(client.targetList.items.length, 1);
  });

  it('serves the cached copy past the hourly cap, and errors only with no cache', async () => {
    const capped = setup({ hourlyCap: 2 });
    await connect(capped);
    capped.clock.t += 6 * MIN;
    await capped.client.getRecipes();
    capped.clock.t += 6 * MIN;
    await capped.client.getRecipes();
    assert.equal(capped.downloads(), 2);
    assert.ok(capped.logs.some(l => l.includes('download skipped')));

    capped.anylist._userData = null;
    await assert.rejects(capped.client.getRecipes(), /safety limit/);
    capped.clock.t += 61 * MIN;
    await capped.client.getRecipes();
    assert.equal(capped.downloads(), 3);
  });
});

describe('AnyList 429 pause', () => {
  it('stops every AnyList call for an hour after a 429, across rebuilt clients', async () => {
    let fail = true;
    const env = setup({ failWith: () => (fail ? Object.assign(new Error('Response code 429 (Too Many Requests)'), { response: { statusCode: 429 } }) : null) });
    await assert.rejects(env.anylist.getLists(), /429/);
    assert.equal(env.posts.length, 1);
    fail = false;

    await assert.rejects(env.client.getRecipes(), (e) => /paused all AnyList calls/.test(e.message));
    await assert.rejects(env.anylist.client.post('data/user-recipe-data/update'), AnyListPausedError);
    assert.equal(env.posts.length, 1, 'nothing reaches AnyList while paused');

    // A new client for the same account (as after a failed connect) is still paused.
    const account = env.guard.account;
    const fresh = new AnyList({ email: 'x@example.com', password: 'pw' });
    fresh.client = { post: async () => { throw new Error('should not be called'); } };
    const freshGuard = installDownloadGuard(fresh, { account: `acct-${accountSeq}`, now: () => env.clock.t, log: () => {} });
    assert.equal(freshGuard.account, account);
    await assert.rejects(fresh._getUserData(true), AnyListPausedError);

    env.clock.t += 62 * MIN;
    await env.anylist._getUserData(true);
    assert.equal(env.downloads(), 2);
  });
});
