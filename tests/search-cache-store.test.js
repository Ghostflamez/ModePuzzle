import test from 'node:test';
import assert from 'node:assert/strict';
import {createSearchCacheStore, openSearchCacheStore} from '../src/core/search-cache-store.js';
import {SEARCH_CACHE} from '../src/config/cache.js';

test('cache persistence serializes save/clear, so a stale save cannot resurrect cleared data', async () => {
  let disk = null;
  const log = [];
  const store = createSearchCacheStore({read: async () => disk,
    write: async raw => {await new Promise(r => setTimeout(r, 5)); disk = raw; log.push('write');},
    clear: async () => {disk = null; log.push('clear');}});
  store.save('cached');
  await store.clear();
  assert.equal(await store.read(), null);
  assert.equal(disk, null);
  assert.deepEqual(log, ['write', 'clear']);
});

test('failed persistence and unsupported storage fall back to reusable session data', async () => {
  const store = createSearchCacheStore({read: async () => {throw Error('blocked');}});
  assert.equal(await store.read(), null);
  assert.equal(store.persistent, false);
  await store.save('session');
  assert.equal(await store.read(), 'session');
  await store.clear();
  assert.equal(await store.read(), null);
  const noDatabase = await openSearchCacheStore({desktop: false, indexedDB: null});
  assert.equal(noDatabase.persistent, false);
});

test('desktop uses separate API and reports write/clear failures without touching config storage', async () => {
  let raw = 'existing';
  const store = await openSearchCacheStore({desktop: true, api: {
    search_cache_load: async () => raw,
    search_cache_save: async value => {raw = value; return true;},
    search_cache_clear: async () => {raw = null; return true;},
    storage_set: () => {throw Error('must not write config');},
  }});
  assert.equal(await store.read(), 'existing');
  await store.save('new');
  assert.equal(raw, 'new');
  assert.equal(await store.clear(), true);
  assert.equal(raw, null);
  const unavailable = await openSearchCacheStore({desktop: true, api: {}});
  assert.equal(unavailable.persistent, false);
  const failure = await openSearchCacheStore({desktop: true, api: {
    search_cache_load: () => null, search_cache_save: () => false, search_cache_clear: () => false,
  }});
  assert.equal(await failure.clear(), false);
  assert.equal(failure.persistent, false);
});

test('cache store rejects oversized data without replacing existing memory/disk', async () => {
  const store = createSearchCacheStore();
  await store.save('small');
  assert.equal(await store.save('x'.repeat(SEARCH_CACHE.maxBytes + 1)), false);
  assert.equal(await store.read(), 'small');
});

test('a timed-out write cannot race a successful clear; cleanup can be retried after completion', async () => {
  let finish;
  let disk = null;
  const store = createSearchCacheStore({read: async () => disk,
    write: raw => new Promise(resolve => {finish = () => {disk = raw; resolve();};}),
    clear: async () => {disk = null;}}, {timeoutMs: 5});
  assert.equal(await store.save('delayed'), false);
  assert.equal(await store.clear(), false);
  assert.equal(await store.read(), null);
  finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(await store.clear(), true);
  assert.equal(disk, null);
  assert.equal(await store.read(), null);
});
