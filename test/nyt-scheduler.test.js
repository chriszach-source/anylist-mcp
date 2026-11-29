import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isDue, localClock, runDueSyncs } from '../src/http/nyt-scheduler.js';
import { MockAnyListClient } from './tools/helpers.js';

const tz = 'America/Los_Angeles';
// 2026-11-29 14:00 UTC = 06:00 Pacific
const at6am = new Date('2026-11-29T14:00:00Z');

describe('daily NYT sync', () => {
  it('reads the local clock in the configured time zone', () => {
    assert.deepEqual(localClock(at6am, tz), { date: '2026-11-29', minutes: 360 });
  });

  it('is due once per local day, after the set time', () => {
    assert.equal(isDue({ now: at6am, at: '05:30', tz, lastDate: '2026-11-28' }), true);
    assert.equal(isDue({ now: at6am, at: '05:30', tz, lastDate: '2026-11-29' }), false);
    assert.equal(isDue({ now: at6am, at: '06:30', tz, lastDate: '2026-11-28' }), false);
    assert.equal(isDue({ now: at6am, at: '05:30', tz, lastDate: null }), true);
  });

  function fakes(boxIds, { authFail = false } = {}) {
    const items = new Map();
    const store = { userId: 'u1', getCredentials: () => ({ cookie: 'c', userId: '1' }), getItems: () => new Map(items), recordItem: (r) => items.set(r.nytId, r) };
    const nyt = {
      async recipeBox() { if (authFail) { const { NytAuthError } = await import('../src/nyt/client.js'); throw new NytAuthError('cookie expired'); } return { collectables: boxIds.map(id => ({ id, name: `R${id}` })), collectables_count: boxIds.length }; },
      async recipe(id) { return { id, name: `R${id}`, url: `https://cooking.nytimes.com/recipes/${id}-r`, parts: [], directions: [], tag_categories: [] }; },
      async recipePage() { return {}; },
    };
    const client = new MockAnyListClient();
    const runs = [];
    return { items, store, nyt, client, runs, deps: {
      listUsers: () => [{ userId: 'u1', lastAutoDate: '2026-11-28' }],
      storeFor: () => store, getAnyList: async () => client, recordRun: (u, row) => runs.push([u, row]),
      createNytClient: () => nyt, summarizeTips: null, sleep: async () => {},
    } };
  }

  it('adds new saves and records the run', async () => {
    const f = fakes(['1', '2']);
    await runDueSyncs({ now: at6am, at: '05:30', tz, limit: 15, ...f.deps });
    assert.deepEqual(f.client._recipes.map(r => r.name), ['R1', 'R2']);
    assert.equal(f.runs.length, 1);
    assert.equal(f.runs[0][1].date, '2026-11-29');
    assert.equal(f.runs[0][1].ok, true);
    assert.match(f.runs[0][1].result, /^2 added; collections: NYT Cooking \+2/);
  });

  it('records an expired cookie as a problem, once that day', async () => {
    const f = fakes(['1'], { authFail: true });
    await runDueSyncs({ now: at6am, at: '05:30', tz, limit: 15, ...f.deps });
    assert.equal(f.runs[0][1].ok, false);
    assert.match(f.runs[0][1].result, /cookie expired/);
    assert.equal(f.runs[0][1].date, '2026-11-29');
  });

  it('does nothing before the set time', async () => {
    const f = fakes(['1']);
    await runDueSyncs({ now: at6am, at: '07:00', tz, limit: 15, ...f.deps });
    assert.equal(f.runs.length, 0);
    assert.equal(f.client._recipes.length, 0);
  });
});
