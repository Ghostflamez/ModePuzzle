import test from 'node:test';
import assert from 'node:assert/strict';
import {solve, searchQuantity, defaultRules, validate} from '../src/core/engine.js';
import {LIMITS} from '../src/config/game-rules.js';
import {applySearchLimit} from '../src/core/machine-view.js';
import {steady} from './clock.js';

const config = quantity => ({version: 1, board: {w: 1, h: 1, cells: [true]},
  rules: {...defaultRules}, target: 0, optional: true,
  items: Array.from({length: quantity}, (_, i) => ({id: `m${i}`, name: `m${i}`,
    type: 'module', shape: [[0, 0]], base: [i + 1, 0, 0], qty: 1, traits: []}))});

test('new search limit accepts 150 pieces and still proves a known optimum', () => {
  assert.equal(LIMITS.maxSearchQuantity, 150);
  const c = config(LIMITS.maxSearchQuantity);
  const result = solve(c, {...steady(), random: () => .5});
  assert.equal(result.best, LIMITS.maxSearchQuantity);
  assert.equal(result.proven, true);
  assert.equal(result.placements.length, 1);
});

test('inventory may exceed search limit, but only eligible pieces count towards 150', () => {
  const c = config(LIMITS.maxSearchQuantity + 1);
  assert.doesNotThrow(() => validate(c));
  assert.throws(() => solve(c), /150/);
  c.items[0].locked = true;
  assert.equal(searchQuantity(c), LIMITS.maxSearchQuantity);
  assert.doesNotThrow(() => solve(c, {limitMs: 0}));
});

test('automatic risk exclusion follows new threshold and preserves required pieces', () => {
  const c = config(LIMITS.maxSearchQuantity);
  c.items[0].traits = ['overvolted'];
  assert.equal(applySearchLimit(c, LIMITS.maxSearchQuantity).excludedRisk, 0);
  c.items.push({...c.items[0], id: 'extra', required: true});
  const limited = applySearchLimit(c, LIMITS.maxSearchQuantity);
  assert.equal(limited.excludedRisk, 1);
  assert.equal(limited.count, LIMITS.maxSearchQuantity);
  assert.equal(limited.config.items.find(a => a.id === 'extra').required, true);
  assert.notEqual(limited.config.items.find(a => a.id === 'extra').locked, true);
});
