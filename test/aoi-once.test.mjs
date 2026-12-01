// node --test test/*.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { McpQueryClient } from '../core/mcp.js';
import { Engine } from '../core/engine.js';
import { polygonAoi, compactAoi, listBeatsFill, MAX_COMPACT_CELLS } from '../sources/polygon.js';

const square = { type: 'Polygon', coordinates: [[[-120, 37], [-119.9, 37], [-119.9, 37.1], [-120, 37.1], [-120, 37]]] };
const reply = rows => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: JSON.stringify(rows) }] } }));

test('the MCP client sends at most maxInFlight calls at once and runs them all', async () => {
    const realFetch = globalThis.fetch;
    let now = 0, peak = 0;
    globalThis.fetch = async () => {
        peak = Math.max(peak, ++now);
        await new Promise(r => setTimeout(r, 5));
        now--;
        return reply([{ x: 1 }]);
    };
    try {
        const client = new McpQueryClient('http://mcp.invalid/mcp');
        const rows = await Promise.all(Array.from({ length: 10 }, () => client.query('SELECT 1 AS x')));
        assert.equal(rows.length, 10);
        assert.equal(peak, 3);
        assert.equal(client.inFlight, 0);
        // a failed call frees its slot
        globalThis.fetch = async () => { throw new Error('down'); };
        await assert.rejects(client.query('SELECT 1'), /down/);
        assert.equal(client.inFlight, 0);
    } finally {
        globalThis.fetch = realFetch;
    }
});

test('a polygon area is filled once per page and its queries read the listed cells', async () => {
    const sent = [];
    const client = {
        query: async sql => {
            sent.push(sql);
            if (/h3_compact_cells/.test(sql)) {
                await new Promise(r => setTimeout(r, 5));
                return [{ c: '617733120275513343' }, { c: '613229523021856767' }];
            }
            return [{ v: 1 }];
        },
    };
    const theme = { id: 't', sql: { a: 'SELECT count(*) FROM ({{AOI10}})', b: 'SELECT count(*) FROM ({{AOI}})' }, queries: { a: {}, b: {} } };
    const app = {};
    const engine = new Engine({ app }, { client, dataBase: null });
    const aoi = { ...polygonAoi([square], 'Square'), params: { ptype: 'y' } };
    aoi.sql10 += ' '.repeat(1000);       // polygons longer than the two listed cells
    await Promise.all([engine.run(theme, 'a', aoi), engine.run(theme, 'b', aoi)]);
    assert.equal(sent.filter(s => /h3_compact_cells/.test(s)).length, 1);
    const queries = sent.filter(s => !/h3_compact_cells/.test(s));
    assert.equal(queries.length, 2);
    for (const q of queries) {
        assert.doesNotMatch(q, /h3_polygon_wkt_to_cells/);
        assert.match(q, /\[617733120275513343, 613229523021856767\]::UBIGINT\[\]/);
    }
    // chat SQL reads the listed cells too, without filling again, and the
    // area's own fields (params here) are kept
    const prepared = await engine.prepared(aoi);
    assert.deepEqual(prepared.params, { ptype: 'y' });
    assert.equal(prepared.prepare, undefined);
    assert.match(engine.expandFor('SELECT * FROM ({{AOI10}})', prepared), /::UBIGINT\[\]/);
    assert.equal(sent.filter(s => /h3_compact_cells/.test(s)).length, 1);
});

test('an area whose fill fails, or whose list is too long, keeps its polygons', async () => {
    const aoi = polygonAoi([square], 'Square');
    const failing = new Engine({ app: {} }, { client: { query: async () => { throw new Error('timeout'); } }, dataBase: null });
    const warn = console.warn;
    console.warn = () => {};
    try {
        assert.equal((await failing.prepared(aoi)).sql10, aoi.sql10);
    } finally {
        console.warn = warn;
    }
    // a list longer than the polygons keeps the fill
    const long = Array.from({ length: 200 }, (_, i) => ({ c: String(617733120275513343n + BigInt(i)) }));
    assert.equal(await compactAoi({ query: async () => long }, aoi), null);
    await assert.rejects(compactAoi({ query: async () => [{ c: "1); DROP TABLE x; --" }] }, aoi), /not an H3 index/);
});

test('cells are listed when that is shorter SQL than the polygons, up to MAX_COMPACT_CELLS', () => {
    assert.equal(listBeatsFill(7111, 142e3, 401e3), true);          // a compact boundary
    assert.equal(listBeatsFill(190171, 3.6e6, 9.46e6), true);       // a scatter of small polygons
    assert.equal(listBeatsFill(464, 9e3, 600), false);              // a small drawn polygon
    assert.equal(listBeatsFill(MAX_COMPACT_CELLS + 1, 1, 2), false);
    assert.equal(listBeatsFill(0, 0, 100), false);
});

test('a resolution-8 polygon area lists resolution-8 cells', async () => {
    const aoi = polygonAoi([square], 'Square', { res: 8 });
    aoi.sql += ' '.repeat(1000);
    let asked = '';
    const out = await compactAoi({ query: async sql => { asked = sql; return [{ c: '613229523021856767' }]; } }, aoi);
    assert.match(asked, /list\(h8\)/);
    assert.equal(out.sql10, undefined);
    assert.match(out.sql, /h3_cell_to_children\(p, 8\)/);
});

test('named areas are read as they are', async () => {
    const engine = new Engine({ app: {} }, { client: { query: async () => [] }, dataBase: null });
    const aoi = { key: 'eco:1', kind: 'eco', id: '1', sql: 'SELECT 1' };
    assert.equal(await engine.prepared(aoi), aoi);
});
