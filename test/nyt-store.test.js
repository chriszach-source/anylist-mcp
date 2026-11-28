import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';

describe('NYT sync storage', () => {
  let db;
  before(async () => {
    process.env.DATA_DIR = mkdtempSync(path.join(tmpdir(), 'nyt-store-'));
    process.env.SERVER_SECRET_KEY = 'a'.repeat(64);
    db = await import('../src/http/db.js');
    db.createUser({ id: 'u1', email: 'u1@example.com' });
  });

  it('stores the cookie and user id encrypted and reads them back', () => {
    db.upsertNytCredentials('u1', { cookie: 'secret-cookie', nytUserId: '123' });
    const row = db.getDb().prepare('SELECT * FROM nyt_credentials WHERE user_id = ?').get('u1');
    assert.ok(!row.encrypted_cookie.includes('secret-cookie'));
    const creds = db.nytStoreFor('u1').getCredentials();
    assert.equal(creds.cookie, 'secret-cookie');
    assert.equal(creds.userId, '123');
  });

  it('records and updates sync items per user', () => {
    const store = db.nytStoreFor('u1');
    store.recordItem({ nytId: '9', name: 'X', status: 'failed', error: 'boom' });
    store.recordItem({ nytId: '9', name: 'X', status: 'synced', anylistName: 'X', tags: { Course: ['Dessert'] } });
    store.recordItem({ nytId: '9', name: 'X', status: 'synced', anylistName: 'X' });
    const item = store.getItems().get('9');
    assert.equal(item.status, 'synced');
    assert.deepEqual(item.tags, { Course: ['Dessert'] });
    assert.equal(item.error, null);
    assert.equal(db.nytStoreFor('someone-else').getItems().size, 0);
  });
});
