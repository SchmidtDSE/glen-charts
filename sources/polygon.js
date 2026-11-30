/**
 * Polygon areas of interest (drawn or uploaded). Any polygon becomes an AOI
 * by H3 polyfill on the DuckDB server, so every section's SQL runs unchanged.
 * (From tpl-cities app/iso.js, without the isochrone and geocoder parts.)
 * The cells are res 10 (sql10); sql is their res-8 parents. With res 8 the
 * polygon is filled at res 8 directly and there is no sql10 ({{AOI10}} is
 * empty): about 49 times fewer cells, for apps whose SQL reads only h8.
 */

import { interiorPoint } from './units.js';
import { areaHa } from './geojson-prep.js';

/**
 * A polygon part at least this large (km²) is filled at resolution 8 and
 * expanded to its resolution-10 children, rather than filled at resolution
 * 10. H3's polyfill time grows with cells x vertices, so a direct
 * resolution-10 fill of a large area runs past the query timeout: on an
 * 8.4 Mha boundary (17,149 vertices) it took 289 s for 5,216,446 cells,
 * against 1.3 s for 5,216,050 cells this way (0.008% fewer). The boundary
 * then follows resolution-8 cells (about 0.7 km²), so smaller parts keep the
 * exact fill.
 */
export const COARSE_FILL_KM2 = 1000;

/** GeoJSON Polygon/MultiPolygon → list of WKT POLYGON strings (holes kept). */
export function geometryToWktPolygons(geom) {
    const polys = geom.type === 'Polygon' ? [geom.coordinates]
        : geom.type === 'MultiPolygon' ? geom.coordinates
        : [];
    return polys.map(rings => 'POLYGON(' + rings.map(r =>
        '(' + closeRing(r).map(([x, y]) => `${x.toFixed(6)} ${y.toFixed(6)}`).join(', ') + ')').join(', ') + ')');
}

function closeRing(r) {
    const [a, b] = [r[0], r[r.length - 1]];
    return a[0] === b[0] && a[1] === b[1] ? r : [...r, a];
}

/**
 * AOI from arbitrary polygons (drawn / uploaded GeoJSON). A polygon smaller
 * than one res-10 cell (about 1.5 ha, so many parcels) covers no cell centre;
 * it gets the cell under an interior point instead.
 */
export function polygonAoi(geometries, label, { res = 10 } = {}) {
    const parts = geometries.flatMap(g => (g.type === 'MultiPolygon' ? g.coordinates.map(c => ({ type: 'Polygon', coordinates: c })) : [g]))
        .flatMap(g => geometryToWktPolygons(g).map(w => {
            const [x, y] = interiorPoint(g);
            return { row: `('${w}', ${y.toFixed(6)}, ${x.toFixed(6)})`, wkt: w, km2: areaHa(g) / 100 };
        }));
    const ws = parts.map(p => p.row);
    const fill = (r, rows = ws) => `SELECT unnest(CASE WHEN len(cs) = 0 THEN [h3_latlng_to_cell(lat, lng, ${r})] ELSE cs END) AS c FROM (SELECT h3_polygon_wkt_to_cells(wkt, ${r}) AS cs, lat, lng FROM (VALUES ${rows.join(', ')}) t(wkt, lat, lng))`;
    if (Number(res) === 8) {
        return { key: `poly8:${hash(ws.join())}`, kind: 'polygon', label, sql: `SELECT DISTINCT h3_cell_to_parent(c, 0) AS h0, c AS h8 FROM (${fill(8)})` };
    }
    if (Number(res) !== 10) throw new Error(`polygonAoi: res must be 8 or 10, not ${res}`);
    const fine = parts.filter(p => p.km2 < COARSE_FILL_KM2).map(p => p.row);
    const coarse = parts.filter(p => p.km2 >= COARSE_FILL_KM2).map(p => `('${p.wkt}')`);
    const cells = [
        fine.length && fill(10, fine),
        coarse.length && `SELECT unnest(h3_cell_to_children(c8, 10)) AS c FROM (SELECT DISTINCT unnest(h3_polygon_wkt_to_cells(wkt, 8)) AS c8 FROM (VALUES ${coarse.join(', ')}) t(wkt))`,
    ].filter(Boolean).join(' UNION ALL ');
    const sql10 = `SELECT DISTINCT h3_cell_to_parent(c, 0) AS h0, h3_cell_to_parent(c, 8) AS h8, c AS h10 FROM (${cells})`;
    return { key: `poly:${hash(ws.join())}`, kind: 'polygon', label, sql10, sql: `SELECT DISTINCT h0, h8 FROM (${sql10})` };
}

function hash(s) {
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
}
