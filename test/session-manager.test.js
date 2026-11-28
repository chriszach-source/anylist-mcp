import { describe, it, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// db.js reads DATA_DIR at import time, so set env before importing.
const dataDir = mkdtempSync(path.join(tmpdir(), 'anylist-mcp-test-'));
process.env.DATA_DIR = dataDir;
process.env.SERVER_SECRET_KEY = 'a'.repeat(64);

const { createUser, upsertAnyListCredentials } = await import('../src/http/db.js');
const { getOrCreateSession, evictSession } = await import('../src/http/session-manager.js');

describe('session manager', () => {
  before(() => {
    createUser({ id: 'u1', email: 'u1@example.com' });
    upsertAnyListCredentials('u1', { username: 'u1@example.com', password: 'pw', defaultListName: 'Groceries' });
    createUser({ id: 'u2', email: 'u2@example.com' });
    upsertAnyListCredentials('u2', { username: 'u2@example.com', password: 'pw', defaultListName: 'Groceries' });
  });

  after(() => {
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('disconnects the AnyList client when the session goes idle', async () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    try {
      const client = await getOrCreateSession('u1');
      const disconnect = mock.method(client, 'disconnect', async () => {});

      mock.timers.tick(30 * 60 * 1000);

      assert.equal(disconnect.mock.callCount(), 1);
      const next = await getOrCreateSession('u1');
      assert.notEqual(next, client);
      evictSession('u1');
    } finally {
      mock.timers.reset();
    }
  });

  it('disconnects the AnyList client when the session is evicted', async () => {
    const client = await getOrCreateSession('u2');
    const disconnect = mock.method(client, 'disconnect', async () => {});

    evictSession('u2');

    assert.equal(disconnect.mock.callCount(), 1);
  });
});
