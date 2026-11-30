/**
 * Bring uploaded GeoJSON polygons to what the query server can fill:
 * longitude/latitude coordinates and few enough vertices to go into the SQL
 * as WKT.
 *
 * toLonLat: GeoJSON coordinates are longitude/latitude (RFC 7946), but the
 * older GeoJSON spec let a file name another projection in a `crs` member,
 * and ArcGIS and QGIS still write Web Mercator (EPSG:3857) that way. A file in
 * Web Mercator is converted in place; a file naming any other projection is
 * refused with a message saying how to export it. The same codes as glen's
 * uploads (SchmidtDSE/glen, app/upload-manager.js).
 *
 * simplifyForRes: an uploaded outline often carries far more detail than the
 * H3 cells it is filled with can show, and H3's polyfill tests every
 * candidate cell against the polygon's edges, so its time grows with cells x
 * vertices. Each ring is simplified (Douglas-Peucker, in metres on a local
 * projection) at a quarter of the fill resolution's average hexagon edge,
 * about 19 m at resolution 10, a deviation no cell can show. Measured on the
 * 8.4 Mha Central California task-force boundary (303,481 vertices) at
 * resolution 8: the fill took 92.5 s as uploaded and 1.5 s simplified to
 * 4,390 vertices, with 106,445 cells against 106,456.
 */

const LONLAT_CRS = /(^|:)(CRS84|4326)$/i;
const WEB_MERCATOR_CRS = /(^|:)(3857|900913|102100|102113)$/;
const R = 6378137;

/** H3 average hexagon edge length in metres, by resolution. */
const H3_EDGE_M = { 5: 9854.09, 6: 3724.53, 7: 1406.48, 8: 531.41, 9: 200.79, 10: 75.86, 11: 28.66, 12: 10.83 };

/** The simplification tolerance for polygons filled at res, in metres. */
export const toleranceForRes = res => {
    const edge = H3_EDGE_M[Number(res)];
    if (!edge) throw new Error(`toleranceForRes: no edge length for H3 resolution ${res}`);
    return edge / 4;
};

const mapPositions = (c, fn) => (typeof c[0] === 'number' ? fn(c) : c.map(x => mapPositions(x, fn)));

const mercatorToLonLat = ([x, y, ...rest]) => [
    (x / R) * 180 / Math.PI,
    (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) * 180 / Math.PI,
    ...rest,
];

/**
 * Convert a parsed GeoJSON object in Web Mercator to longitude/latitude, in
 * place. Returns the projection it was converted from, or null when it named
 * none or named longitude/latitude. Throws on any other projection.
 */
export function toLonLat(gj) {
    const name = gj?.crs?.properties?.name;
    if (typeof name !== 'string' || LONLAT_CRS.test(name.trim())) return null;
    if (!WEB_MERCATOR_CRS.test(name.trim())) {
        throw new Error(`The file's coordinates are in ${name}. Export it in longitude/latitude (WGS84, EPSG:4326) and upload it again.`);
    }
    const visit = o => {
        if (!o) return;
        if (o.type === 'FeatureCollection') (o.features || []).forEach(visit);
        else if (o.type === 'Feature') visit(o.geometry);
        else if (o.type === 'GeometryCollection') (o.geometries || []).forEach(visit);
        else if (Array.isArray(o.coordinates)) o.coordinates = mapPositions(o.coordinates, mercatorToLonLat);
    };
    visit(gj);
    delete gj.crs;
    return name;
}

/** Number of positions in a geometry's coordinates. */
export function vertexCount(g) {
    let n = 0;
    const walk = c => (typeof c[0] === 'number' ? n++ : c.forEach(walk));
    walk(g.coordinates);
    return n;
}

/** Douglas-Peucker on a ring of [x, y] metres; returns the kept indices' flags. */
function keep(pts, tol2) {
    const n = pts.length;
    const kept = new Uint8Array(n);
    kept[0] = kept[n - 1] = 1;
    const stack = [[0, n - 1]];
    while (stack.length) {
        const [a, b] = stack.pop();
        const [ax, ay] = pts[a], [bx, by] = pts[b];
        const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
        let max = -1, at = -1;
        for (let i = a + 1; i < b; i++) {
            const [px, py] = pts[i];
            let d2;
            if (len2 === 0) d2 = (px - ax) ** 2 + (py - ay) ** 2;
            else {
                const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
                d2 = (px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2;
            }
            if (d2 > max) { max = d2; at = i; }
        }
        if (at >= 0 && max > tol2) {
            kept[at] = 1;
            stack.push([a, at], [at, b]);
        }
    }
    return kept;
}

/** Orientation of c relative to a→b: 1, -1, or 0 when collinear. */
const orient = (a, b, c) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
const onSeg = (a, b, c) => Math.min(a[0], b[0]) <= c[0] && c[0] <= Math.max(a[0], b[0]) && Math.min(a[1], b[1]) <= c[1] && c[1] <= Math.max(a[1], b[1]);

function crosses(p1, p2, p3, p4) {
    const o1 = orient(p1, p2, p3), o2 = orient(p1, p2, p4), o3 = orient(p3, p4, p1), o4 = orient(p3, p4, p2);
    if (o1 !== o2 && o3 !== o4) return true;
    return (o1 === 0 && onSeg(p1, p2, p3)) || (o2 === 0 && onSeg(p1, p2, p4))
        || (o3 === 0 && onSeg(p3, p4, p1)) || (o4 === 0 && onSeg(p3, p4, p2));
}

/**
 * Segments of a closed ring (idx: indices into pts, first === last position)
 * that cross a non-adjacent segment, found through a grid of buckets.
 * Returns the set of segment numbers j (segment j runs idx[j] → idx[j+1]).
 */
function crossingSegments(pts, idx) {
    const m = idx.length - 1;                       // segments
    let len = 0;
    for (let j = 0; j < m; j++) len += Math.hypot(pts[idx[j + 1]][0] - pts[idx[j]][0], pts[idx[j + 1]][1] - pts[idx[j]][1]);
    const size = Math.max(len / m, 1e-6) * 2;
    const grid = new Map();
    const bad = new Set();
    for (let j = 0; j < m; j++) {
        const a = pts[idx[j]], b = pts[idx[j + 1]];
        const x0 = Math.floor(Math.min(a[0], b[0]) / size), x1 = Math.floor(Math.max(a[0], b[0]) / size);
        const y0 = Math.floor(Math.min(a[1], b[1]) / size), y1 = Math.floor(Math.max(a[1], b[1]) / size);
        const seen = new Set();
        for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
            const key = x * 1e7 + y;
            let cell = grid.get(key);
            if (!cell) grid.set(key, cell = []);
            for (const k of cell) {
                if (seen.has(k)) continue;
                seen.add(k);
                if (j - k === 1 || (k === 0 && j === m - 1)) continue;   // neighbours share a vertex
                if (crosses(a, b, pts[idx[k]], pts[idx[k + 1]])) { bad.add(j); bad.add(k); }
            }
            cell.push(j);
        }
    }
    return bad;
}

/**
 * One ring simplified at tol metres. Where simplifying makes the ring cross
 * itself, the original positions between the two ends of each crossing
 * segment are put back, until no segment crosses another; the ring as given
 * is assumed valid. A ring left with under 4 positions is returned as given.
 */
function simplifyRing(ring, tol) {
    if (ring.length <= 4) return ring;
    const lat0 = ring[0][1] * Math.PI / 180;
    const kx = 111320 * Math.cos(lat0), ky = 110540;
    const pts = ring.map(([x, y]) => [x * kx, y * ky]);
    // Split the closed ring at its farthest point from the start so neither
    // half is a degenerate first-equals-last line.
    let far = 0, fd = -1;
    for (let i = 1; i < pts.length; i++) {
        const d = (pts[i][0] - pts[0][0]) ** 2 + (pts[i][1] - pts[0][1]) ** 2;
        if (d > fd) { fd = d; far = i; }
    }
    const tol2 = tol * tol;
    const kept = new Uint8Array(pts.length);
    keep(pts.slice(0, far + 1), tol2).forEach((k, i) => { if (k) kept[i] = 1; });
    keep(pts.slice(far), tol2).forEach((k, i) => { if (k) kept[far + i] = 1; });
    for (let pass = 0; pass < 50; pass++) {
        const idx = [];
        for (let i = 0; i < pts.length; i++) if (kept[i]) idx.push(i);
        if (idx.length < 4) return ring;
        const bad = crossingSegments(pts, idx);
        if (!bad.size) return idx.map(i => ring[i]);
        for (const j of bad) for (let i = idx[j]; i <= idx[j + 1]; i++) kept[i] = 1;
    }
    return ring;
}

function simplifyGeometry(g, tol) {
    if (g.type === 'Polygon') return { ...g, coordinates: g.coordinates.map(r => simplifyRing(r, tol)) };
    if (g.type === 'MultiPolygon') return { ...g, coordinates: g.coordinates.map(p => p.map(r => simplifyRing(r, tol))) };
    return g;
}

/**
 * Simplify polygons for filling at H3 resolution res. Returns
 * { geoms, from, to, tolerance } (vertex counts before and after, tolerance
 * in metres).
 */
export function simplifyForRes(geoms, res) {
    const total = gs => gs.reduce((n, g) => n + vertexCount(g), 0);
    const tolerance = toleranceForRes(res);
    const out = geoms.map(g => simplifyGeometry(g, tolerance));
    return { geoms: out, from: total(geoms), to: total(out), tolerance };
}

/** A short note on what was done to a file, or '' when nothing was. */
export function prepNote({ crs, simplified }) {
    const parts = [];
    if (crs) parts.push(`converted from ${crs}`);
    if (simplified && simplified.to < simplified.from) {
        parts.push(`simplified from ${simplified.from.toLocaleString()} to ${simplified.to.toLocaleString()} vertices at ${Math.round(simplified.tolerance)} m`);
    }
    return parts.length ? `${parts.join('; ')}.` : '';
}

/** Spherical polygon area in hectares (outer rings minus holes). */
export function areaHa(g) {
    const R = 6371008.8, rad = Math.PI / 180;
    const ring = r => {
        let s = 0;
        for (let i = 0; i < r.length - 1; i++) {
            const [x1, y1] = r[i], [x2, y2] = r[i + 1];
            s += (x2 - x1) * rad * (2 + Math.sin(y1 * rad) + Math.sin(y2 * rad));
        }
        return Math.abs(s * R * R / 2);
    };
    const poly = p => ring(p[0]) - p.slice(1).reduce((a, h) => a + ring(h), 0);
    const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
    return polys.reduce((a, p) => a + poly(p), 0) / 1e4;
}
