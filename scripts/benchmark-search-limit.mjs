// Probe candidate limits without changing production validation. Only the search
// quantity guard is disabled in this isolated copy; all scoring/DFS code is intact.
// Run: node --expose-gc scripts/benchmark-search-limit.mjs
import {readFileSync} from 'node:fs';
import {performance} from 'node:perf_hooks';

const engineUrl = new URL('../src/core/engine.js', import.meta.url);
const source = readFileSync(engineUrl, 'utf8')
  .replace('searchQuantity(config) > LIMITS.maxSearchQuantity', 'false')
  .replace(/from '([^']+)'/g, (_, path) => `from '${new URL(path, engineUrl).href}'`);
const {solve, defaultRules} = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const config = (quantity, mode) => {
  const board = {w: 7, h: 5, cells: Array(35).fill(true)};
  for (const cell of [0, 6, 28, 34]) board.cells[cell] = false;
  const count = mode === 'stacked' ? 20 : quantity;
  const items = Array.from({length: count}, (_, i) => ({id: `p${i}`, name: `p${i}`,
    type: i % 5 === 0 ? 'node' : 'module',
    shape: i % 5 === 0 ? [[0, 0], [1, 0]] : [[0, 0], [1, 0], [0, 1]],
    base: i % 5 === 0 ? [0, 0, 0] : [i % 19 - 4, i % 13 - 3, i % 7 - 1],
    traits: i % 5 === 0 ? [] : i % 3 ? ['top'] : ['negative', 'receiver'],
    qty: Math.floor(quantity / count) + (i < quantity % count ? 1 : 0)}));
  return {version: 1, board, items, rules: {...defaultRules}, optional: true, target: 0};
};
for (const mode of ['distinct', 'stacked']) {
  for (const quantity of [100, 150, 200, 300]) {
    const c = config(quantity, mode);
    const samples = [];
    for (let trial = 0; trial < 3; trial++) {
      global.gc?.();
      let state = 42;
      const random = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32);
      const prepStart = performance.now();
      solve(c, {limitMs: 0, random});
      const preparationMs = performance.now() - prepStart;
      let observedHeap = 0;
      const start = performance.now();
      const result = solve(c, {limitMs: 1000, random,
        onProgress: () => {observedHeap = Math.max(observedHeap, process.memoryUsage().heapUsed);}});
      const ms = performance.now() - start;
      observedHeap = Math.max(observedHeap, process.memoryUsage().heapUsed);
      samples.push({preparationMs, ms, visits: result.visits, best: result.best,
        observedHeapMiB: observedHeap / 1024 / 1024, proven: result.proven});
    }
    const median = key => +samples.map(s => s[key]).sort((a, b) => a - b)[1].toFixed(2);
    console.log(JSON.stringify({mode, quantity, preparationMs: median('preparationMs'),
      elapsedMs: median('ms'), visits: median('visits'), best: median('best'),
      observedHeapMiB: median('observedHeapMiB'), proven: samples.every(s => s.proven)}));
  }
}
