/** Disposable search data, separate from user configuration and backups. */
export const SEARCH_CACHE = Object.freeze({
  version: 'search-cache-v1',
  maxBytes: 4 * 1024 * 1024,
  maxEntries: 192,
  maxSolutions: 64,
  maxAgeMs: 30 * 24 * 60 * 60 * 1000,
  ioTimeoutMs: 2000,
  database: 'modepuzzle-search-cache',
  objectStore: 'cache',
  snapshotKey: 'snapshot',
});
