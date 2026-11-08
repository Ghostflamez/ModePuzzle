import {SearchCache, solveWithCache} from './search-cache.js';
import {setLang} from '../i18n/index.js';
self.onmessage = ({data}) => {
  try {
    if (data.lang) setLang(data.lang);
    const cache = new SearchCache(data.cacheSnapshot);
    const result = solveWithCache(data.config, cache, {
      limitMs: data.limitMs || Infinity, onProgress: r => self.postMessage(r),
    });
    self.postMessage({...result, cacheSnapshot: cache.snapshot()});
  } catch (e) { self.postMessage({error: e.message}); }
};
