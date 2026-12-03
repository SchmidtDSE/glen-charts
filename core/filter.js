/**
 * Leaderboard filters: conditions on per-area fields that decide which areas
 * are ranked. A filter is a list of groups that must all hold; a group holds
 * when any one of its conditions does. So [[a], [b, c]] reads "a, and b or c",
 * the form of most screening rules ("no contract, and 10% of a herd or half
 * its area in winter range").
 *
 * A condition is { f: field, op, v }:
 *   numeric ops  ge gt le lt eq ne, v a number; an area with no value fails
 *   text ops     in nin, v a list of strings
 *
 * The fields come from one precomputed query with one row per area
 * (leaderboard.filter.theme / query); see leaderboard.js for the config.
 */

export const NUM_OPS = { ge: '≥', gt: '>', le: '≤', lt: '<', eq: '=', ne: '≠' };
export const TEXT_OPS = { in: 'is one of', nin: 'is not one of' };

/** Whether one area's field values pass `groups`. An empty filter passes everything. */
export function passes(groups, facts) {
    if (!groups?.length) return true;
    return groups.every(g => !g.length || g.some(c => test(c, facts?.[c.f])));
}

function test(c, x) {
    if (c.op === 'in' || c.op === 'nin') {
        const has = (c.v || []).map(String).includes(x === null || x === undefined ? '' : String(x));
        return c.op === 'in' ? has : !has;
    }
    if (x === null || x === undefined || x === '') return false;
    const a = Number(x), b = Number(c.v);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
    switch (c.op) {
        case 'ge': return a >= b;
        case 'gt': return a > b;
        case 'le': return a <= b;
        case 'lt': return a < b;
        case 'eq': return a === b;
        case 'ne': return a !== b;
        default: return true;
    }
}

const OP_ALIASES = { '>=': 'ge', '>': 'gt', '<=': 'le', '<': 'lt', '=': 'eq', '==': 'eq', '!=': 'ne', in: 'in', nin: 'nin', 'not in': 'nin' };

/**
 * Groups from config: [[[field, op, value], ...], ...] with ops written as
 * ">=", "<", "in" and so on, or already as { f, op, v }. Conditions on fields
 * the config does not declare are dropped.
 */
export function fromConfig(groups, fields) {
    const known = new Map((fields || []).map(f => [f.field, f]));
    return (groups || []).map(g => g.map(c => {
        const [f, op, v] = Array.isArray(c) ? c : [c.f, c.op, c.v];
        const o = OP_ALIASES[op] || op;
        const fd = known.get(f);
        if (!fd) return null;
        return normalize({ f, op: o, v }, fd);
    }).filter(Boolean)).filter(g => g.length);
}

/** A condition made consistent with its field's type: text fields take in/nin and a list, numeric fields a number. */
export function normalize(c, field) {
    if (field?.type === 'text') {
        const op = c.op === 'nin' ? 'nin' : 'in';
        return { f: c.f, op, v: (Array.isArray(c.v) ? c.v : c.v === undefined || c.v === null || c.v === '' ? [] : [c.v]).map(String) };
    }
    const op = NUM_OPS[c.op] ? c.op : 'ge';
    const n = Number(c.v);
    return { f: c.f, op, v: Number.isFinite(n) ? n : 0 };
}

/* ------------------------------------------------------- link string */

// "f.ge.10,g.lt.5|t.in.Upper%20Green~Absaroka%20Front": groups by "|", conditions by ",",
// list values by "~", each value URI-encoded so none of ;=|,.~ can appear in it.

export function toString(groups) {
    return (groups || []).filter(g => g.length).map(g => g.map(c => {
        const v = Array.isArray(c.v) ? c.v.map(enc).join('~') : enc(String(c.v));
        return `${c.f}.${c.op}.${v}`;
    }).join(',')).join('|');
}

export function fromString(str, fields) {
    if (!str) return [];
    const known = new Map((fields || []).map(f => [f.field, f]));
    return String(str).split('|').map(g => g.split(',').map(part => {
        const m = /^(.+?)\.(ge|gt|le|lt|eq|ne|in|nin)\.(.*)$/.exec(part);
        if (!m) return null;
        const fd = known.get(m[1]);
        if (!fd) return null;
        const v = m[2] === 'in' || m[2] === 'nin' ? (m[3] ? m[3].split('~').map(dec) : []) : Number(dec(m[3]));
        return normalize({ f: m[1], op: m[2], v }, fd);
    }).filter(Boolean)).filter(g => g.length);
}

const enc = s => encodeURIComponent(s).replace(/\./g, '%2E').replace(/~/g, '%7E');
const dec = s => { try { return decodeURIComponent(s); } catch { return s; } };

export const sameFilter = (a, b) => toString(a) === toString(b);

/** "Priority area is one of Upper Green; and herd ≥ 10 or winter range ≥ 50" for notes and CSV headers. */
export function describe(groups, fields, fmtValue = (v) => String(v)) {
    const byId = new Map((fields || []).map(f => [f.field, f]));
    return (groups || []).filter(g => g.length).map(g => g.map(c => {
        const fd = byId.get(c.f) || { label: c.f };
        if (c.op === 'in' || c.op === 'nin') return `${fd.label} ${TEXT_OPS[c.op]} ${c.v.join(', ') || 'nothing'}`;
        return `${fd.label} ${NUM_OPS[c.op]} ${fmtValue(c.v, fd)}`;
    }).join(' or ')).join('; and ');
}

/* --------------------------------------------------------------- area */

/**
 * Whether a point [lon, lat] lies in any of the Polygon or MultiPolygon
 * geometries (even-odd rule, so holes are respected).
 */
export function inArea(geoms, pt) {
    if (!pt || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1])) return false;
    return (geoms || []).some(g => (g.type === 'MultiPolygon' ? g.coordinates : [g.coordinates]).some(rings => {
        let inside = false;
        for (const ring of rings) if (inRing(ring, pt)) inside = !inside;
        return inside;
    }));
}

function inRing(ring, [x, y]) {
    let c = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i], [xj, yj] = ring[j];
        if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
    }
    return c;
}

/** An area's point for the area filter: its list row's x and y when given, else the middle of its box. */
export function pointOf(f) {
    const n = k => Number(f?.[k]);
    if (Number.isFinite(n('x')) && Number.isFinite(n('y'))) return [n('x'), n('y')];
    if ([n('xmin'), n('xmax'), n('ymin'), n('ymax')].every(Number.isFinite)) return [(n('xmin') + n('xmax')) / 2, (n('ymin') + n('ymax')) / 2];
    return null;
}

/* ------------------------------------------------------------- slider */

/** Slider position (0–1000) for a value of a field with min, max and an optional log scale, and back. */
export function toSlider(v, fd) {
    const [a, b] = sliderSpan(fd);
    if (b === a) return 0;
    const t = fd.scale === 'log' ? Math.log10(Math.max(0, v) + 1) : v;
    return Math.round(Math.max(0, Math.min(1, (t - a) / (b - a))) * 1000);
}

export function fromSlider(pos, fd) {
    const [a, b] = sliderSpan(fd);
    const t = a + (b - a) * (pos / 1000);
    const v = fd.scale === 'log' ? 10 ** t - 1 : t;
    return niceRound(v);
}

function sliderSpan(fd) {
    const lo = Number(fd.min ?? 0), hi = Number(fd.max ?? 0);
    return fd.scale === 'log' ? [Math.log10(Math.max(0, lo) + 1), Math.log10(Math.max(0, hi) + 1)] : [lo, hi];
}

/** Two significant figures for large values, one decimal place below 10: slider stops read as round numbers. */
export function niceRound(v) {
    if (!Number.isFinite(v)) return 0;
    const a = Math.abs(v);
    if (a < 10) return Math.round(v * 10) / 10;
    const p = 10 ** (Math.floor(Math.log10(a)) - 1);
    return Math.round(v / p) * p;
}
