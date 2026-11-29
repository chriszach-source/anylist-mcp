import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { register } from '../../src/tools/nyt-sync.js';
import { NytAuthError, NytRateLimitError } from '../../src/nyt/client.js';
import { MockAnyListClient, createMockServer } from './helpers.js';

const recipePayload = (id, name) => ({
  id, name, url: `https://cooking.nytimes.com/recipes/${id}-x`, yield: '2 servings',
  cook_time: { minutes: 10 }, prep_time: { minutes: null },
  image: { crops: [{ name: 'rotd', width: 1500, url: `https://img/${id}.jpg` }] },
  parts: [{ name: '', ingredients: [{ display_quantity: '2', display_text: 'eggs' }] }],
  directions: [{ name: '', steps: [{ description: 'Cook.' }] }],
  nutritional_information: [], notes: [],
  tag_categories: [{ name: 'Course', tags: ['Dessert'] }],
});

class FakeNyt {
  constructor(box, { failIds = [], authFail = false, rateLimitIds = [], helpful = {} } = {}) {
    this.box = box; this.failIds = failIds; this.authFail = authFail; this.rateLimitIds = rateLimitIds; this.fetched = [];
    this.helpful = helpful;
  }
  async recipePage(idOrUrl) {
    const id = String(idOrUrl).match(/recipes\/(\d+)/)?.[1] || String(idOrUrl);
    const notes = (this.helpful[id] || []).map((text, i) => ({ text, recommendedCount: 10 - i, status: 'approved', type: 'comment' }));
    return { scoopRecipe: { title: `Page ${id}` }, helpfulNotes: JSON.stringify({ notes, totals: { helpful: notes.length } }) };
  }
  async recipeBox(page, perPage) {
    if (this.authFail) throw new NytAuthError('cookie expired');
    const start = (page - 1) * perPage;
    return { collectables: this.box.slice(start, start + perPage), collectables_count: this.box.length };
  }
  async recipe(id) {
    this.fetched.push(id);
    if (this.rateLimitIds.includes(id)) throw new NytRateLimitError('NYT Cooking returned 429 Too Many Requests.');
    if (this.failIds.includes(id)) throw new Error('boom');
    const b = this.box.find(x => x.id === id);
    return recipePayload(id, b ? b.name : `Recipe ${id}`);
  }
}

function makeStore(creds = { cookie: 'c', userId: '1', updatedAt: 1795000000 }) {
  const items = new Map();
  return { items, getCredentials: () => creds, getItems: () => new Map(items), recordItem: (row) => items.set(row.nytId, { ...row }) };
}

describe('nyt_sync tool', () => {
  let client, handlers, store, nyt;
  const setup = (box, opts, storeCreds, summarize = null) => {
    client = new MockAnyListClient();
    store = makeStore(storeCreds);
    nyt = new FakeNyt(box, opts);
    const { server, handlers: h } = createMockServer();
    register(server, () => Promise.resolve(client), store, { createNytClient: () => nyt, sleep: async () => {}, summarize });
    handlers = h;
  };
  const box3 = [{ id: '1', name: 'Alpha' }, { id: '2', name: 'Beta' }, { id: '3', name: 'Gamma' }, { id: '4', name: 'Delta' }];

  beforeEach(() => setup(box3));

  it('status says when NYT is not connected', async () => {
    setup(box3, {}, null);
    const r = await handlers.nyt_sync({ action: 'status' });
    assert.match(r.content[0].text, /not connected.*\/setup\/nyt/);
  });

  it('dry_run previews the first 3 new recipes and writes nothing', async () => {
    const r = await handlers.nyt_sync({ action: 'dry_run' });
    const text = r.content[0].text;
    assert.match(text, /Recipe Box: 4 saved recipes, 4 not yet synced/);
    assert.match(text, /### Alpha/);
    assert.match(text, /### Gamma/);
    assert.doesNotMatch(text, /### Delta/);
    assert.match(text, /- 2 \| eggs \|/);
    assert.equal(client._recipes.length, 0);
    assert.equal(store.items.size, 0);
  });

  it('run adds recipes with photo, source, and the NYT Cooking collection', async () => {
    const r = await handlers.nyt_sync({ action: 'run', limit: 2 });
    assert.equal(r.isError, undefined);
    assert.deepEqual(client._recipes.map(x => x.name), ['Alpha', 'Beta']);
    const alpha = client._recipes[0];
    assert.equal(alpha.sourceName, 'NYT Cooking');
    assert.equal(alpha.sourceUrl, 'https://cooking.nytimes.com/recipes/1-x');
    assert.equal(alpha.cookTime, 600);
    assert.deepEqual(alpha.photoIds, ['photo-1']);
    assert.equal(alpha.ingredients[0].quantity, '2');
    const col = client._collections.find(c => c.name === 'NYT Cooking');
    assert.ok(col, 'collection created');
    assert.match(r.content[0].text, /Collection: NYT Cooking/);
    assert.equal(store.items.get('1').status, 'synced');
  });

  it('a second run picks up only what is new', async () => {
    await handlers.nyt_sync({ action: 'run', limit: 2 });
    nyt.fetched = [];
    await handlers.nyt_sync({ action: 'run', all: true });
    assert.deepEqual(nyt.fetched, ['3', '4']);
    assert.equal(client._recipes.length, 4);
  });

  it('adds to an existing NYT Cooking collection instead of making another', async () => {
    client._collections.push({ identifier: 'c-0', name: 'NYT Cooking', recipeCount: 0, recipeNames: [] });
    await handlers.nyt_sync({ action: 'run', limit: 1 });
    assert.equal(client._collections.filter(c => c.name === 'NYT Cooking').length, 1);
  });

  it('skips recipes already in AnyList by NYT URL or by name, and never overwrites', async () => {
    client._recipes.push({ name: 'Old Alpha', sourceUrl: 'https://cooking.nytimes.com/recipes/1-whatever' });
    client._recipes.push({ name: 'Beta', sourceUrl: null, note: 'mine' });
    const r = await handlers.nyt_sync({ action: 'run', limit: 2 });
    const text = r.content[0].text;
    assert.match(text, /Alpha: already in AnyList as "Old Alpha"/);
    assert.match(text, /Beta: an AnyList recipe already has this name/);
    assert.equal(client._recipes.find(x => x.name === 'Beta').note, 'mine');
    assert.equal(store.items.get('1').status, 'skipped_existing');
    assert.equal(store.items.get('2').status, 'skipped_name_conflict');
    assert.deepEqual(nyt.fetched, ['2']);
  });

  it('records failures, continues, and retries them next run', async () => {
    setup(box3, { failIds: ['2'] });
    const r = await handlers.nyt_sync({ action: 'run', all: true });
    assert.match(r.content[0].text, /Failed \(1\):\n- Beta: boom/);
    assert.equal(client._recipes.length, 3);
    nyt.failIds = [];
    await handlers.nyt_sync({ action: 'run', all: true });
    assert.equal(store.items.get('2').status, 'synced');
  });

  it('stops on a rate limit without marking the recipe failed', async () => {
    setup(box3, { rateLimitIds: ['2'] });
    const r = await handlers.nyt_sync({ action: 'run', all: true });
    assert.match(r.content[0].text, /Stopped early\. Stopped on a rate limit/);
    assert.equal(client._recipes.length, 1);
    assert.equal(store.items.has('2'), false);
  });

  it('reports an expired cookie', async () => {
    setup(box3, { authFail: true });
    const r = await handlers.nyt_sync({ action: 'run' });
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /cookie expired/);
  });

  it('recipe_ids accepts URLs and targets only those recipes', async () => {
    await handlers.nyt_sync({ action: 'run', recipe_ids: ['https://cooking.nytimes.com/recipes/3-gamma'] });
    assert.deepEqual(client._recipes.map(x => x.name), ['Gamma']);
  });

  it('status counts synced recipes', async () => {
    await handlers.nyt_sync({ action: 'run', limit: 2 });
    const r = await handlers.nyt_sync({ action: 'status' });
    assert.match(r.content[0].text, /connected \(credentials saved 2026-11-18\)/);
    assert.match(r.content[0].text, /added to AnyList: 2/);
  });

  it('inspect reports fields and writes nothing', async () => {
    const r = await handlers.nyt_sync({ action: 'inspect' });
    const text = r.content[0].text;
    assert.match(text, /Cookie accepted\. Recipe Box: 4 saved recipes/);
    assert.match(text, /Saved-recipe fields: id, name/);
    assert.match(text, /NYT tips: 0/);
    assert.equal(client._recipes.length, 0);
  });

  it('reader_notes lists the most helpful notes first', async () => {
    setup(box3, { helpful: { '1': ['Add saffron.', 'Use a hotter pan.'] } });
    const r = await handlers.nyt_sync({ action: 'reader_notes', recipe_ids: ['1'] });
    const text = r.content[0].text;
    assert.match(text, /## Page 1 \(NYT 1\): top 2 of 2 helpful notes/);
    assert.ok(text.indexOf('(10 found helpful) Add saffron.') < text.indexOf('(9 found helpful) Use a hotter pan.'));
    assert.equal((await handlers.nyt_sync({ action: 'reader_notes' })).isError, true);
  });

  it('add_reader_tips appends a section and replaces only its own earlier section', async () => {
    await handlers.nyt_sync({ action: 'run', limit: 1 });
    client._recipes[0].note = 'My own words.';
    await handlers.nyt_sync({ action: 'add_reader_tips', recipe_ids: ['1'], tips: '- Add saffron\n- Hotter pan' });
    assert.match(client._recipes[0].note, /^My own words\.\n\nReader tips \(summarized from NYT Cooking's most helpful notes, \d{4}-\d\d-\d\d\):\n- Add saffron\n- Hotter pan$/);
    await handlers.nyt_sync({ action: 'add_reader_tips', recipe_ids: ['1'], tips: 'Only one now' });
    assert.match(client._recipes[0].note, /^My own words\.\n\nReader tips [^\n]*\n- Only one now$/);
  });

  it('add_reader_tips needs a synced recipe', async () => {
    const r = await handlers.nyt_sync({ action: 'add_reader_tips', recipe_ids: ['4'], tips: 'x' });
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /Sync it first/);
  });

  it('adds reader tips from the summarizer during run and dry_run', async () => {
    const seen = [];
    setup(box3, { helpful: { '1': ['Add saffron.'] } }, undefined, async (name, notes) => { seen.push([name, notes.length]); return '- Several readers added saffron'; });
    const preview = await handlers.nyt_sync({ action: 'dry_run', limit: 1 });
    assert.match(preview.content[0].text, /Reader tips: yes/);
    assert.match(preview.content[0].text, /- Several readers added saffron/);
    await handlers.nyt_sync({ action: 'run', limit: 2 });
    assert.match(client._recipes[0].note, /Reader tips \(summarized[^\n]*\n- Several readers added saffron$/);
    assert.deepEqual(seen, [['Alpha', 1], ['Alpha', 1]]); // Beta has no helpful notes, so no API call
  });

  it('still adds the recipe when the summarizer fails', async () => {
    setup(box3, { helpful: { '1': ['x'] } }, undefined, async () => { throw new Error('Claude API returned HTTP 401'); });
    const r = await handlers.nyt_sync({ action: 'run', limit: 1 });
    assert.equal(client._recipes.length, 1);
    assert.match(r.content[0].text, /reader tips skipped: Claude API returned HTTP 401/);
  });

  it('records NYT tags for each synced recipe', async () => {
    await handlers.nyt_sync({ action: 'run', limit: 1 });
    assert.deepEqual(store.items.get('1').tags, { Course: ['Dessert'] });
  });

  it('files recipes a rate limit left out of the collection on the next run', async () => {
    client._collectionsError = 'Response code 429 (Too Many Requests)';
    const first = await handlers.nyt_sync({ action: 'run', limit: 3 });
    assert.match(first.content[0].text, /Collection: not updated \(AnyList rate limit\); the next run will file these/);
    client._collectionsError = null;
    const second = await handlers.nyt_sync({ action: 'run', limit: 1 });
    assert.match(second.content[0].text, /Collection: NYT Cooking \+4/);
    assert.equal(client._multiAddCalls, 2, 'one collection request per run');
  });

  it('also files recipes into existing collections named like their NYT tags', async () => {
    client._collections.push({ identifier: 'c-d', name: 'dessert', recipeCount: 0, recipeNames: [] });
    client._collections.push({ identifier: 'c-s', name: 'Soup', recipeCount: 0, recipeNames: [] });
    const r = await handlers.nyt_sync({ action: 'run', limit: 2 });
    assert.match(r.content[0].text, /dessert \+2/);
    assert.deepEqual(client._collections.find(c => c.name === 'dessert').recipeNames, ['Alpha', 'Beta']);
    assert.equal(client._collections.find(c => c.name === 'Soup').recipeNames.length, 0);
    assert.match(client._recipes[0].note, /NYT tags: Dessert/);
  });

  it('existing lists earlier imports, renamed ones first, without calling AnyList', async () => {
    client._recipes.push({ name: 'My Alpha', sourceUrl: 'https://cooking.nytimes.com/recipes/1-alpha' });
    client._recipes.push({ name: 'Beta', sourceUrl: 'https://cooking.nytimes.com/recipes/2-beta' });
    await handlers.nyt_sync({ action: 'run', limit: 2 });
    client.getRecipes = async () => { throw new Error('should not call AnyList'); };
    const text = (await handlers.nyt_sync({ action: 'existing' })).content[0].text;
    assert.match(text, /Renamed in AnyList \(1\)[^\n]*\n- My Alpha \(NYT: Alpha; id 1\)/);
    assert.match(text, /Same name as NYT \(1\):\n- Beta \(id 2\)/);
  });

  it('rebuild overwrites an earlier import from NYT, keeps its name and old note, and files it', async () => {
    client._recipes.push({ name: 'My Alpha', sourceUrl: 'https://cooking.nytimes.com/recipes/1-alpha', note: 'I halved the sugar.', ingredients: [] });
    client._collections.push({ identifier: 'c-d', name: 'Dessert', recipeCount: 0, recipeNames: [] });
    await handlers.nyt_sync({ action: 'run', limit: 1 });
    const r = await handlers.nyt_sync({ action: 'rebuild', recipe_ids: ['1'] });
    assert.match(r.content[0].text, /Rebuilt "My Alpha" from NYT's "Alpha"/);
    const mine = client._recipes.find(x => x.name === 'My Alpha');
    assert.equal(mine.ingredients[0].name, 'eggs');
    assert.match(mine.note, /Previous note \(kept when rebuilt from NYT, [\d-]+\):\nI halved the sugar\.$/);
    assert.equal(store.items.get('1').status, 'synced');
    assert.ok(client._collections.find(c => c.name === 'Dessert').recipeNames.includes('My Alpha'));
  });

  it('tags fills in missing tags and counts them', async () => {
    store.items.set('9', { nytId: '9', name: 'Old', status: 'synced', anylistName: 'Old', tags: null });
    const r = await handlers.nyt_sync({ action: 'tags' });
    assert.match(r.content[0].text, /Tags filled in for 1 recipes/);
    assert.match(r.content[0].text, /- Course: Dessert: 1/);
  });


  it('reports collection changes AnyList did not save, and retries them next run', async () => {
    client._collections.push({ identifier: 'c-d', name: 'Dessert', recipeCount: 0, recipeNames: [] });
    client._ignoreCollections = ['Dessert'];
    const r = await handlers.nyt_sync({ action: 'run', limit: 2 });
    assert.match(r.content[0].text, /Dessert \+0.*; 2 not saved yet, retried next run/);
    client._ignoreCollections = [];
    const again = await handlers.nyt_sync({ action: 'run', limit: 1 });
    assert.match(again.content[0].text, /Dessert \+3/);
  });

  it("rebuild drops an old note that only repeats NYT's text", async () => {
    const payload = recipePayload('1', 'Alpha');
    nyt.recipe = async () => ({ ...payload, topnote: { content: 'Always use 2/3 cup here.' } });
    client._recipes.push({ name: 'My Alpha', sourceUrl: 'https://cooking.nytimes.com/recipes/1-alpha', note: 'Use ⅔ cup', ingredients: [] });
    await handlers.nyt_sync({ action: 'run', limit: 1 });
    await handlers.nyt_sync({ action: 'rebuild', recipe_ids: ['1'] });
    assert.doesNotMatch(client._recipes.find(x => x.name === 'My Alpha').note, /Previous note/);
  });

  it('a second rebuild replaces its own note and carries over only the user note', async () => {
    client._recipes.push({ name: 'My Alpha', sourceUrl: 'https://cooking.nytimes.com/recipes/1-alpha', note: 'I halved the sugar.', ingredients: [] });
    await handlers.nyt_sync({ action: 'run', limit: 1 });
    await handlers.nyt_sync({ action: 'rebuild', recipe_ids: ['1'] });
    await handlers.nyt_sync({ action: 'rebuild', recipe_ids: ['1'] });
    const note = client._recipes.find(x => x.name === 'My Alpha').note;
    assert.equal((note.match(/NYT tags:/g) || []).length, 1);
    assert.equal((note.match(/Previous note/g) || []).length, 1);
    assert.match(note, /I halved the sugar\.$/);
  });

  it('run shows sample reader tips', async () => {
    setup(box3, { helpful: { '1': ['x'] } }, undefined, async () => '- Tip one\n- Tip two');
    const r = await handlers.nyt_sync({ action: 'run', limit: 1 });
    assert.match(r.content[0].text, /Sample reader tips:\nAlpha:\n  - Tip one\n  - Tip two/);
  });

  it('files Stew-tagged recipes into Soup', async () => {
    client._collections.push({ identifier: 'c-s', name: 'Soup', recipeCount: 0, recipeNames: [] });
    const payload = recipePayload('1', 'Alpha');
    nyt.recipe = async (id) => ({ ...recipePayload(id, `R${id}`), tag_categories: [{ name: 'Dish Type', tags: id === '1' ? ['Stew'] : ['Salad'] }] });
    await handlers.nyt_sync({ action: 'run', limit: 2 });
    assert.deepEqual(client._collections.find(c => c.name === 'Soup').recipeNames, ['R1']);
  });

  it('refuses a second run while one is in progress', async () => {
    let release;
    nyt.recipeBox = () => new Promise(r => { release = () => r({ collectables: [], collectables_count: 0 }); });
    store.userId = 'u-lock';
    const first = handlers.nyt_sync({ action: 'run' });
    await new Promise(r => setTimeout(r, 0));
    const second = await handlers.nyt_sync({ action: 'run' });
    assert.equal(second.isError, true);
    assert.match(second.content[0].text, /already running/);
    release();
    await first;
  });
});
