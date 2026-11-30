// node --test test/*.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toLonLat, simplifyForRes, toleranceForRes, vertexCount, prepNote } from '../sources/geojson-prep.js';

const R = 6378137;
const merc = ([lon, lat]) => [lon * Math.PI / 180 * R, Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360)) * R];

test('a Web Mercator file is converted to longitude/latitude and loses its crs', () => {
    const ring = [[-120, 37], [-119, 37], [-119, 38], [-120, 37]];
    const gj = { type: 'FeatureCollection', crs: { type: 'name', properties: { name: 'urn:ogc:def:crs:EPSG::3857' } },
        features: [{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring.map(merc)] } }] };
    assert.equal(toLonLat(gj), 'urn:ogc:def:crs:EPSG::3857');
    assert.equal(gj.crs, undefined);
    gj.features[0].geometry.coordinates[0].forEach((p, i) => {
        assert.ok(Math.abs(p[0] - ring[i][0]) < 1e-9 && Math.abs(p[1] - ring[i][1]) < 1e-9);
    });
});

test('longitude/latitude and missing crs pass; other projections are refused', () => {
    assert.equal(toLonLat({ type: 'Polygon', coordinates: [] }), null);
    assert.equal(toLonLat({ type: 'Polygon', crs: { properties: { name: 'urn:ogc:def:crs:OGC:1.3:CRS84' } }, coordinates: [] }), null);
    assert.throws(() => toLonLat({ type: 'Polygon', crs: { properties: { name: 'EPSG:3310' } }, coordinates: [] }), /EPSG:3310.*EPSG:4326/);
});

test('the tolerance is a quarter of the resolution\'s hexagon edge', () => {
    assert.ok(Math.abs(toleranceForRes(10) - 18.965) < 0.01);
    assert.ok(Math.abs(toleranceForRes(8) - 132.85) < 0.01);
    assert.throws(() => toleranceForRes(3));
});

test('a dense ring loses only detail below the tolerance', () => {
    // a 1 km square at 37N with a vertex every metre, plus 5 m of noise
    const ring = [];
    const k = 1 / 111000;
    for (let i = 0; i < 1000; i++) ring.push([-120 + i * k, 37 + (i % 2) * 5 * k]);
    for (let i = 0; i < 1000; i++) ring.push([-120 + 1000 * k, 37 + i * k]);
    for (let i = 0; i < 1000; i++) ring.push([-120 + (1000 - i) * k, 37 + 1000 * k]);
    for (let i = 0; i < 1000; i++) ring.push([-120, 37 + (1000 - i) * k]);
    ring.push(ring[0]);
    const g = { type: 'Polygon', coordinates: [ring] };
    const s = simplifyForRes([g], 10);
    assert.equal(s.from, 4001);
    assert.ok(s.to <= 8, `kept ${s.to}`);
    assert.equal(s.geoms[0].coordinates[0][0], ring[0]);
    assert.deepEqual(s.geoms[0].coordinates[0].at(-1), ring[0]);
    // at resolution 12 (2.7 m) the 5 m noise is kept
    assert.ok(simplifyForRes([g], 12).to > 500);
});

test('small rings and multipolygons keep at least four positions per ring', () => {
    const tiny = [[-120, 37], [-120.00001, 37], [-120.00001, 37.00001], [-120, 37.00001], [-120, 37]];
    const g = { type: 'MultiPolygon', coordinates: [[tiny], [tiny]] };
    const s = simplifyForRes([g], 10);
    s.geoms[0].coordinates.forEach(p => assert.ok(p[0].length >= 4));
    assert.equal(vertexCount(s.geoms[0]), s.to);
});

test('the note says what was done', () => {
    assert.equal(prepNote({ crs: null, simplified: { from: 5, to: 5, tolerance: 19 } }), '');
    assert.equal(prepNote({ crs: 'EPSG:3857', simplified: { from: 303481, to: 20000, tolerance: 18.97 } }),
        'converted from EPSG:3857; simplified from 303,481 to 20,000 vertices at 19 m.');
});
