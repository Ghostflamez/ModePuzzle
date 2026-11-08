import test from 'node:test';
import assert from 'node:assert/strict';
import {SearchCache, searchIdentity, solveWithCache, rememberSearchResult} from '../src/core/search-cache.js';
import {SEARCH_CACHE} from '../src/config/cache.js';
import {defaultRules, defaultCustom, solve} from '../src/core/engine.js';
import {setLang} from '../src/i18n/index.js';
import {steady} from './clock.js';

const piece = (id, base, traits = [], qty = 1) =>
  ({id, name: id, type: 'module', shape: [[0, 0]], base, traits, qty});
const config = () => ({version: 1, board: {w: 3, h: 1, cells: [true, true, true]},
  rules: {...defaultRules}, target: 0, optional: true,
  items: [piece('a', [19, -4, 0], ['receiver'], 2),
    {...piece('n', [0, 0, 0]), type: 'node'}]});
const run = (c, cache) => solveWithCache(c, cache, {...steady(), random: () => .5});

test('persistent exact hit remaps new IDs, names, stack order and boundaries after save replacement', () => {
  const c = config(), cache = new SearchCache();
  const cold = run(c, cache);
  assert.equal(cold.proven, true);
  assert.equal(cold.cache.resultHit, false);
  const next = config();
  next.items = [{...next.items[1], id: 'new-node', name: 'new node'},
    {...next.items[0], id: 'new-a-1', name: 'new name', qty: 1},
    {...next.items[0], id: 'new-a-2', name: 'another', qty: 1}];
  next.importedAt = 12345;
  assert.equal(searchIdentity(next).problem, searchIdentity(c).problem);
  const restored = new SearchCache(cache.snapshot());
  const warm = run(next, restored);
  assert.equal(warm.cache.resultHit, true);
  assert.equal(warm.visits, 0);
  assert.deepEqual(warm.layout.total, cold.layout.total);
  assert.ok(warm.placements.every(p => p.itemId.startsWith('new-')));
  assert.ok(warm.layout.rows.every(row => row.name.startsWith('new') || row.name === 'another'));
});

test('inventory/goal/required/risk/rule/board changes never inherit a proof', () => {
  const c = config(), cache = new SearchCache();
  run(c, cache);
  const changes = [
    c => {c.items[0].base[0]++;},
    c => {c.items[0].qty++;},
    c => {c.items[0].required = true;},
    c => {c.items[0].locked = true;},
    c => {c.items[0].traits.push('degrading');},
    c => {c.target = 1;},
    c => {c.rules.receiver = 11;},
    c => {c.board.cells[1] = false;},
    c => {c.optional = false;},
    c => {c.target = 'custom'; c.custom = defaultCustom(); c.custom.bounds[0].max = 20;},
  ];
  for (const change of changes) {
    const next = structuredClone(c);
    change(next);
    const result = run(next, new SearchCache(cache.snapshot()));
    const independent = solve(next, {...steady(), random: () => .5});
    assert.equal(result.cache.resultHit, false);
    assert.equal(result.feasible, independent.feasible);
    assert.deepEqual(result.objectiveValues, independent.objectiveValues);
    assert.equal(result.proven, independent.proven);
  }
});

test('geometry survives different bases/rules and never carries stale unary scores', () => {
  const cache = new SearchCache();
  run(config(), cache);
  const c = config();
  c.items[0].base = [7, 9, -2];
  c.items[0].traits = ['top'];
  c.rules.mount = 37.5;
  const warm = run(c, new SearchCache(cache.snapshot()));
  const fresh = solve(c, {...steady(), random: () => .5});
  assert.ok(warm.cache.geometryHits > 0);
  assert.deepEqual(warm.objectiveValues, fresh.objectiveValues);
  assert.deepEqual(warm.layout.total, fresh.layout.total);
});

test('unproven/stopped solutions seed fresh search, without reusing proof or old totals', () => {
  const c = config(), result = solve(c, {...steady(), random: () => .5}), cache = new SearchCache();
  rememberSearchResult(c, {...result, proven: false}, cache);
  const seeded = run(c, cache);
  assert.equal(seeded.cache.resultHit, false);
  assert.ok(seeded.cache.seeds > 0);
  assert.deepEqual(seeded.objectiveValues, result.objectiveValues);
  const changed = config();
  changed.items[0].qty = 1;
  const next = run(changed, cache);
  assert.equal(next.cache.resultHit, false);
  assert.ok(next.cache.seeds > 0);
  assert.equal(next.placements.filter(p => p.itemId === 'a').length, 1);
});

test('cache never changes input, and returned layouts cannot mutate cached records', () => {
  const c = config(), original = structuredClone(c), cache = new SearchCache();
  const cold = run(c, cache);
  cold.placements[0].cells[0] = 999;
  const warm = run(c, cache);
  assert.equal(warm.cache.resultHit, true);
  assert.ok(warm.placements.every(p => !p.cells.includes(999)));
  assert.deepEqual(c, original);
});

test('cached rows and phase follow current language, with custom bounds preserved', () => {
  const c = config(), cache = new SearchCache();
  c.target = 'custom'; c.custom = defaultCustom();
  run(c, cache);
  setLang('en');
  try {
    const warm = run(c, cache);
    assert.equal(warm.cache.resultHit, true);
    assert.equal(warm.phase, 'Search complete');
    assert.deepEqual(warm.constraints, c.custom.bounds);
  } finally { setLang('zh'); }
});

test('TTL, entry and solution limits evict least-recently-used entries', () => {
  let time = 100;
  const limits = {...SEARCH_CACHE, maxEntries: 3, maxSolutions: 1, maxAgeMs: 10};
  const cache = new SearchCache(null, {now: () => time, limits});
  cache.put('geometry', 'a', []); time++;
  cache.put('geometry', 'b', []); time++;
  cache.put('solution', 'old', {}); time++;
  cache.get('geometry', 'a'); time++;
  cache.put('solution', 'new', {});
  assert.equal(cache.get('solution', 'old'), null);
  time++;
  cache.put('geometry', 'c', []);
  assert.equal(cache.get('geometry', 'b'), null);
  assert.deepEqual(cache.get('geometry', 'a'), []);
  time += 11;
  const restored = new SearchCache(cache.snapshot(), {now: () => time, limits});
  assert.equal(restored.entries.size, 0);
});

test('serialized byte cap includes keys/encoding; oversized entries, corruption and old versions miss safely', () => {
  const limits = {...SEARCH_CACHE, maxBytes: 800};
  const cache = new SearchCache(null, {limits});
  for (let i = 0; i < 10; i++) cache.put('geometry', String(i), {text: '中文'.repeat(12)});
  const raw = cache.snapshot();
  assert.ok(new TextEncoder().encode(raw).length <= limits.maxBytes);
  assert.ok(cache.entries.size < 10);
  cache.put('geometry', 'too-big', {text: 'x'.repeat(1000)});
  assert.equal(cache.get('geometry', 'too-big'), null);
  for (const broken of ['{', raw.slice(0, -1), raw.replace('中文', '错误'), JSON.stringify({payload: 'old', checksum: 'bad'})]) {
    assert.equal(new SearchCache(broken, {limits}).entries.size, 0);
  }
});
