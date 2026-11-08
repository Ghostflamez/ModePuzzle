// Reproducible synthetic cases; no game saves or assets. Timing is informational,
// while objective, proof and visit counts allow deterministic comparisons.
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {Session} from 'node:inspector';
import {performance} from 'node:perf_hooks';

const revision = process.argv.find(a => a.startsWith('--revision='))?.split('=')[1];
const engineUrl = new URL('../src/core/engine.js', import.meta.url);
let source = revision ? execFileSync('git', ['show', `${revision}:src/core/engine.js`], {encoding: 'utf8'})
  : readFileSync(engineUrl, 'utf8');
source = source.replace(/from '([^']+)'/g, (_, path) => `from '${new URL(path, engineUrl).href}'`);
const {solve, defaultRules, defaultCustom} = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const piece = (id, base, traits = [], shape = [[0, 0]], qty = 1, type = 'module') =>
  ({id, name: id, base, traits, shape, qty, type});
const config = (w, h, items, extra = {}) => ({version: 1, board: {w, h, cells: Array(w * h).fill(true)},
  rules: {...defaultRules}, target: 0, optional: true, items, ...extra});
const mixed = [piece('a', [19, -7, 5], ['receiver', 'negative'], [[0, 0]], 2),
  piece('b', [-9, 13, 4], ['negative', 'top']), piece('n', [0, 0, 0], [], [[0, 0], [1, 0]], 1, 'node')];
const custom = defaultCustom();
custom.bounds[1] = {min: 0, max: 20};
const cases = [
  ['signed-duplicates', config(4, 2, mixed)],
  ['constrained-fractions', config(4, 2, mixed, {target: 'custom', custom,
    rules: {...defaultRules, nodeAbsorb: 12.5, negativeAbsorb: 37.5}})],
  ['shape-packing', config(4, 3, [piece('a', [11, -3, 0], ['top'], [[0, 0], [1, 0], [0, 1]], 2),
    piece('b', [8, 0, 0], ['left'], [[0, 0], [1, 0]], 2)], {optional: false})],
  ['crowded-bay', config(7, 5, Array.from({length: 30}, (_, i) =>
    i % 5 === 0 ? piece(`n${i}`, [0, 0, 0], [], [[0, 0], [1, 0]], 1, 'node') :
      piece(`m${i}`, [i % 19 - 4, i % 13 - 3, 0], i % 3 ? ['top'] : ['negative', 'receiver'],
        [[0, 0], [1, 0], [0, 1]])))],
];
const options = timed => {
  let calls = 0, state = 42;
  return {limitMs: timed ? 300 : 1e9,
    now: timed ? () => performance.now() : () => calls++ === 0 ? 0 : 2000,
    random: () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32)};
};
const session = new Session();
const post = (method, params = {}) => new Promise((resolve, reject) =>
  session.post(method, params, (error, value) => error ? reject(error) : resolve(value)));
if (process.argv.includes('--profile')) {
  session.connect();
  await post('Profiler.enable');
  await post('Profiler.start');
}
for (const [name, c] of cases) {
  const timed = name === 'crowded-bay';
  solve(c, options(timed)); // warm up
  const samples = [];
  let result;
  for (let i = 0; i < 5; i++) {
    const start = performance.now();
    result = solve(c, options(timed));
    samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);
  console.log(JSON.stringify({case: name, medianMs: +samples[2].toFixed(2), visits: result.visits,
    objective: result.objectiveValues, proven: result.proven}));
}
if (process.argv.includes('--profile')) {
  const {profile} = await post('Profiler.stop');
  const names = new Map(profile.nodes.map(n => [n.id, n.callFrame.functionName || '(anonymous)']));
  const counts = new Map();
  for (const id of profile.samples || []) counts.set(names.get(id), (counts.get(names.get(id)) || 0) + 1);
  console.log('CPU samples:', [...counts].sort((a, b) => b[1] - a[1]).slice(0, 15));
  session.disconnect();
}
