// node --test test/
// The assistant's map and leaderboard tools, on a stand-in explorer with a real leaderboard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Chat } from '../core/chat.js';
import { Leaderboard } from '../core/leaderboard.js';

globalThis.CSS ??= { escape: s => s };

const spec = {
    jurisdiction: 'parcel',
    pillars: [{ theme: 'habitat', label: 'Habitat' }, { theme: 'cost', label: 'Cost', weight: 0 }],
    filter: {
        theme: 'facts',
        fields: [{ field: 'acres', label: 'Area', type: 'number' }, { field: 'county', label: 'County', type: 'text' }],
        presets: [{ id: 'big', label: 'Big parcels', groups: [[['acres', '>=', 100]]] }],
    },
    map: {},
};

function standIn({ view = 'chat' } = {}) {
    const rows = [
        { id: '1', name: 'A', acres: 50, county: 'Park', hab: 0.9, cost: 10 },
        { id: '2', name: 'B', acres: 150, county: 'Park', hab: 0.5, cost: 1 },
        { id: '3', name: 'C', acres: 300, county: 'Teton', hab: 0.1, cost: 5 },
    ];
    const data = {
        pillars: [
            { theme: { id: 'habitat' }, label: 'Habitat', variables: [{ key: 'habitat.share', variable: 'share', label: 'Share', dir: 1 }] },
            { theme: { id: 'cost' }, label: 'Cost', variables: [{ key: 'cost.usd', variable: 'usd', label: 'Cost', dir: -1 }] },
        ],
        rows: rows.map(r => ({ id: r.id, name: r.name, vals: { 'habitat.share': r.hab, 'cost.usd': r.cost }, facts: { acres: r.acres, county: r.county }, inScope: true })),
        filterFields: spec.filter.fields, missing: [],
    };
    const params = {};
    const calls = { colored: [], hash: 0, fit: [], overlay: [], jurColors: [] };
    const app = { title: 'T', params: [], jurisdictions: [{ id: 'parcel', label: 'Parcels', singular: 'Parcel', aoi10: "SELECT h0, h8, h10 FROM p WHERE uid = '{{ID}}'" }], leaderboard: spec, chat: { tab: 'Chat' } };
    const lb = new Leaderboard({ isConnected: false }, { engine: null, spec, jur: app.jurisdictions[0] });
    lb.data = data;
    lb.params = params;
    for (const p of data.pillars) for (const v of p.variables) lb.state.vars[v.key] ??= { w: 1, rev: false };
    const legend = { hidden: true, innerHTML: '', querySelectorAll: () => [] };
    const ex = {
        config: { app }, lb,
        state: { view, params, jur: app.jurisdictions[0], aoi: null },
        overlays: [{ id: 'roads', toggle: 'Roads' }],
        views: () => [{ id: 'profile', label: 'Parcels' }, { id: 'leaderboard', label: 'Rankings' }, { id: 'chat', label: 'Chat', chat: true }],
        ensureLeaderboard: () => lb,
        leaderboardJur: () => app.jurisdictions[0],
        paramNote: () => '',
        colorByScore: res => calls.colored.push(res),
        writeHash: () => { calls.hash++; },
        setMode: async () => {},
        $: sel => (sel === '#map-legend' ? legend : null),
        engine: {
            client: { query: async () => [{ id: '2', v: 3 }, { id: '3', v: 7 }] },
            listFeatures: async () => rows.map((r, i) => ({ id: r.id, name: r.name, xmin: -110 - i, ymin: 43, xmax: -109 - i, ymax: 44 })),
        },
        mapView: {
            setOverlayVisible: (id, on) => calls.overlay.push([id, on]),
            setJurisdictionColors: async c => calls.jurColors.push(c),
            map: { fitBounds: b => calls.fit.push(b) },
        },
    };
    const chat = new Chat(ex);
    const tool = name => chat.tools().find(t => t.name === name);
    return { chat, ex, lb, calls, tool, legend };
}

test('the chat tab is a view of the explorer, shown from one element that is kept', () => {
    const src = readFileSync(new URL('../core/explorer.js', import.meta.url), 'utf8');
    assert.match(src, /app\.chat\?\.tab \? \[\{ id: 'chat'/);
    assert.match(src, /r\.replaceChildren\(this\.chat\.dock\)/);
    // choosing an area from the chat tab (map click, select_area) keeps the chat
    assert.match(src, /if \(this\.customView\(\) && !this\.customView\(\)\.chat\) this\.setView\('profile'\)/);
});

test('set_ranking applies a preset and weights, colours the map and returns the top areas', async () => {
    const { tool, lb, calls } = standIn();
    const out = JSON.parse(await tool('set_ranking').execute({ preset: 'big', weights: { cost: 1 } }));
    assert.equal(out.in_view, 2, 'the preset keeps parcels of 100 acres or more');
    assert.deepEqual(out.weights, { habitat: 1, cost: 1 });
    assert.equal(out.top[0].id, '2', 'B has the better habitat and the lower cost of the two');
    assert.equal(calls.colored.length, 1);
    assert.equal(calls.hash, 1);
    assert.match(lb.stateString(), /filter=/);
    assert.match(lb.stateString(), /cost=1/);
});

test('set_ranking takes conditions, reverses a variable with a negative weight, and refuses unknown names', async () => {
    const { tool, lb } = standIn();
    const out = JSON.parse(await tool('set_ranking').execute({ filter: [[['county', 'in', ['Park']]]], variables: { 'habitat.share': -2 } }));
    assert.equal(out.in_view, 2);
    assert.deepEqual(lb.state.vars['habitat.share'], { w: 2, rev: true });
    assert.equal(out.top[0].id, '2', 'reversed, the lower habitat share ranks first');
    assert.deepEqual(out.changed_variables, { 'habitat.share': -2 });
    await assert.rejects(tool('set_ranking').execute({ filter: [[['owner', '=', 1]]] }), /Unknown filter fields: owner/);
    await assert.rejects(tool('set_ranking').execute({ weights: { nope: 1 } }), /No theme nope/);
    await assert.rejects(tool('set_ranking').execute({ preset: 'nope' }), /No preset nope/);
    JSON.parse(await tool('set_ranking').execute({ reset: true }));
    assert.equal(lb.stateString(), '');
});

test('on the leaderboard tab, set_ranking redraws the leaderboard instead', async () => {
    const { tool, lb, calls } = standIn({ view: 'leaderboard' });
    let drawn = 0;
    lb.renderBody = () => { drawn++; lb.result = lb.compute(); };
    await tool('set_ranking').execute({ weights: { habitat: 2 } });
    assert.equal(drawn, 1);
    assert.equal(calls.colored.length, 0);
});

test('get_ranking lists the variables, filter fields and presets', async () => {
    const { tool } = standIn();
    const out = JSON.parse(await tool('get_ranking').execute({}));
    assert.deepEqual(out.presets, [{ id: 'big', label: 'Big parcels' }]);
    assert.deepEqual(out.filter_fields.map(f => f.field), ['acres', 'county']);
    assert.equal(out.pillars[1].variables[0].higher_is_better, false);
    assert.equal(out.ranked, 3);
});

test('color_areas colours the ids a query returns, with a legend, and fits the map', async () => {
    const { tool, calls, legend } = standIn();
    const out = JSON.parse(await tool('color_areas').execute({ sql: 'SELECT 1', value: 'v', label: 'Value' }));
    assert.equal(out.colored, 2);
    assert.deepEqual([...calls.jurColors[0].keys()], ['2', '3']);
    assert.equal(legend.hidden, false);
    assert.deepEqual(calls.fit[0], [[-112, 43], [-110, 44]]);
    await assert.rejects(tool('color_areas').execute({ sql: 'SELECT 1', value: 'nope', label: 'x' }), /no column nope/);
});

test('set_layer and open_view are offered with the layers and tabs', async () => {
    const { tool, calls, chat } = standIn();
    assert.match(tool('set_layer').description, /roads \(Roads\)/);
    assert.deepEqual(JSON.parse(JSON.stringify(await tool('set_layer').execute({ layer: 'roads', visible: false }))), { layer: 'roads', label: 'Roads', visible: false });
    assert.deepEqual(calls.overlay, [['roads', false]]);
    assert.doesNotMatch(tool('open_view').description, /chat \(Chat\)/);
    assert.match(chat.mapGuide(), /parcel: SELECT h0, h8, h10 FROM p WHERE uid = '\{\{ID\}\}'/);
});
