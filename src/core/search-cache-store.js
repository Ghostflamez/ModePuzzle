import {SEARCH_CACHE} from '../config/cache.js';

const deadline = (promise, timeoutMs = SEARCH_CACHE.ioTimeoutMs) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(Error('cache timeout')), timeoutMs);
  Promise.resolve(promise).then(value => {clearTimeout(timer); resolve(value);}, error => {clearTimeout(timer); reject(error);});
});

/** A failed cache never prevents solving. Serialize writes so a clear cannot be
 * overtaken by an earlier save; memory remains available if persistence fails. */
export function createSearchCacheStore(backend = null, {timeoutMs = SEARCH_CACHE.ioTimeoutMs} = {}) {
  let memory = null;
  let queue = Promise.resolve();
  let persistent = !!backend;
  let pending = false;
  const call = async task => {
    pending = true;
    const operation = Promise.resolve().then(task).finally(() => {pending = false;});
    try { const value = await deadline(operation, timeoutMs); persistent = true; return value; }
    catch (error) { persistent = false; throw error; }
  };
  const run = task => {
    queue = queue.then(task);
    return queue;
  };
  return {
    get persistent() { return persistent; },
    async read() {
      return run(async () => {
        if (persistent) {
          try { memory = await call(() => backend.read()); } catch { /* use session data */ }
        }
        if (typeof memory !== 'string' || new TextEncoder().encode(memory).length > SEARCH_CACHE.maxBytes) memory = null;
        return memory;
      });
    },
    save(raw) {
      if (typeof raw !== 'string' || new TextEncoder().encode(raw).length > SEARCH_CACHE.maxBytes) return Promise.resolve(false);
      return run(async () => {
        memory = raw;
        if (!persistent) return false;
        try { await call(() => backend.write(raw)); return true; } catch { return false; }
      });
    },
    clear() {
      return run(async () => {
        memory = null;
        if (!backend) return true;
        // A timed-out write may still be running. Report a failed disk clear
        // rather than let that write silently resurrect data after success.
        if (pending) return false;
        try { await call(() => backend.clear()); return true; } catch { return false; }
      });
    },
    flushed: () => queue,
  };
}

export async function openSearchCacheStore({desktop = globalThis.MODEPUZZLE_DESKTOP,
  api = globalThis.pywebview?.api, indexedDB = globalThis.indexedDB} = {}) {
  if (desktop) {
    return createSearchCacheStore(api?.search_cache_load && api?.search_cache_save && api?.search_cache_clear ? {
      read: () => api.search_cache_load(),
      write: async raw => { if (!await api.search_cache_save(raw)) throw Error('cache write failed'); },
      clear: async () => { if (!await api.search_cache_clear()) throw Error('cache clear failed'); },
    } : null);
  }
  try {
    let abandoned = false;
    const opening = new Promise((resolve, reject) => {
      const request = indexedDB.open(SEARCH_CACHE.database, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(SEARCH_CACHE.objectStore);
      request.onsuccess = () => {
        if (abandoned) request.result.close();
        else resolve(request.result);
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(Error('cache blocked'));
    });
    let db;
    try { db = await deadline(opening); }
    catch (error) { abandoned = true; throw error; }
    db.onversionchange = () => db.close();
    const transaction = (mode, action) => new Promise((resolve, reject) => {
      const tx = db.transaction(SEARCH_CACHE.objectStore, mode);
      const request = action(tx.objectStore(SEARCH_CACHE.objectStore));
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = tx.onerror = () => reject(tx.error || Error('cache transaction failed'));
    });
    return createSearchCacheStore({
      read: () => transaction('readonly', store => store.get(SEARCH_CACHE.snapshotKey)),
      write: raw => transaction('readwrite', store => store.put(raw, SEARCH_CACHE.snapshotKey)),
      clear: () => transaction('readwrite', store => store.delete(SEARCH_CACHE.snapshotKey)),
    });
  } catch { return createSearchCacheStore(); }
}
