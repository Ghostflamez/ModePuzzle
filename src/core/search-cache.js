import {SEARCH_CACHE} from '../config/cache.js';
import {SCORING_VERSION, SELECTION_VERSION, RISK_TRAITS, RULE_PERCENT_KEYS} from '../config/game-rules.js';
import {normalize, migrateConfig, evaluate, generatePlacements, solve} from './engine.js';
import {tl} from '../i18n/index.js';

const byteLength = text => new TextEncoder().encode(text).length;
// Integrity check for accidental truncation/corruption, not a security boundary.
const checksum = text => {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0).toString(16);
};
const version = `${SEARCH_CACHE.version}/${SCORING_VERSION}/${SELECTION_VERSION}`;
const boardKey = board => [board.w, board.h, board.cells];
const rulesKey = rules => [rules.edge, rules.stack, ...RULE_PERCENT_KEYS.map(k => rules[k])];
const pieceKey = item => JSON.stringify([item.type, normalize(item.shape), item.base,
  ['left', 'top', 'negative', 'receiver'].filter(t => item.traits.includes(t)),
  item.traits.some(t => RISK_TRAITS.includes(t))]);

/** IDs, names, save timestamps and stack boundaries do not define the problem. */
export function searchIdentity(input) {
  const config = migrateConfig(input);
  const groups = new Map();
  for (const item of config.items.filter(a => !a.locked)) {
    const key = JSON.stringify([pieceKey(item), !config.optional || item.required === true]);
    groups.set(key, (groups.get(key) || 0) + item.qty);
  }
  const problem = JSON.stringify([version, boardKey(config.board), rulesKey(config.rules), config.optional,
    config.target === 'custom' ? ['custom', config.custom.primary, config.custom.secondary,
      config.custom.bounds.map(b => [b.min, b.max])] : config.target,
    [...groups].sort(([a], [b]) => a.localeCompare(b)), config.lockedPlacements || []]);
  // Different goals/inventories can share legal seeds on the same board/rules.
  const family = JSON.stringify([version, boardKey(config.board), rulesKey(config.rules)]);
  return {config, problem, family};
}

/** Bounded LRU snapshot. Values are serializable and never include user saves. */
export class SearchCache {
  constructor(raw = null, {now = Date.now, limits = SEARCH_CACHE} = {}) {
    this.now = now;
    this.limits = limits;
    this.entries = new Map();
    this.geometryHits = 0;
    this.geometryMisses = 0;
    this.resultHits = 0;
    try {
      if (typeof raw !== 'string' || byteLength(raw) > limits.maxBytes) return;
      const envelope = JSON.parse(raw);
      if (envelope.checksum !== checksum(envelope.payload)) return;
      const payload = JSON.parse(envelope.payload);
      if (payload.version !== version || !Array.isArray(payload.entries)) return;
      for (const entry of payload.entries) {
        if (!entry || !['geometry', 'solution'].includes(entry.kind) || typeof entry.key !== 'string'
          || !Number.isFinite(entry.used) || entry.used > now() || now() - entry.used > limits.maxAgeMs
          || !entry.value || typeof entry.value !== 'object') continue;
        this.entries.set(`${entry.kind}:${entry.key}`, entry);
      }
      this.prune();
    } catch { this.entries.clear(); }
  }

  prune() {
    const time = this.now();
    const entries = [...this.entries.values()].sort((a, b) => a.used - b.used);
    let solutions = entries.filter(e => e.kind === 'solution').length;
    for (const e of entries) {
      if (time - e.used > this.limits.maxAgeMs || this.entries.size > this.limits.maxEntries
        || (e.kind === 'solution' && solutions > this.limits.maxSolutions)) {
        this.entries.delete(`${e.kind}:${e.key}`);
        if (e.kind === 'solution') solutions--;
      }
    }
  }

  get(kind, key) {
    const entry = this.entries.get(`${kind}:${key}`);
    if (!entry || this.now() - entry.used > this.limits.maxAgeMs) return null;
    entry.used = this.now();
    this.entries.delete(`${kind}:${key}`);
    this.entries.set(`${kind}:${key}`, entry);
    return structuredClone(entry.value);
  }

  put(kind, key, value) {
    const entry = {kind, key, value: structuredClone(value), used: this.now()};
    if (byteLength(JSON.stringify(entry)) > this.limits.maxBytes) return;
    this.entries.delete(`${kind}:${key}`);
    this.entries.set(`${kind}:${key}`, entry);
    this.prune();
  }

  // Interface consumed by engine.js. Geometry values do not include item scores.
  placements() {
    return {
      get: key => {
        const value = this.get('geometry', key);
        if (!value) { this.geometryMisses++; return null; }
        try {
          const placements = value.map(p => ({...p, mask: BigInt(p.mask), halo: BigInt(p.halo)}));
          this.geometryHits++;
          return placements;
        } catch { this.geometryMisses++; return null; }
      },
      set: (key, placements) => this.put('geometry', key,
        placements.map(p => ({...p, mask: String(p.mask), halo: String(p.halo)}))),
    };
  }

  seeds(family) {
    this.prune();
    return [...this.entries.values()].filter(e => e.kind === 'solution' && e.value.family === family)
      .sort((a, b) => b.used - a.used).slice(0, 4).map(e => structuredClone(e.value));
  }

  snapshot() {
    this.prune();
    // Count escaped entry bytes once instead of serializing the whole snapshot
    // repeatedly during eviction. One extra separator byte per entry is safe.
    const entries = [...this.entries.values()].sort((a, b) => a.used - b.used);
    const sizes = entries.map(e => byteLength(JSON.stringify(JSON.stringify(e))) - 2 + 1);
    let bytes = byteLength(JSON.stringify({payload: JSON.stringify({version, entries: []}), checksum: 'ffffffff'}))
      + sizes.reduce((sum, size) => sum + size, 0);
    for (let i = 0; bytes > this.limits.maxBytes && i < entries.length; i++) {
      this.entries.delete(`${entries[i].kind}:${entries[i].key}`);
      bytes -= sizes[i];
    }
    const payload = JSON.stringify({version, entries: [...this.entries.values()]});
    return JSON.stringify({payload, checksum: checksum(payload)});
  }
}

export function rememberSearchResult(input, result, cache) {
  if (!result?.feasible || !result.layout || !Array.isArray(result.placements)) return;
  const {config, problem, family} = searchIdentity(input);
  if (config.lockedPlacements?.length) return;
  cache.put('solution', problem, {family, proven: result.proven === true, feasible: true,
    total: result.layout.total, layout: encodeLayout(config, result.placements),
    upperBound: result.upperBound});
}

function encodeLayout(config, placements) {
  const items = new Map(config.items.map(a => [a.id, a]));
  return placements.map(p => ({piece: pieceKey(items.get(p.itemId)),
    required: !config.optional || items.get(p.itemId).required === true,
    cells: p.cells, rotation: p.rotation, flipped: p.flipped}));
}

/** Remap content to current inventory IDs, then validate every pose and overlap.
 * Partial seeds can discard unavailable copies; exact hits must match everything. */
function decodeLayout(config, encoded, partial = false) {
  if (!Array.isArray(encoded)) return null;
  const remaining = config.items.filter(a => !a.locked).map(item => ({item, copy: 0, key: pieceKey(item)}));
  const layout = [];
  const generated = new Map();
  let mask = 0n;
  for (const entry of encoded) {
    const matches = remaining.filter(a => a.key === entry.piece && a.copy < a.item.qty);
    const found = matches.find(a => (!config.optional || a.item.required === true) === entry.required)
      || (partial ? matches[0] : null);
    if (!found) { if (partial) continue; return null; }
    if (!generated.has(found.item.id)) generated.set(found.item.id, generatePlacements(config.board, found.item));
    const p = generated.get(found.item.id).find(p => p.rotation === entry.rotation && p.flipped === entry.flipped
      && Array.isArray(entry.cells) && p.cells.length === entry.cells.length && p.cells.every((c, i) => c === entry.cells[i]));
    if (!p || (mask & p.mask)) return null;
    mask |= p.mask;
    layout.push({item: found.item, instance: `${found.item.id}:${++found.copy}`, p});
  }
  if (!partial && remaining.some(a => (!config.optional || a.item.required) && a.copy !== a.item.qty)) return null;
  return layout;
}

/** Exact cache hits return rebuilt UI rows; weaker hits are only heuristic seeds. */
export function solveWithCache(input, cache, options = {}) {
  const {config, problem, family} = searchIdentity(input);
  const start = performance.now();
  const cached = cache.get('solution', problem);
  if (cached?.proven && !config.lockedPlacements?.length && cached.feasible) {
    const layout = decodeLayout(config, cached.layout);
    if (layout) {
      const scored = evaluate(layout, config.rules);
      const bounds = config.target === 'custom' ? config.custom.bounds : [];
      if (scored.total.every((v, k) => v === cached.total[k]) && bounds.every((b, k) =>
        (b.min === null || scored.total[k] >= b.min) && (b.max === null || scored.total[k] <= b.max))) {
        cache.resultHits++;
        const primary = config.target === 'custom' ? config.custom.primary : config.target;
        const secondary = config.target === 'custom' ? config.custom.secondary : null;
        return {done: true, phase: tl('搜索完成'), scoringVersion: SCORING_VERSION,
          custom: config.target === 'custom', primary, secondary, feasible: true, proven: true,
          best: scored.total[primary], objectiveValues: [scored.total[primary], ...(secondary === null ? [] : [scored.total[secondary]])],
          layout: scored, riskPieces: layout.filter(a => a.item.traits.some(t => RISK_TRAITS.includes(t))).length,
          placements: layout.map(a => ({instance: a.instance, itemId: a.item.id, cells: a.p.cells,
            rotation: a.p.rotation, flipped: a.p.flipped})),
          visits: 0, elapsedMs: performance.now() - start,
          upperBound: cached.upperBound, constraints: config.target === 'custom' ? bounds.map(b => ({min: b.min, max: b.max})) : null,
          cache: {resultHit: true, geometryHits: 0, seeds: 0}};
      }
    }
  }
  const seeds = cache.seeds(family).map(entry => decodeLayout(config, entry.layout, true)).filter(Boolean);
  const result = solve(config, {...options, placementCache: cache.placements(), initialLayouts: seeds});
  if (result.feasible && !config.lockedPlacements?.length) {
    rememberSearchResult(config, result, cache);
  }
  return {...result, cache: {resultHit: false, geometryHits: cache.geometryHits, seeds: seeds.length}};
}
