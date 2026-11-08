/* Geometry, validation, scoring and search. No DOM dependencies.
 * Extension points: TRAITS / TYPE_RULES (config/game-rules.js) and the rules object. */
import {
  METRICS, SCHEMA_VERSION, SCORING_VERSION, SELECTION_VERSION, DEFAULT_RULES, TRAITS, TYPE_RULES,
  RULE_EDGE_MODES, RULE_STACK_MODES, RULE_PERCENT_KEYS, RULE_PERCENT_RANGE, RETIRED_RULE_KEYS,
  LEGACY_EDGE_MODES, LEGACY_STACK_MODES, RISK_TRAITS, LIMITS, EPSILON, MATCH_MODES,
} from '../config/game-rules.js';
import {MODULE_KINDS, UNOFFICIAL_KIND} from '../config/catalog.js';
import {SEARCH} from '../config/search.js';
import {tl} from '../i18n/index.js';

export {METRICS, SCORING_VERSION, SELECTION_VERSION, TYPE_RULES};
/** Kept under its historical name for callers and tests. */
export const TRAIT_RULES = TRAITS;
export const defaultRules = DEFAULT_RULES;

const AXES = METRICS.map((_, k) => k);
const NEIGHBOURS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const ROTATIONS = 4;
const PERCENT = 100n;

/* ---------- geometry ---------- */

export function normalize(cells) {
  const mx = Math.min(...cells.map(c => c[0]));
  const my = Math.min(...cells.map(c => c[1]));
  return cells.map(([x, y]) => [x - mx, y - my]).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
}

export function orientations(cells) {
  const seen = new Map();
  for (let flip = 0; flip < 2; flip++) {
    for (let r = 0; r < ROTATIONS; r++) {
      const oriented = normalize(cells.map(([x, y]) => {
        if (flip) x = -x;
        for (let i = 0; i < r; i++) [x, y] = [-y, x];
        return [x, y];
      }));
      const key = JSON.stringify(oriented);
      if (!seen.has(key)) seen.set(key, {cells: oriented, rotation: r * 90, flipped: !!flip});
    }
  }
  return [...seen.values()];
}

export function connected(cells) {
  if (!cells.length) return false;
  const keys = new Set(cells.map(c => c.join(',')));
  if (keys.size !== cells.length) return false;
  const seen = new Set();
  const todo = [cells[0]];
  while (todo.length) {
    const [x, y] = todo.pop();
    const key = [x, y].join(',');
    if (seen.has(key)) continue;
    seen.add(key);
    for (const [dx, dy] of NEIGHBOURS) {
      const next = [x + dx, y + dy].join(',');
      if (keys.has(next) && !seen.has(next)) todo.push([x + dx, y + dy]);
    }
  }
  return seen.size === cells.length;
}

const shapeKey = cells => JSON.stringify(normalize(cells));
/** True when `cells` is one of the allowed node shapes in any orientation. */
export function isNodeShape(cells) {
  const key = shapeKey(cells);
  return TYPE_RULES.node.shapes.some(shape => orientations(shape).some(o => JSON.stringify(o.cells) === key));
}

/* ---------- validation ---------- */

const isPercent = v => Number.isFinite(v) && v >= RULE_PERCENT_RANGE.min && v <= RULE_PERCENT_RANGE.max;

function validateBoard(board) {
  const sideOk = v => Number.isInteger(v) && v >= LIMITS.boardMinSide && v <= LIMITS.boardMaxSide;
  if (!board || !sideOk(board.w) || !sideOk(board.h) || !Array.isArray(board.cells) || board.cells.length !== board.w * board.h
    || board.cells.some(v => typeof v !== 'boolean') || !board.cells.some(Boolean)) {
    throw Error(tl('插槽需要 {0}–{1} 行列，且至少有一个可用格', LIMITS.boardMinSide, LIMITS.boardMaxSide));
  }
}

function validateItem(item, ids) {
  if (!item || typeof item.id !== 'string' || ids.has(item.id) || typeof item.name !== 'string'
    || item.name.length > LIMITS.maxNameLength || !TYPE_RULES[item.type]) {
    throw Error(tl('插入件名称、类型或 ID 无效'));
  }
  ids.add(item.id);
  const side = LIMITS.shapeEditorSide;
  if (!Array.isArray(item.shape) || item.shape.length > LIMITS.maxShapeCells
    || item.shape.some(c => !Array.isArray(c) || c.length !== 2 || c.some(v => !Number.isInteger(v) || v < 0 || v >= side))
    || !connected(item.shape)) {
    throw Error(tl('{0}：形状必须是 {1}×{2} 内共边相连的格子', item.name, side, side));
  }
  if (item.type === 'node' && !isNodeShape(item.shape)) throw Error(tl('节点只能是官方的 1×2（中）或 1×1（小）形状'));
  if (!Array.isArray(item.base) || item.base.length !== METRICS.length
    || item.base.some(v => !Number.isFinite(v) || Math.abs(v) > LIMITS.maxAbsBaseValue)) {
    throw Error(tl('属性必须为 -{0} 到 {1} 之间的数值', LIMITS.maxAbsBaseValue, LIMITS.maxAbsBaseValue));
  }
  if (!Array.isArray(item.traits) || new Set(item.traits).size !== item.traits.length
    || item.traits.some(t => !TRAITS[t]) || (item.type === 'node' && item.traits.length)) {
    throw Error(tl('存在无效词条'));
  }
  if (!Number.isInteger(item.qty) || item.qty < 1 || item.qty > LIMITS.maxStackQuantity) {
    throw Error(tl('每个堆叠数量需为 1–{0}', LIMITS.maxStackQuantity));
  }
  if (item.required !== undefined && typeof item.required !== 'boolean') throw Error(tl('必须添加标记需为布尔值'));
  if (item.locked !== undefined && typeof item.locked !== 'boolean') throw Error(tl('锁定标记需为布尔值'));
  if (item.locked && item.required) throw Error(tl('同一件不能同时必选和锁定排除'));
  const kindOk = item.kind === undefined || (item.kind === UNOFFICIAL_KIND ? item.type === 'module' : MODULE_KINDS[item.kind]?.type === item.type);
  if (!kindOk) {
    throw Error(tl('{0}：未知的官方模组种类', item.name));
  }
  if (item.learnCap !== undefined && (!item.traits?.includes('learning') || !Array.isArray(item.learnCap) || item.learnCap.length !== METRICS.length
    || item.learnCap.some(v => !Number.isFinite(v) || v < 0 || v > LIMITS.maxAbsBaseValue))) {
    throw Error(tl('{0}：自学习上限无效', item.name));
  }
  if (item.aliases !== undefined && (!Array.isArray(item.aliases)
    || item.aliases.some(n => typeof n !== 'string' || n.length > LIMITS.maxNameLength))) {
    throw Error(tl('历史名称无效'));
  }
}

function validateRules(rules) {
  if (!rules || !RULE_EDGE_MODES.includes(rules.edge) || !RULE_STACK_MODES.includes(rules.stack)
    || RULE_PERCENT_KEYS.some(k => !isPercent(rules[k]))) {
    throw Error(tl('规则设置无效'));
  }
}

export function validate(config) {
  if (!config || config.version !== SCHEMA_VERSION) throw Error(tl('配置版本不受支持（需要 version: {0}）', SCHEMA_VERSION));
  validateBoard(config.board);
  const {items} = config;
  if (!Array.isArray(items) || items.length > LIMITS.maxStacks) throw Error(tl('最多支持 {0} 个堆叠条目', LIMITS.maxStacks));
  const ids = new Set();
  let count = 0;
  for (const item of items) {
    validateItem(item, ids);
    count += item.qty;
  }
  if (count > LIMITS.maxTotalQuantity) throw Error(tl('候选件库存总数量不能超过 {0}', LIMITS.maxTotalQuantity));
  validateRules(config.rules);
  const targetOk = config.target === 'custom' || (Number.isInteger(config.target) && config.target >= 0 && config.target < METRICS.length);
  if (typeof config.optional !== 'boolean' || !targetOk) throw Error(tl('目标属性或冗余设置无效'));
  if (config.custom !== undefined) validateCustom(config.custom);
  if (config.nextAutoName !== undefined && (!Number.isSafeInteger(config.nextAutoName) || config.nextAutoName < 1)) {
    throw Error(tl('自动名称编号无效'));
  }
  resolveLockedPlacements(config);
  return config;
}

const has = (item, trait) => item.type === 'module' && item.traits.includes(trait);

/* ---------- placements ---------- */

export function generatePlacements(board, item) {
  const out = [];
  const available = (x, y) => x >= 0 && y >= 0 && x < board.w && y < board.h && board.cells[y * board.w + x];
  const xs = board.cells.flatMap((v, i) => (v ? [i % board.w] : []));
  const ys = board.cells.flatMap((v, i) => (v ? [Math.floor(i / board.w)] : []));
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  for (const orient of orientations(item.shape)) {
    const mw = Math.max(...orient.cells.map(c => c[0])) + 1;
    const mh = Math.max(...orient.cells.map(c => c[1])) + 1;
    for (let y = 0; y <= board.h - mh; y++) {
      for (let x = 0; x <= board.w - mw; x++) {
        const coords = orient.cells.map(([dx, dy]) => [x + dx, y + dy]);
        if (!coords.every(([cx, cy]) => available(cx, cy))) continue;
        const cells = coords.map(([cx, cy]) => cy * board.w + cx);
        let mask = 0n;
        let halo = 0n;
        for (const i of cells) mask |= 1n << BigInt(i);
        for (const [cx, cy] of coords) {
          for (const [dx, dy] of NEIGHBOURS) {
            if (available(cx + dx, cy + dy)) halo |= 1n << BigInt((cy + dy) * board.w + cx + dx);
          }
        }
        out.push({
          rotation: orient.rotation, flipped: orient.flipped, index: out.length, cells, mask,
          halo: halo & ~mask, x, y,
          left: coords.some(([cx]) => cx === minX),
          top: coords.some(([, cy]) => cy === minY),
        });
      }
    }
  }
  return out;
}

// Lock only existing inventory instances at validated legal cells/orientations.
export function resolveLockedPlacements(config) {
  const locks = config.lockedPlacements;
  if (locks === undefined) return [];
  if (!Array.isArray(locks) || locks.length > LIMITS.maxLockedPlacements) throw Error(tl('锁定布局格式无效'));
  const items = new Map(config.items.map(a => [a.id, a]));
  const cache = new Map();
  const seen = new Set();
  const out = [];
  let occupied = 0n;
  for (const lock of locks) {
    const item = items.get(lock?.itemId);
    const instances = item ? Array.from({length: item.qty}, (_, i) => `${item.id}:${i + 1}`) : [];
    if (!item || !instances.includes(lock.instance) || seen.has(lock.instance)) {
      throw Error(tl('锁定插入件不存在、数量不足或重复，请先解除锁定'));
    }
    if (!Array.isArray(lock.cells) || lock.cells.length !== item.shape.length || new Set(lock.cells).size !== lock.cells.length
      || lock.cells.some(c => !Number.isInteger(c) || c < 0 || c >= config.board.cells.length || !config.board.cells[c])) {
      throw Error(tl('锁定格子无效，请先解除锁定'));
    }
    if (!cache.has(item.id)) cache.set(item.id, generatePlacements(config.board, item));
    const mask = lock.cells.reduce((m, c) => m | (1n << BigInt(c)), 0n);
    const p = cache.get(item.id).find(q => q.mask === mask
      && (lock.rotation === undefined || q.rotation === lock.rotation)
      && (lock.flipped === undefined || q.flipped === lock.flipped));
    if (!p || (occupied & mask)) throw Error(tl('锁定插入件的形状、朝向或重叠状态无效，请先解除锁定'));
    occupied |= mask;
    seen.add(lock.instance);
    out.push({item, p, instance: lock.instance});
  }
  return out;
}

export const adjacent = (p, q) => (p.halo & q.mask) !== 0n;

/* ---------- exact arithmetic ----------
 * Exact rational arithmetic keeps 25 * 20% equal to 5, not 4.999999... .
 * BigInt division truncates toward zero for both signs. Only integer outputs
 * enter the search; fractional arithmetic is confined to exact rule evaluation. */
const Q_ZERO = [0n, 1n];
function rational(value) {
  const [mantissa, exponent = '0'] = String(value).toLowerCase().split('e');
  const decimals = (mantissa.split('.')[1] || '').length;
  const power = Number(exponent) - decimals;
  const numerator = BigInt(mantissa.replace('.', ''));
  return power >= 0 ? [numerator * 10n ** BigInt(power), 1n] : [numerator, 10n ** BigInt(-power)];
}
const qAdd = (a, b) => (a[1] === b[1] ? [a[0] + b[0], a[1]] : [a[0] * b[1] + b[0] * a[1], a[1] * b[1]]);
const qMul = (a, b) => [a[0] * b[0], a[1] * b[1]];
const qRate = value => {
  const q = rational(value);
  return [q[0], q[1] * PERCENT];
};
const qTrunc = q => Number(q[0] / q[1]);
const qValue = q => Number(q[0]) / Number(q[1]);
const zeroQ = () => AXES.map(() => Q_ZERO);

/* ---------- scoring ----------
 * Mirrors the game (Assembly-CSharp: ModuleEffectHelper). Each module keeps an
 * integer temp value that starts at its base; every effect then adds an integer:
 *   side / top mount:  temp += base * 20 / 100          (one call each, truncated each)
 *   receiver:          temp += base * (10 * nodes) / 100  (one call, truncated once)
 *   negative feedback: temp += sum(adjacent negative bases) / 4
 *   support node:      temp  = sum(adjacent module bases) / 5   (overwrites; node base unused)
 * C# integer division truncates toward zero. Neighbours are read by base value only,
 * so evaluation order never matters. */

const CHANNELS = 2; // 0: absorption (support node / negative feedback), 1: receiver
const zeroChannels = () => Array.from({length: CHANNELS}, zeroQ);

/** Own value: base plus each triggered mount truncated separately (node: 0, the game overwrites it). */
export function unary(item, p, rules) {
  if (item.type === 'node') return AXES.map(() => 0);
  const mounts = (has(item, 'left') && p.left ? 1 : 0) + (has(item, 'top') && p.top ? 1 : 0);
  const mount = qRate(rules.mount);
  return item.base.map(v => {
    const base = rational(v);
    return qTrunc(base) + mounts * qTrunc(qMul(base, mount));
  });
}

function absorptionBase(item, other) {
  if (other.type !== 'module') return AXES.map(() => 0);
  if (item.type === 'node') return other.base;
  return has(item, 'negative') ? other.base.map(v => Math.min(0, v)) : AXES.map(() => 0);
}

/** Exact (unrounded) contributions of `other` to `item`, per channel and axis. */
function channelTerms(item, other, rules) {
  const rate = qRate(item.type === 'node' ? rules.nodeAbsorb : rules.negativeAbsorb);
  const absorb = absorptionBase(item, other).map(v => qMul(rational(v), rate));
  const receive = other.type === 'node' && has(item, 'receiver')
    ? item.base.map(v => qMul(rational(v), qRate(rules.receiver)))
    : zeroQ();
  return [absorb, receive];
}

const truncChannels = acc => AXES.map(k => acc.reduce((s, ch) => s + qTrunc(ch[k]), 0));

// Convenience for a layout with exactly one neighbour, NOT an additive edge
// weight for layouts with several neighbours (every channel rounds its sum once).
export function received(item, p, other, rules) {
  return truncChannels(channelTerms(item, other, rules));
}

export function pair(a, p, b, q, rules) {
  if (!adjacent(p, q)) return AXES.map(() => 0);
  const x = received(a, p, b, rules);
  const y = received(b, q, a, rules);
  return x.map((v, k) => v + y[k]);
}

export function evaluate(layout, rules) {
  const rows = layout.map((a, i) => {
    const self = unary(a.item, a.p, rules);
    const boost = AXES.map(() => 0); // Retained in exported rows for compatibility; never applied again.
    const ownBase = a.item.type === 'node' ? AXES.map(() => 0) : a.item.base.map(v => qTrunc(rational(v)));
    const edge = self.map((v, k) => v - ownBase[k]);
    let raw = zeroQ();
    let acc = zeroChannels();
    let nodes = 0;
    const links = [];
    layout.forEach((b, j) => {
      if (i === j || !adjacent(a.p, b.p)) return;
      const base = absorptionBase(a.item, b.item);
      raw = raw.map((v, k) => qAdd(v, rational(base[k])));
      const t = channelTerms(a.item, b.item, rules);
      acc = acc.map((ch, c) => ch.map((v, k) => qAdd(v, t[c][k])));
      const absorbs = b.item.type === 'module' && (a.item.type === 'node' || has(a.item, 'negative'));
      const receives = has(a.item, 'receiver') && b.item.type === 'node';
      if (receives) nodes++;
      const kind = absorbs ? 'absorption' : receives ? 'receiver' : 'none';
      links.push({id: b.instance, name: b.item.name, kind, absorptionBase: base, gain: null});
    });
    const absorptionRate = a.item.type === 'node' ? rules.nodeAbsorb : has(a.item, 'negative') ? rules.negativeAbsorb : 0;
    const absorbed = acc[0].map(qTrunc);
    const receiver = acc[1].map(qTrunc);
    const neighbour = absorbed.map((v, k) => v + receiver[k]);
    return {
      instance: a.instance, itemId: a.item.id, name: a.item.name, type: a.item.type, cells: a.p.cells,
      rotation: a.p.rotation, flipped: a.p.flipped, base: a.item.base, self, boost, edge,
      absorptionBase: raw.map(qValue), absorptionRate, absorbed,
      receiverNodes: nodes, receiverRate: rules.receiver * nodes, receiver, neighbour,
      total: self.map((v, k) => v + neighbour[k]), left: a.p.left, top: a.p.top, links,
    };
  });
  return {rows, total: AXES.map(k => rows.reduce((s, row) => s + row.total[k], 0))};
}

/* ---------- custom targets & migration ---------- */

export const defaultCustom = () => ({
  bounds: METRICS.map(() => ({min: null, max: null})),
  primary: 0,
  secondary: 1,
});

/** Bounds produced by a match mode around `center` (null centre → unbounded). */
export function boundsFromMatch(mode, center) {
  if (center === null || center === undefined) return {min: null, max: null};
  const margin = MATCH_MODES[mode].margin;
  return {min: center - margin, max: center + margin};
}
/** A row may switch to a match mode when it has one bound, two equal bounds, or none. */
export const canStartMatch = b => (b.min === null) !== (b.max === null) || b.min === b.max;
/** Centre to start from: the single bound, the shared value, or empty. */
export const matchStartValue = b => b.min ?? b.max ?? null;

export function validateCustom(custom) {
  if (!custom || !Array.isArray(custom.bounds) || custom.bounds.length !== METRICS.length) throw Error(tl('自定义目标需要三项属性范围'));
  for (const k of AXES) {
    const b = custom.bounds[k];
    const bad = key => b[key] !== null && (!Number.isFinite(b[key]) || Math.abs(b[key]) > LIMITS.maxAbsBound);
    // `tolerance` is a retired field from older saves: accepted, ignored and removed on migration.
    if (!b || (b.tolerance !== undefined && typeof b.tolerance !== 'boolean') || ['min', 'max'].some(bad)) {
      throw Error(tl('{0}范围需为空或有效数字（绝对值不超过 {1}）', METRICS[k], LIMITS.maxAbsBound));
    }
    if (b.min !== null && b.max !== null && b.min > b.max) throw Error(tl('{0}下界不能高于上界', METRICS[k]));
    if (b.match !== undefined) {
      if (!MATCH_MODES[b.match] || !(b.center === null || (Number.isFinite(b.center) && Math.abs(b.center) <= LIMITS.maxAbsBound))) {
        throw Error(tl('{0}的匹配设置无效', METRICS[k]));
      }
      const derived = boundsFromMatch(b.match, b.center);
      if (derived.min !== b.min || derived.max !== b.max) throw Error(tl('{0}的上下界与匹配中间值不一致', METRICS[k]));
    }
  }
  const axisOk = v => Number.isInteger(v) && v >= 0 && v < METRICS.length;
  if (!axisOk(custom.primary) || !(custom.secondary === null || axisOk(custom.secondary)) || custom.primary === custom.secondary) {
    throw Error(tl('首要、次要优先属性不能相同'));
  }
  return custom;
}

// Migrate scoring metadata and legacy edges; preserve inventory and other settings.
export function migrateConfig(input) {
  const out = structuredClone(input);
  if (out && out.custom === undefined) out.custom = defaultCustom();
  if (LEGACY_EDGE_MODES.includes(out?.rules?.edge)) out.rules.edge = 'global';
  // The game only adds effects; the former multiplicative option is not part of it.
  if (LEGACY_STACK_MODES.includes(out?.rules?.stack)) out.rules.stack = 'add';
  if (out) out.scoringVersion = SCORING_VERSION;
  validate(out);
  // Retire obsolete computation switches without touching any entered item values.
  for (const key of RETIRED_RULE_KEYS) delete out.rules[key];
  for (const b of out.custom?.bounds ?? []) delete b.tolerance;
  if (out.selectionVersion !== SELECTION_VERSION && out.items.some(a => a.required)) out.legacySelectionReview = true;
  // Old positional locks were based on a mistaken interpretation. Convert only
  // explicitly recorded locked copies to excluded stock; never discard inventory.
  if (out.lockedPlacements?.length) {
    const counts = new Map();
    for (const l of out.lockedPlacements) counts.set(l.itemId, (counts.get(l.itemId) || 0) + 1);
    const ids = new Set(out.items.map(a => a.id));
    const moved = [];
    for (const item of out.items) {
      const n = counts.get(item.id) || 0;
      if (!n) continue;
      if (n === item.qty) {
        item.locked = true;
        item.required = false;
        continue;
      }
      let id = `${item.id}~excluded`;
      let i = 1;
      while (ids.has(id)) id = `${item.id}~excluded-${i++}`;
      ids.add(id);
      moved.push({...structuredClone(item), id, qty: n, locked: true, required: false});
      item.qty -= n;
    }
    out.items.push(...moved);
  }
  delete out.lockedPlacements;
  out.selectionVersion = SELECTION_VERSION;
  return validate(out);
}

export function effectiveBounds(custom) {
  return custom.bounds.map(b => ({
    min: b.min === null ? -Infinity : b.min,
    max: b.max === null ? Infinity : b.max,
  }));
}

export function withinBounds(total, bounds) {
  return bounds.every((b, k) => total[k] >= b.min - EPSILON && total[k] <= b.max + EPSILON);
}

export function comparePriority(a, b, primary, secondary) {
  if (!b) return 1;
  const d = a[primary] - b[primary];
  if (Math.abs(d) > EPSILON) return Math.sign(d);
  if (secondary !== null) {
    const s = a[secondary] - b[secondary];
    if (Math.abs(s) > EPSILON) return Math.sign(s);
  }
  return 0;
}

/* ---------- search ----------
 * Absorption is NOT pairwise additive. Search tracks exact unrounded
 * absorption per placed piece and applies changes to its rounded subtotal.
 * Bounds use signed per-edge marginal envelopes valid for every partial sum,
 * including zero crossings, rather than isolated rounded pair scores. A custom upper limit
 * is never checked against an incomplete total alone. Priority is lexicographic,
 * never a weighted sum: secondary matters only when primary ties (EPSILON). */
/** Number of pieces an optimisation would consider (locked stacks are excluded). */
export const searchQuantity = config => config.items.filter(item => !item.locked).reduce((n, item) => n + item.qty, 0);

export function solve(input, {limitMs = SEARCH.defaultLimitMs, onProgress = () => {}, now = () => performance.now(), random = Math.random,
  placementCache = null, initialLayouts = []} = {}) {
  const config = migrateConfig(input);
  if (searchQuantity(config) > LIMITS.maxSearchQuantity) {
    throw Error(tl('参与本次优化的候选件不能超过 {0} 件（当前 {1} 件），请锁定排除一部分', LIMITS.maxSearchQuantity, searchQuantity(config)));
  }
  const start = now();
  const rules = config.rules;
  const custom = config.target === 'custom';
  const primary = custom ? config.custom.primary : config.target;
  const secondary = custom ? config.custom.secondary : null;
  const ranges = custom ? effectiveBounds(config.custom) : METRICS.map(() => ({min: -Infinity, max: Infinity}));
  const capacity = config.board.cells.filter(Boolean).length;
  let visits = 0;
  let bestTotals = null;
  let bestLayout = null;
  // Tie-break after the target priorities: fewer modules with 退化 / 过载.
  let bestRisk = Infinity;
  const riskOf = layout => layout.reduce((n, a) => n + (a.risk ? 1 : 0), 0);
  let expired = false;
  let lastReport = start;
  let rootBounds = null;
  const add = (a, b) => a.map((v, k) => v + b[k]);

  const placementsWithValues = item => {
    const key = JSON.stringify([config.board.w, config.board.h, config.board.cells, normalize(item.shape)]);
    let placements = placementCache?.get(key);
    if (!placements) {
      placements = generatePlacements(config.board, item);
      placementCache?.set(key, placements);
    }
    return placements.map(p => ({...p, u: unary(item, p, rules)}));
  };
  const types = config.items.filter(item => !item.locked).map((item, type) => ({item, type, placements: placementsWithValues(item)}));
  const typeIndex = new Map(types.map((t, i) => [t.item.id, i]));
  const termTable = types.map(x => types.map(y => channelTerms(x.item, y.item, rules)));
  /** Exact contributions of piece y to piece x, per channel. */
  const terms = (x, y) => termTable[typeIndex.get(x.item.id)][typeIndex.get(y.item.id)];
  // Compile each receiver's channels to fixed denominators once. Search then
  // adds exact numerators instead of allocating nested rational pairs per edge.
  const gcd = (a, b) => { while (b) [a, b] = [b, a % b]; return a; };
  const denominators = types.map((_, i) => Array.from({length: CHANNELS * METRICS.length}, (_, slot) => {
    const c = Math.floor(slot / METRICS.length), k = slot % METRICS.length;
    return termTable[i].reduce((d, t) => d / gcd(d, t[c][k][1]) * t[c][k][1], 1n);
  }));
  const numerators = termTable.map((row, i) => row.map(t => t.flatMap((channel, c) =>
    channel.map((q, k) => q[0] * (denominators[i][c * METRICS.length + k] / q[1])))));
  const emptyAcc = () => Array(CHANNELS * METRICS.length).fill(0n);
  const addAcc = (acc, extra) => acc.map((v, i) => v + extra[i]);

  const pieces = [];
  for (const type of types) {
    for (let i = 0; i < type.item.qty; i++) {
      pieces.push({...type, instance: `${type.item.id}:${i + 1}`, copy: i,
        risk: type.item.traits.some(t => RISK_TRAITS.includes(t)),
        required: !config.optional || type.item.required === true, area: type.item.shape.length});
    }
  }

  const pairCache = new Map();
  function pairLimits(a, b) {
    const key = JSON.stringify([a.item.id, b.item.id]);
    if (pairCache.has(key)) return pairCache.get(key);
    const hi = AXES.map(() => 0);
    const lo = AXES.map(() => 0);
    // For any current sum S and absorption term t, trunc(S+t)-trunc(S)
    // has t's sign and magnitude at most ceil(abs(t)), even across zero.
    const envelope = q => {
      const n = q[0] < 0n ? -q[0] : q[0];
      const ceil = Number((n + q[1] - 1n) / q[1]);
      return q[0] < 0n ? {lo: -ceil, hi: 0} : {lo: 0, hi: ceil};
    };
    for (const [x, y] of [[a, b], [b, a]]) {
      for (const channel of terms(x, y)) {
        channel.forEach((q, k) => {
          const e = envelope(q);
          hi[k] += e.hi;
          lo[k] += e.lo;
        });
      }
    }
    const value = {hi, lo};
    pairCache.set(key, value);
    return value;
  }

  for (const a of pieces) {
    a.maxUnary = AXES.map(k => (a.placements.length ? Math.max(...a.placements.map(p => p.u[k])) : -Infinity));
    a.minUnary = AXES.map(k => (a.placements.length ? Math.min(...a.placements.map(p => p.u[k])) : Infinity));
    a.rank = a.maxUnary[primary] + pieces.reduce((s, b) => s + (a === b ? 0 : pairLimits(a, b).hi[primary] / 2), 0);
  }
  pieces.sort((a, b) => Number(b.required) - Number(a.required) || b.rank / b.area - a.rank / a.area
    || a.item.id.localeCompare(b.item.id) || a.copy - b.copy);
  const requiredCount = pieces.filter(a => a.required).length;
  const complete = layout => layout.reduce((n, a) => n + Number(a.required), 0) === requiredCount;
  const n = pieces.length;
  const pm = pieces.map(a => pieces.map(b => pairLimits(a, b)));
  const uiLayout = l => l.map(a => ({item: a.item, p: a.p, instance: a.instance}));

  const result = (done = false, phase = tl('精确搜索')) => ({
    done, phase, scoringVersion: SCORING_VERSION, custom, primary, secondary,
    feasible: bestLayout !== null,
    best: bestTotals ? bestTotals[primary] : null,
    objectiveValues: bestTotals ? [bestTotals[primary], ...(secondary === null ? [] : [bestTotals[secondary]])] : null,
    layout: bestLayout ? evaluate(uiLayout(bestLayout), rules) : null,
    riskPieces: bestLayout ? riskOf(bestLayout) : 0,
    placements: bestLayout ? bestLayout.map(a => ({instance: a.instance, itemId: a.item.id, cells: a.p.cells, rotation: a.p.rotation, flipped: a.p.flipped})) : [],
    visits, elapsedMs: now() - start, proven: done && !expired,
    upperBound: rootBounds && Number.isFinite(rootBounds.hi[primary]) ? Math.max(rootBounds.hi[primary], bestTotals?.[primary] ?? -Infinity) : null,
    constraints: custom ? ranges.map(b => ({min: Number.isFinite(b.min) ? b.min : null, max: Number.isFinite(b.max) ? b.max : null})) : null,
  });

  function save(layout, totals) {
    const order = comparePriority(totals, bestTotals, primary, secondary);
    if (order < 0 || !complete(layout) || !withinBounds(totals, ranges)) return;
    const risk = riskOf(layout);
    if (order > 0 || (order === 0 && risk < bestRisk)) {
      bestTotals = [...totals];
      bestLayout = layout.map(a => ({...a}));
      bestRisk = risk;
    }
  }

  const boundAxes = custom ? AXES : [primary];
  // Future edges belong half to each endpoint; edges to selected pieces belong
  // entirely to the future endpoint. Integer/half-integer updates are reversible.
  const potentialHi = pieces.map((a, i) => AXES.map(k => a.maxUnary[k]
    + pieces.reduce((s, b, j) => s + (i === j || !b.placements.length ? 0 : pm[i][j].hi[k] / 2), 0)));
  const potentialLo = pieces.map((a, i) => AXES.map(k => a.minUnary[k]
    + pieces.reduce((s, b, j) => s + (i === j || !b.placements.length ? 0 : pm[i][j].lo[k] / 2), 0)));
  function updatePotential(index, skipType, sign) {
    for (let removed = index; removed < n; removed++) {
      if (removed !== index && (!skipType || pieces[removed].item.id !== pieces[index].item.id)) continue;
      if (!pieces[removed].placements.length) continue;
      for (let i = index + 1; i < n; i++) {
        if (i === removed) continue;
        for (const k of boundAxes) {
          potentialHi[i][k] += sign * pm[i][removed].hi[k] / 2;
          if (custom) potentialLo[i][k] += sign * pm[i][removed].lo[k] / 2;
        }
      }
      if (!skipType) break;
    }
  }

  const boundValues = pieces.map(a => ({area: a.area, value: 0}));
  const boundOrder = [];
  const boundScratch = {hi: AXES.map(() => Infinity), lo: AXES.map(() => -Infinity)};
  function scalarBound(remaining, free, current, k, sign) {
    const vals = boundOrder;
    vals.length = 0;
    let sum = current;
    for (const i of remaining) {
      const value = sign === 1 ? potentialHi[i][k] : potentialLo[i][k];
      if (!config.optional) { sum += value; continue; }
      const a = boundValues[i];
      a.value = sign * value;
      vals.push(a);
    }
    if (!config.optional) return sum;
    // In mixed mode, relaxing mandatory inclusion gives a safe (looser) bound.
    // Inclusion is enforced independently by complete(), DFS and the heuristic.
    vals.sort((a, b) => b.value / b.area - a.value / a.area);
    let upper = sign * current;
    for (const a of vals) {
      if (a.value <= 0) continue;
      const used = Math.min(free, a.area);
      upper += a.value * used / a.area;
      free -= used;
      if (free <= 0) break;
    }
    return sign * upper;
  }

  function bounds(remaining, free, totals) {
    const {hi, lo} = boundScratch;
    for (const k of boundAxes) {
      hi[k] = scalarBound(remaining, free, totals[k], k, 1);
      if (custom) lo[k] = scalarBound(remaining, free, totals[k], k, -1);
    }
    return boundScratch;
  }

  const all = pieces.map((_, i) => i).filter(i => pieces[i].placements.length);
  const root = bounds(all, capacity, AXES.map(() => 0));
  rootBounds = {hi: [...root.hi], lo: [...root.lo]};
  if (config.optional) save([], AXES.map(() => 0));
  if (pieces.filter(p => p.required).reduce((s, p) => s + p.area, 0) > capacity || pieces.some(p => p.required && !p.placements.length)) {
    return result(true, tl('不可行'));
  }

  /** Can a completion of this branch still beat the best layout? Risk only grows as pieces are added. */
  function viable(b, risk = 0) {
    if (!ranges.every((r, k) => b.hi[k] >= r.min - EPSILON && b.lo[k] <= r.max + EPSILON)) return false;
    if (!bestTotals) return true;
    const high = Math.min(b.hi[primary], ranges[primary].max);
    if (high < bestTotals[primary] - EPSILON) return false;
    if (high > bestTotals[primary] + EPSILON) return true;
    const fewerRisk = risk < bestRisk;
    if (secondary === null) return fewerRisk;
    const second = Math.min(b.hi[secondary], ranges[secondary].max);
    if (second > bestTotals[secondary] + EPSILON) return true;
    return second >= bestTotals[secondary] - EPSILON && fewerRisk;
  }
  if (!viable(rootBounds)) return result(true, tl('搜索完成'));

  // Each placed piece carries its exact per-channel sums in `acc`; a new neighbour
  // changes a piece's score by the difference of the truncated sums.
  function delta(a, p, layout) {
    const d = [...p.u];
    const acc = emptyAcc();
    for (const b of layout) {
      if (!adjacent(p, b.p)) continue;
      const ownTerms = numerators[a.type][b.type];
      const otherTerms = numerators[b.type][a.type];
      const divisor = denominators[b.type];
      for (let slot = 0; slot < acc.length; slot++) {
        acc[slot] += ownTerms[slot];
        if (otherTerms[slot] === 0n) continue;
        d[slot % METRICS.length] += Number((b.acc[slot] + otherTerms[slot]) / divisor[slot]
          - b.acc[slot] / divisor[slot]);
      }
    }
    for (let slot = 0; slot < acc.length; slot++) {
      if (acc[slot] !== 0n) d[slot % METRICS.length] += Number(acc[slot] / denominators[a.type][slot]);
    }
    return {d, acc};
  }
  function append(layout, a) {
    const previous = [];
    for (const b of layout) {
      if (!adjacent(a.p, b.p)) continue;
      previous.push([b, b.acc]);
      b.acc = addAcc(b.acc, numerators[b.type][a.type]);
    }
    layout.push(a);
    return previous;
  }
  function restore(layout, previous) {
    layout.pop();
    for (const [b, acc] of previous) b.acc = acc;
  }
  function initializeAccumulators(layout) {
    for (const a of layout) {
      a.acc = emptyAcc();
      for (const b of layout) if (a !== b && adjacent(a.p, b.p)) a.acc = addAcc(a.acc, numerators[a.type][b.type]);
    }
  }

  const scales = AXES.map(k => Math.max(1, ...config.items.map(a => Math.abs(a.base[k]) * a.qty)));
  function fitness(total) {
    const penalty = ranges.reduce((s, r, k) => s + Math.max(0, r.min - total[k], total[k] - r.max) / scales[k], 0);
    return -penalty * SEARCH.violationWeight + total[primary] / scales[primary]
      + (secondary === null ? 0 : SEARCH.secondaryWeight * total[secondary] / scales[secondary]);
  }

  // Heuristic scores guide discovery only; all final comparisons use priorities.
  const heuristicEnd = start + Math.min(SEARCH.heuristicMaxMs, Math.max(SEARCH.heuristicMinMs, limitMs * SEARCH.heuristicShare));
  let iteration = 0;
  let repairLayout = null;
  let repairFitness = -Infinity;
  // Cache seeds have been mapped to the current inventory and legal placements.
  // Rebuild all scoring state; an old score or old proof is never used as a seed.
  const byInstance = new Map(pieces.map(a => [a.instance, a]));
  for (const seed of initialLayouts) {
    const layout = seed.map(a => ({...byInstance.get(a.instance), p: {...a.p, u: unary(a.item, a.p, rules)}}));
    initializeAccumulators(layout);
    const totals = evaluate(uiLayout(layout), rules).total;
    save(layout, totals);
    const f = fitness(totals);
    if (f > repairFitness) { repairFitness = f; repairLayout = layout; }
  }
  while (n && viable(rootBounds) && now() < heuristicEnd) {
    let layout = [];
    let mask = 0n;
    let totals = AXES.map(() => 0);
    const seed = bestLayout || repairLayout;
    if (seed && iteration % SEARCH.restartEvery !== 0) {
      layout = seed.filter(() => random() > SEARCH.repairDropRate).map(a => ({...a}));
      initializeAccumulators(layout);
      mask = layout.reduce((m, a) => m | a.p.mask, 0n);
      totals = evaluate(uiLayout(layout), rules).total;
    }
    const chosen = new Set(layout.map(a => a.instance));
    const rankScale = Math.max(1, Math.abs(rootBounds.hi[primary]));
    const order = pieces.filter(a => !chosen.has(a.instance))
      .map(a => ({a, key: random() + SEARCH.rankWeight * (Number.isFinite(a.rank) ? a.rank : 0) / rankScale}))
      .sort((a, b) => Number(b.a.required) - Number(a.a.required) || b.key - a.key)
      .map(x => x.a);
    let failed = false;
    for (const a of order) {
      if (now() - start >= limitMs) {
        expired = true;
        break;
      }
      let candidate = null;
      let quality = -Infinity;
      const currentFitness = fitness(totals);
      for (const p of a.placements) {
        // A large placement list must not postpone the time limit until the
        // next piece. Keep this check separate from the heuristic seed budget.
        if (now() - start >= limitMs) {
          expired = true;
          break;
        }
        if (mask & p.mask) continue;
        const {d, acc} = delta(a, p, layout);
        const q = fitness(add(totals, d)) + random() * SEARCH.placementJitter;
        if (q > quality) {
          quality = q;
          candidate = {...a, p, d, acc};
        }
      }
      if (!candidate) {
        if (a.required) {
          failed = true;
          break;
        }
        continue;
      }
      if (!a.required && fitness(add(totals, candidate.d)) < currentFitness && random() < SEARCH.skipWorseRate) continue;
      append(layout, candidate);
      mask |= candidate.p.mask;
      totals = add(totals, candidate.d);
    }
    if (!failed && complete(layout)) {
      save(layout, totals);
      if (!viable(rootBounds)) break;
      const f = fitness(totals);
      if (f > repairFitness) {
        repairFitness = f;
        repairLayout = layout.map(a => ({...a}));
      }
    }
    iteration++;
    visits++;
    if (now() - lastReport > SEARCH.progressIntervalMs) {
      onProgress(result(false, tl('快速寻找可行解')));
      lastReport = now();
    }
  }
  onProgress(result(false));

  const SKIPPED = -2; // lastByType marker: remaining copies of this type are skipped
  const selected = [];
  const lastByType = new Map();
  // Each recursion depth owns its buffers; children never overwrite parent work.
  const frames = pieces.map(a => ({remaining: [], candidates: [],
    slots: Array.from({length: a.placements.length}, () => ({}))}));
  let selectedRisk = 0;
  let selectedRequired = 0;
  let ticks = 0;
  function checkClock() {
    visits++;
    if ((ticks++ & SEARCH.clockCheckMask) === 0) {
      const time = now();
      if (time - start >= limitMs) {
        expired = true;
        return;
      }
      if (time - lastReport > SEARCH.progressIntervalMs) {
        onProgress(result(false));
        lastReport = time;
      }
    }
  }
  function dfs(index, mask, used, totals) {
    checkClock();
    if (expired) return;
    if (config.optional && selectedRequired === requiredCount) save(selected, totals);
    if (index === n) {
      save(selected, totals);
      return;
    }
    const frame = frames[index];
    const remaining = frame.remaining;
    remaining.length = 0;
    for (let j = index; j < n; j++) {
      if (lastByType.get(pieces[j].item.id) !== SKIPPED && pieces[j].placements.length) remaining.push(j);
    }
    if (remaining.reduce((s, i) => s + (pieces[i].required ? pieces[i].area : 0), 0) > capacity - used) return;
    if (!viable(bounds(remaining, capacity - used, totals), selectedRisk)) return;
    const a = pieces[index];
    const prev = lastByType.get(a.item.id);
    // The cheap bound above rejects most terminal branches. The last piece needs
    // neither sorted candidates nor accumulator updates to already selected pieces.
    if (index === n - 1) {
      if (prev === SKIPPED || used + a.area > capacity) return;
      for (const p of a.placements) {
        if ((mask & p.mask) || (prev !== undefined && p.index <= prev)) continue;
        checkClock();
        if (expired) return;
        const {d, acc} = delta(a, p, selected);
        const trial = add(totals, d);
        if (comparePriority(trial, bestTotals, primary, secondary) < 0) continue;
        selected.push({...a, p, acc});
        save(selected, trial);
        selected.pop();
      }
      return;
    }
    if (prev !== SKIPPED && used + a.area <= capacity) {
      const candidates = frame.candidates;
      candidates.length = 0;
      for (const p of a.placements) {
        if (!(mask & p.mask) && (prev === undefined || p.index > prev)) {
          const {d, acc} = delta(a, p, selected);
          const candidate = frame.slots[candidates.length];
          Object.assign(candidate, {p, d, acc, f: fitness(add(totals, d))});
          candidates.push(candidate);
        }
      }
      candidates.sort((x, y) => y.f - x.f);
      for (const {p, d, acc} of candidates) {
        const previous = append(selected, {...a, p, acc});
        selectedRisk += Number(a.risk);
        selectedRequired += Number(a.required);
        lastByType.set(a.item.id, p.index);
        updatePotential(index, false, 1);
        dfs(index + 1, mask | p.mask, used + a.area, add(totals, d));
        updatePotential(index, false, -1);
        restore(selected, previous);
        selectedRisk -= Number(a.risk);
        selectedRequired -= Number(a.required);
        if (expired) break;
      }
    }
    if (prev === undefined) lastByType.delete(a.item.id);
    else lastByType.set(a.item.id, prev);
    if (!a.required && !expired) {
      lastByType.set(a.item.id, SKIPPED);
      if (prev !== SKIPPED) updatePotential(index, true, -1);
      dfs(index + 1, mask, used, totals);
      if (prev !== SKIPPED) updatePotential(index, true, 1);
      if (prev === undefined) lastByType.delete(a.item.id);
      else lastByType.set(a.item.id, prev);
    }
  }
  if (!expired) dfs(0, 0n, 0, AXES.map(() => 0));
  return result(true, expired ? tl('已到时间上限') : tl('搜索完成'));
}
