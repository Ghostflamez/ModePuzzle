import test from 'node:test';
import assert from 'node:assert/strict';
import {solve, evaluate, generatePlacements, defaultRules, defaultCustom} from '../src/core/engine.js';

// Skip heuristic seeding so every optimum must come from the optimized DFS.
const exactClock = () => {
  let calls = 0;
  return {limitMs: 1e9, now: () => calls++ === 0 ? 0 : 2000 + calls};
};
const item = (id, base, traits = [], qty = 1, type = 'module', shape = [[0, 0]]) =>
  ({id, name: id, base, traits, qty, type, shape});

function oracle(config) {
  const instances = config.items.flatMap(item => Array.from({length: item.qty}, (_, i) =>
    ({item, instance: `${item.id}:${i + 1}`, placements: generatePlacements(config.board, item)})));
  let best = null;
  function visit(index, mask, layout) {
    if (index === instances.length) {
      const total = evaluate(layout, config.rules).total;
      if (config.custom.bounds.some((b, k) =>
        (b.min !== null && total[k] < b.min) || (b.max !== null && total[k] > b.max))) return;
      const risk = layout.filter(a => a.item.traits.some(t => ['degrading', 'overvolted'].includes(t))).length;
      const key = [total[config.custom.primary], total[config.custom.secondary], -risk];
      const first = best ? key.findIndex((v, k) => v !== best.key[k]) : -1;
      if (!best || (first >= 0 && key[first] > best.key[first])) best = {key, total};
      return;
    }
    const a = instances[index];
    if (config.optional && !a.item.required) visit(index + 1, mask, layout);
    for (const p of a.placements) {
      if (mask & p.mask) continue;
      layout.push({...a, p});
      visit(index + 1, mask | p.mask, layout);
      layout.pop();
    }
  }
  visit(0, 0n, []);
  return best;
}

test('unseeded DFS restores bounds across duplicate skips and required signed branches', () => {
  for (let variant = 0; variant < 8; variant++) {
    const custom = defaultCustom();
    custom.primary = variant % 3;
    custom.secondary = (variant + 1) % 3;
    custom.bounds[variant % 3] = {min: variant % 2 ? -10 : null, max: variant % 2 ? 10 : null};
    const config = {
      version: 1, board: {w: 3, h: 1, cells: [true, true, true]},
      optional: variant % 3 !== 0, target: 'custom', custom,
      rules: {...defaultRules, nodeAbsorb: 12.5, negativeAbsorb: 37.5},
      items: [item('a', [7, -5, 3], ['negative', 'receiver'], 2),
        {...item('b', [-6, 4, -2], ['negative', 'top']), required: variant % 2 === 0},
        item('n', [0, 0, 0], [], 1, 'node')],
    };
    const expected = oracle(config);
    const actual = solve(config, {...exactClock(), random: () => {throw Error('unexpected heuristic');}});
    assert.equal(actual.proven, true);
    assert.equal(actual.feasible, expected !== null);
    if (expected) {
      assert.equal(actual.layout.total[custom.primary], expected.key[0]);
      assert.equal(actual.layout.total[custom.secondary], expected.key[1]);
      assert.equal(actual.riskPieces, -expected.key[2]);
      const layout = actual.placements.map(a => ({...a, item: config.items.find(i => i.id === a.itemId),
        p: generatePlacements(config.board, config.items.find(i => i.id === a.itemId))
          .find(p => p.cells.join() === a.cells.join())}));
      assert.deepEqual(evaluate(layout, config.rules).total, actual.layout.total);
    }
  }
});

test('compiled channel denominators preserve mixed decimal and scientific-notation scoring', () => {
  for (const rate of [12.5, 0.00001, 33.33333333333333, 100]) {
    const custom = defaultCustom();
    custom.bounds[1] = {min: -10, max: 10};
    const config = {version: 1, board: {w: 3, h: 1, cells: [true, true, true]},
      optional: true, target: 'custom', custom,
      rules: {...defaultRules, receiver: rate, nodeAbsorb: rate, negativeAbsorb: rate},
      items: [item('a', [19.999999999, -3.125, 1e-20], ['receiver', 'negative']),
        item('b', [-9.99, 3.125, -1e-15], ['negative']), item('n', [0, 0, 0], [], 1, 'node')]};
    const expected = oracle(config);
    const actual = solve(config, exactClock());
    assert.equal(actual.proven, true);
    assert.deepEqual(actual.objectiveValues, expected.key.slice(0, 2));
  }
});
