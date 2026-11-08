// Exercise the actual bundled worker without a browser or any user storage.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {APP_VERSION} from '../src/config/app-info.js';
import {defaultRules} from '../src/core/engine.js';

const html = readFileSync(new URL('../dist/module-layout-offline.html', import.meta.url), 'utf8');
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
assert.equal(pkg.version, APP_VERSION);
assert.ok(html.includes(`APP_VERSION = '${APP_VERSION}'`));
for (const [, script] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) new vm.Script(script);
const start = html.indexOf('new Blob([') + 'new Blob(['.length;
const end = html.indexOf("], {type: 'text/javascript'}));", start);
assert.ok(start >= 'new Blob(['.length && end > start);
const workerSource = JSON.parse(html.slice(start, end));
const invoke = data => {
  const messages = [];
  const self = {postMessage: value => messages.push(value)};
  const context = vm.createContext({self, performance, TextEncoder, structuredClone});
  new vm.Script(workerSource).runInContext(context);
  self.onmessage({data});
  const result = messages.at(-1);
  assert.ok(!result.error, result.error);
  assert.equal(result.done, true);
  return result;
};
const config = {version: 1, board: {w: 2, h: 1, cells: [true, true]},
  rules: {...defaultRules}, target: 0, optional: true,
  items: [{id: 'old', name: 'old', type: 'module', shape: [[0, 0]], base: [10, 0, 0], qty: 2, traits: []}]};
const cold = invoke({config, limitMs: 1000, lang: 'zh'});
assert.equal(cold.best, 20);
assert.equal(cold.proven, true);
assert.equal(cold.cache.resultHit, false);
const changed = structuredClone(config);
changed.items[0].id = 'new'; changed.items[0].name = 'new';
const warm = invoke({config: changed, cacheSnapshot: cold.cacheSnapshot, limitMs: 1000, lang: 'en'});
assert.equal(warm.best, 20);
assert.equal(warm.proven, true);
assert.equal(warm.cache.resultHit, true);
assert.equal(warm.visits, 0);
assert.ok(warm.placements.every(p => p.itemId === 'new'));
console.log(`v${APP_VERSION}: offline scripts parse; bundled worker cold solve and cross-import cache hit pass.`);
