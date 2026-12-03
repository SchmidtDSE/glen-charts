// node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as F from '../core/filter.js';
import { score, parseState, defaultState } from '../core/leaderboard.js';

const fields = [
    { field: 'herd', label: 'Herd' },
    { field: 'winter', label: 'Winter range' },
    { field: 'gcrp', label: 'Grassland CRP' },
    { field: 'area', label: 'Priority area', type: 'text' },
    { field: 'cost', label: 'Cost', scale: 'log', min: 0, max: 1e8 },
];

test('passes: groups must all hold, any condition in a group will do', () => {
    const g = F.fromConfig([[['gcrp', '<', 5]], [['herd', '>=', 10], ['winter', '>=', 50]]], fields);
    assert.equal(F.passes(g, { gcrp: 0, herd: 12, winter: 0 }), true);
    assert.equal(F.passes(g, { gcrp: 0, herd: 0, winter: 60 }), true);
    assert.equal(F.passes(g, { gcrp: 0, herd: 0, winter: 10 }), false);
    assert.equal(F.passes(g, { gcrp: 9, herd: 50, winter: 90 }), false);
    assert.equal(F.passes([], {}), true);
});

test('missing numbers fail; text fields test membership', () => {
    const g = F.fromConfig([[['herd', '>=', 0]]], fields);
    assert.equal(F.passes(g, { herd: null }), false);
    const t = F.fromConfig([[['area', 'in', ['Upper Green', 'Absaroka Front']]]], fields);
    assert.equal(F.passes(t, { area: 'Upper Green' }), true);
    assert.equal(F.passes(t, { area: 'Upper Wind River' }), false);
    const n = F.fromConfig([[['area', 'nin', ['Upper Green']]]], fields);
    assert.equal(F.passes(n, { area: 'Upper Wind River' }), true);
});

test('fromConfig drops unknown fields and normalises ops', () => {
    const g = F.fromConfig([[['nope', '>', 1], ['herd', '>', 1]], [['nope', '<', 2]]], fields);
    assert.deepEqual(g, [[{ f: 'herd', op: 'gt', v: 1 }]]);
});

test('link string round-trips, values with separators included', () => {
    const g = F.fromConfig([[['area', 'in', ['Upper Green', 'A.B~C|D,E;F=G']]], [['herd', '>=', 10.5], ['winter', '!=', -3]]], fields);
    const s = F.toString(g);
    assert.ok(!/[;=]/.test(s));
    assert.deepEqual(F.fromString(s, fields), g);
    assert.deepEqual(F.fromString('', fields), []);
});

test('state string keeps the filter, an empty filter included', () => {
    const spec = { pillars: [], filter: { fields, presets: [{ id: 'p', groups: [[['herd', '>=', 10]]] }], default: 'p' } };
    assert.deepEqual(defaultState(spec).filter, [[{ f: 'herd', op: 'ge', v: 10 }]]);
    assert.deepEqual(parseState(spec, 'filter=').filter, []);
    assert.deepEqual(parseState(spec, 'filter=gcrp.lt.5').filter, [[{ f: 'gcrp', op: 'lt', v: 5 }]]);
    assert.deepEqual(parseState(spec, '').filter, [[{ f: 'herd', op: 'ge', v: 10 }]]);
});

test('inArea respects holes and multipolygons', () => {
    const sq = (x0, y0, s) => [[x0, y0], [x0 + s, y0], [x0 + s, y0 + s], [x0, y0 + s], [x0, y0]];
    const holed = { type: 'Polygon', coordinates: [sq(0, 0, 10), sq(4, 4, 2)] };
    assert.equal(F.inArea([holed], [1, 1]), true);
    assert.equal(F.inArea([holed], [5, 5]), false);
    const multi = { type: 'MultiPolygon', coordinates: [[sq(0, 0, 1)], [sq(5, 5, 1)]] };
    assert.equal(F.inArea([multi], [5.5, 5.5]), true);
    assert.equal(F.inArea([multi], [3, 3]), false);
    assert.deepEqual(F.pointOf({ xmin: 0, xmax: 2, ymin: 0, ymax: 4 }), [1, 2]);
    assert.deepEqual(F.pointOf({ x: 7, y: 8, xmin: 0, xmax: 2, ymin: 0, ymax: 4 }), [7, 8]);
});

test('slider maps the ends of the range and rounds to readable values', () => {
    const fd = fields[4];
    assert.equal(F.toSlider(0, fd), 0);
    assert.equal(F.toSlider(1e8, fd), 1000);
    assert.equal(F.fromSlider(1000, fd), 1e8);
    assert.equal(F.fromSlider(0, fd), 0);
    const mid = F.fromSlider(500, fd);
    assert.ok(mid > 5000 && mid < 20000, String(mid));     // log scale: the middle is about 10^4
    assert.equal(F.niceRound(123456), 120000);
    assert.equal(F.niceRound(3.14159), 3.1);
});

test('score ranks only the areas that pass the filter and lie in the area', () => {
    const v = (id, x, facts, pt) => ({ id, name: id, vals: { 't.x': x }, facts, pt, inScope: true });
    const data = {
        pillars: [{ theme: { id: 't' }, variables: [{ key: 't.x', dir: 1 }] }],
        rows: [v('a', 1, { herd: 20 }, [1, 1]), v('b', 2, { herd: 0 }, [1, 1]), v('c', 3, { herd: 30 }, [9, 9]), v('d', 4, { herd: 40 }, [1, 2])],
    };
    const spec = { pillars: [{ theme: 't' }] };
    const filter = F.fromConfig([[['herd', '>=', 10]]], fields);
    const area = { geoms: [{ type: 'Polygon', coordinates: [[[0, 0], [5, 0], [5, 5], [0, 5], [0, 0]]] }] };
    const res = score(data, { scope: 'global', pillars: { t: 1 }, vars: {}, filter, area }, spec);
    assert.equal(res.inView, 2);
    const by = Object.fromEntries(res.rows.map(r => [r.id, r]));
    assert.equal(by.b.inView, false);    // fails the filter
    assert.equal(by.c.inView, false);    // outside the area
    assert.equal(by.d.rank, 1);
    assert.equal(by.a.pct['t.x'], 0);    // percentiles among the two in view
    assert.equal(by.d.pct['t.x'], 100);
});
