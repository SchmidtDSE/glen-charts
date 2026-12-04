/**
 * Map: basemap, app overlays (vector PMTiles layers registered by the app,
 * e.g. conserved areas), area-type boundaries (PMTiles), the selected outline,
 * a tract or hexagon choropleth driven by query results, isochrones and
 * drawn/uploaded shapes.
 *
 * Boundary style (optional), app.boundary_style overridden per area type by boundary.style:
 *   { fill, opacity, hover_opacity, line, line_opacity, selected, selected_width, selected_opacity,
 *     point, point_opacity }   (point: the colour of Point features, drawn as circles)
 */

import { fmt, escapeHtml } from './format.js';
import { hover } from './charts.js';

// area boundaries: polygons draw as fill + line, points as circles; each has a selected outline
const JUR_LAYERS = ['jur-fill', 'jur-line', 'jur-point', 'jur-hover', 'jur-selected', 'jur-selected-point'];
const JUR_PICK = ['jur-fill', 'jur-point'];
const IS_POINT = ['in', ['geometry-type'], ['literal', ['Point', 'MultiPoint']]];

const POINT_RADIUS = ['interpolate', ['linear'], ['zoom'], 3, 3, 8, 5, 12, 8];

const ESRI = 'https://services.arcgisonline.com/ArcGIS/rest/services';

/**
 * Basemaps (app.json "basemap"): a name below, or { tiles, attribution, ref_tiles?, label? }.
 * `ref_tiles` is a label overlay drawn above the data layers; without one,
 * labels are part of the base tiles and the data layers sit on top of them.
 *
 * A switch on the map offers the basemaps in app.json "basemaps" (names or
 * objects as above), by default the app's basemap and satellite imagery, as
 * glen does. The first is shown at start unless "basemap" names another of
 * them. "basemaps": false, or a list of one, leaves the switch out.
 */
const BASEMAPS = {
    'light-gray': {
        label: 'Plain',
        tiles: `${ESRI}/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}`,
        ref_tiles: `${ESRI}/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}`,
        attribution: 'Tiles &copy; Esri &mdash; Esri, HERE, Garmin, &copy; OpenStreetMap contributors',
    },
    'dark-gray': {
        label: 'Dark',
        tiles: `${ESRI}/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}`,
        ref_tiles: `${ESRI}/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}`,
        attribution: 'Tiles &copy; Esri &mdash; Esri, HERE, Garmin, &copy; OpenStreetMap contributors',
    },
    natgeo: {
        label: 'NatGeo',
        tiles: `${ESRI}/NatGeo_World_Map/MapServer/tile/{z}/{y}/{x}`,
        attribution: 'Tiles &copy; Esri &mdash; National Geographic, Esri, DeLorme, NAVTEQ, UNEP-WCMC, USGS, NASA, ESA, METI, NRCAN, GEBCO, NOAA',
    },
    satellite: {
        label: 'Satellite',
        tiles: `${ESRI}/World_Imagery/MapServer/tile/{z}/{y}/{x}`,
        maxzoom: 19,
        attribution: 'Tiles &copy; Esri &mdash; Source: Esri, i-cubed, USDA, USGS, AEX, GeoEye, Getmapping, Aerogrid, IGN, IGP, UPR-EGP, and the GIS User Community',
    },
};

/** The basemaps an app offers, as [{ key, label, tiles, ... }], the one shown first at index 0 of `shown`. */
export function basemapChoices(app = {}) {
    const resolve = (b, i) => (typeof b === 'object' && b ? { label: `Basemap ${i + 1}`, ...b, key: b.key || `custom-${i}` }
        : BASEMAPS[b] ? { ...BASEMAPS[b], key: b } : null);
    const first = app.basemap ?? 'light-gray';
    let list = app.basemaps === false ? [first]
        : Array.isArray(app.basemaps) && app.basemaps.length ? app.basemaps
        : [first, ...(first === 'satellite' ? [] : ['satellite'])];
    const choices = list.map(resolve).filter(Boolean);
    if (!choices.length) choices.push({ ...BASEMAPS['light-gray'], key: 'light-gray' });
    // app.basemap picks the one shown at start when it is in the list
    const key = typeof first === 'string' ? first : null;
    const shown = Math.max(0, choices.findIndex(c => c.key === key));
    return { choices, shown };
}

function baseStyle(app) {
    const { choices, shown } = basemapChoices(app);
    const sources = {}, layers = [], refs = [];
    choices.forEach((b, i) => {
        const visibility = i === shown ? 'visible' : 'none';
        sources[`base-${b.key}`] = { type: 'raster', tileSize: 256, maxzoom: b.maxzoom ?? 16, tiles: [b.tiles], attribution: b.attribution || '' };
        layers.push({ id: `base-${b.key}`, type: 'raster', source: `base-${b.key}`, layout: { visibility } });
        if (b.ref_tiles) {
            sources[`ref-${b.key}`] = { type: 'raster', tileSize: 256, maxzoom: b.maxzoom ?? 16, tiles: [b.ref_tiles] };
            refs.push({ id: `ref-${b.key}`, type: 'raster', source: `ref-${b.key}`, layout: { visibility } });
        }
    });
    return {
        version: 8,
        glyphs: 'https://demotiles.maplibre.org/font/{fontstack}/{range}.pbf',
        sources,
        // data layers are inserted below 'ref', an invisible anchor, so the
        // basemaps' label overlays above it stay on top
        layers: [...layers, { id: 'ref', type: 'background', paint: { 'background-opacity': 0 } }, ...refs],
    };
}

/** A map control with one button per basemap. */
class BasemapControl {
    constructor(view, choices, shown) { this.view = view; this.choices = choices; this.current = choices[shown].key; }
    onAdd() {
        const el = this.el = document.createElement('div');
        el.className = 'maplibregl-ctrl basemap-switch';
        el.setAttribute('role', 'group');
        el.setAttribute('aria-label', 'Basemap');
        el.innerHTML = this.choices.map(c => `<button type="button" data-basemap="${escapeHtml(c.key)}" aria-pressed="${c.key === this.current}">${escapeHtml(c.label)}</button>`).join('');
        el.addEventListener('click', e => { const b = e.target.closest('button'); if (b) this.view.setBasemap(b.dataset.basemap); });
        return el;
    }
    sync(key) { this.el?.querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.basemap === key))); }
    onRemove() { this.el?.remove(); }
}

export class MapView {
    constructor(containerId, app) {
        this.app = app;
        const protocol = new pmtiles.Protocol();
        maplibregl.addProtocol('pmtiles', protocol.tile);
        this.map = new maplibregl.Map({
            container: containerId,
            style: baseStyle(app),
            center: app.view.center,
            zoom: app.view.zoom,
            attributionControl: { compact: true },
        });
        this.map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
        const { choices, shown } = basemapChoices(app);
        this.basemaps = choices;
        this.basemap = choices[shown].key;
        if (choices.length > 1) this.map.addControl(this._basemapCtl = new BasemapControl(this, choices, shown), 'top-right');
        this.ready = new Promise(r => this.map.on('load', r));
        this.jur = null;
        this.onPick = () => {};
        this.popupExtra = null;      // (id) → extra popup HTML for a boundary
        this._hoverId = null;
        this._popup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 8 });
        this._choro = null;
    }

    /**
     * A vector overlay below the boundaries and labels:
     *   { id, url, source_layer, type = 'fill', paint, popup?(properties) → html, above? }
     * `above: true` draws it on top of the boundaries instead, so it stays visible
     * over leaderboard colours. Its popup is suppressed where a boundary is under
     * the pointer either way, so the boundary's own popup wins, unless
     * `popup_priority: true`: then the overlay's popup shows wherever one of its
     * features is under the pointer, and the boundary's popup and hover give way
     * there. A click still selects the area underneath.
     */
    /** Show the basemap with this key, one of app.json "basemaps". */
    setBasemap(key) {
        if (!this.basemaps.some(b => b.key === key)) return;
        this.basemap = key;
        for (const b of this.basemaps) {
            const v = b.key === key ? 'visible' : 'none';
            for (const id of [`base-${b.key}`, `ref-${b.key}`]) if (this.map.getLayer(id)) this.map.setLayoutProperty(id, 'visibility', v);
        }
        this._basemapCtl?.sync(key);
    }

    async addOverlay(o) {
        await this.ready;
        const m = this.map;
        // "tiles": an XYZ raster tile URL (e.g. a TiTiler COG endpoint) instead of a PMTiles vector layer
        const raster = !!o.tiles;
        const type = raster ? 'raster' : o.type || 'fill';
        const src = `ov-${o.id}`, layer = `ov-${o.id}-${type}`;
        if (!m.getSource(src)) {
            m.addSource(src, raster
                ? { type: 'raster', tiles: [o.tiles], tileSize: o.tile_size || 256, ...(o.attribution ? { attribution: o.attribution } : {}) }
                : { type: 'vector', url: `pmtiles://${o.url}` });
        }
        m.addLayer(raster
            ? { id: layer, type, source: src, paint: { 'raster-opacity': 0.75, ...(o.paint || {}) } }
            : { id: layer, type, source: src, 'source-layer': o.source_layer, paint: o.paint || {} }, o.above ? undefined : 'ref');
        (this._overlays ??= new Map()).set(o.id, layer);
        if (this._overlayFilters?.has(o.id)) m.setFilter(layer, this._overlayFilters.get(o.id));
        if (!o.popup) return;
        if (o.popup_priority) (this._priorityLayers ??= new Set()).add(layer);
        const popup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 8 });
        m.on('mousemove', layer, e => {
            if (this._drawing) return;
            if (!o.popup_priority && this.jur && this._jurAt(e.point)) return popup.remove();
            const p = e.features[0]?.properties;
            if (p) popup.setLngLat(e.lngLat).setHTML(o.popup(p)).addTo(m);
        });
        m.on('mouseleave', layer, () => popup.remove());
    }

    /** Show only an overlay's features matching a MapLibre filter (null: all), now or once it is added. */
    setOverlayFilter(id, filter) {
        (this._overlayFilters ??= new Map()).set(id, filter);
        const layer = this._overlays?.get(id);
        if (layer && this.map.getLayer(layer)) this.map.setFilter(layer, filter);
    }

    setOverlayVisible(id, on) {
        const layer = this._overlays?.get(id);
        if (layer && this.map.getLayer(layer)) this.map.setLayoutProperty(layer, 'visibility', on ? 'visible' : 'none');
    }

    clearJurisdiction() {
        const m = this.map;
        if (!m.getStyle()) return;
        for (const id of JUR_LAYERS) if (m.getLayer(id)) m.removeLayer(id);
        if (m.getSource('jur')) m.removeSource('jur');
        this.jur = null;
        this._popup.remove();
    }

    fit(view) {
        this.map.easeTo({ center: view.center, zoom: view.zoom, duration: 700 });
    }

    /** Drawn or uploaded polygons: outline and fit. */
    async showShape(geoms) {
        await this.ready;
        const m = this.map;
        const fc = { type: 'FeatureCollection', features: geoms.map(g => ({ type: 'Feature', properties: {}, geometry: g })) };
        if (m.getSource('shape')) m.getSource('shape').setData(fc);
        else {
            m.addSource('shape', { type: 'geojson', data: fc });
            m.addLayer({ id: 'shape-fill', type: 'fill', source: 'shape', paint: { 'fill-color': '#111', 'fill-opacity': 0.06 } });
            m.addLayer({ id: 'shape-line', type: 'line', source: 'shape', paint: { 'line-color': '#111', 'line-width': 2.5 } });
        }
        const b = new maplibregl.LngLatBounds();
        const walk = c => (typeof c[0] === 'number' ? b.extend(c) : c.forEach(walk));
        geoms.forEach(g => walk(g.coordinates));
        if (!b.isEmpty()) m.fitBounds(b, { padding: 50, duration: 700, maxZoom: 13 });
    }

    clearShape() {
        if (this.map.getSource('shape')) this.map.getSource('shape').setData({ type: 'FeatureCollection', features: [] });
    }

    /**
     * jur.boundary.filter may hold param tokens ("{{WIDTH}}") anywhere in its
     * MapLibre expression; `tokens` ({ WIDTH: '10' }) fills them, as numbers
     * when numeric. boundary.url and boundary.source_layer may hold tokens too,
     * for areas drawn from one tile set per param value (e.g. one PMTiles per
     * basin level). setBoundaryTokens() re-applies them when a param changes.
     */
    async showJurisdiction(jur, tokens = {}) {
        await this.ready;
        const m = this.map;
        for (const id of JUR_LAYERS) if (m.getLayer(id)) m.removeLayer(id);
        if (m.getSource('jur')) m.removeSource('jur');
        this.jur = jur;
        const b = jur.boundary;
        this._tokens = tokens;
        this._url = this._fillTokens(b.url);
        this._srcLayer = this._fillTokens(b.source_layer);
        m.addSource('jur', { type: 'vector', url: `pmtiles://${this._url}`, promoteId: b.id_prop });
        const filter = this._boundaryFilter();
        const st = this._st = { fill: '#22201f', opacity: 0, hover_opacity: 0.10, line: '#2f4a2c', line_opacity: 0.55, selected: '#111', selected_width: 2.5, selected_opacity: 1, point: '#2f4a2c', point_opacity: 0.75, ...this.app.boundary_style, ...b.style };
        m.addLayer({
            id: 'jur-fill', type: 'fill', source: 'jur', 'source-layer': this._srcLayer, filter,
            paint: {
                'fill-color': st.fill,
                'fill-opacity': ['case', ['boolean', ['feature-state', 'hover'], false], st.hover_opacity, st.opacity],
            },
        }, 'ref');
        m.addLayer({
            id: 'jur-line', type: 'line', source: 'jur', 'source-layer': this._srcLayer, filter,
            paint: { 'line-color': st.line, 'line-opacity': st.line_opacity, 'line-width': ['interpolate', ['linear'], ['zoom'], 5, 0.4, 10, 1.2] },
        }, 'ref');
        m.addLayer({
            id: 'jur-point', type: 'circle', source: 'jur', 'source-layer': this._srcLayer, filter: this._pointFilter(filter),
            paint: {
                'circle-radius': POINT_RADIUS,
                'circle-color': st.point,
                'circle-opacity': st.point_opacity,
                'circle-stroke-color': '#fff',
                'circle-stroke-width': ['case', ['boolean', ['feature-state', 'hover'], false], 2, 0.6],
            },
        }, 'ref');
        m.addLayer({
            id: 'jur-selected', type: 'line', source: 'jur', 'source-layer': this._srcLayer,
            filter: ['==', ['get', b.id_prop], '__none__'],
            paint: { 'line-color': st.selected, 'line-width': st.selected_width, 'line-opacity': st.selected_opacity },
        });
        m.addLayer({
            id: 'jur-selected-point', type: 'circle', source: 'jur', 'source-layer': this._srcLayer,
            filter: this._pointFilter(['==', ['get', b.id_prop], '__none__']),
            paint: {
                'circle-radius': ['interpolate', ['linear'], ['zoom'], 3, 6, 10, 10],
                'circle-opacity': 0,
                'circle-stroke-color': st.selected, 'circle-stroke-width': st.selected_width, 'circle-stroke-opacity': st.selected_opacity,
            },
        });
        this._wire();
    }

    _wire() {
        if (this._wired) return;
        this._wired = true;
        const m = this.map;
        for (const layer of JUR_PICK) this._wireLayer(layer);
    }

    _wireLayer(layer) {
        const m = this.map;
        m.on('mousemove', layer, e => {
            const f = e.features[0];
            if (!f || this._drawing) return;
            m.getCanvas().style.cursor = 'pointer';
            if (this._overlayFirst(e.point)) {
                // an overlay with popup_priority is under the pointer: its popup shows instead
                this._clearHover();
                this._popup.remove();
                return;
            }
            if (this._hoverId !== null && this._hoverId !== f.id) {
                m.setFeatureState({ source: 'jur', sourceLayer: this._srcLayer, id: this._hoverId }, { hover: false });
            }
            this._hoverId = f.id;
            m.setFeatureState({ source: 'jur', sourceLayer: this._srcLayer, id: f.id }, { hover: true });
            const name = f.properties[this._fillTokens(this.jur.boundary.name_prop)] ?? f.id;
            let html = `<b>${escapeHtml(name)}</b>`;
            const t = this._tractAt(e.point);
            if (t) html += `<br>${escapeHtml(this._choro.label)}: ${fmt(t.value, this._choro.format)}`;
            if (this.popupExtra) html += this.popupExtra(String(f.properties[this.jur.boundary.id_prop] ?? f.id)) || '';
            this._popup.setLngLat(e.lngLat).setHTML(html).addTo(m);
        });
        m.on('mouseleave', layer, () => {
            m.getCanvas().style.cursor = '';
            this._clearHover();
            this._popup.remove();
        });
        m.on('click', layer, e => {
            if (this._drawing) return;
            const f = e.features[0];
            if (f) this.onPick(String(f.properties[this.jur.boundary.id_prop] ?? f.id));
        });
    }

    _clearHover() {
        if (this._hoverId !== null) {
            this.map.setFeatureState({ source: 'jur', sourceLayer: this._srcLayer, id: this._hoverId }, { hover: false });
        }
        this._hoverId = null;
    }

    /** True when a feature of an overlay with popup_priority is drawn under the point. */
    _overlayFirst(point) {
        const layers = [...(this._priorityLayers || [])].filter(l => this.map.getLayer(l));
        return layers.length > 0 && this.map.queryRenderedFeatures(point, { layers }).length > 0;
    }

    _tractAt(point) {
        if (!this._choro) return null;
        const layers = this._choro.levels.map(L => `tract-fill-${L.id}`).filter(id => this.map.getLayer(id));
        if (!layers.length) return null;
        const f = this.map.queryRenderedFeatures(point, { layers })[0];
        if (!f) return null;
        const L = this._choro.levels.find(x => `tract-fill-${x.id}` === f.layer.id);
        const id = String(f.properties[L.id_prop]);
        return L.values.has(id) ? { id, value: L.values.get(id) } : null;
    }

    /** Outline one area, or several (a list of ids) together; bbox fits the view to them. */
    async select(id, bbox) {
        await this.ready;
        this._selectedId = Array.isArray(id) ? (id.length ? id.map(String) : null) : String(id);
        this._applySelected();
        if (bbox && bbox.every(Number.isFinite)) {
            // xmin > xmax: the area crosses the antimeridian; fit across it
            const xmax = bbox[2] < bbox[0] ? bbox[2] + 360 : bbox[2];
            const narrow = window.matchMedia('(max-width: 820px)').matches;
            // the area type's select_max_zoom keeps a small area's neighbours in view
            const maxZoom = Number(this.jur?.select_max_zoom);
            this.map.fitBounds([[bbox[0], bbox[1]], [xmax, bbox[3]]], { padding: narrow ? 20 : 50, duration: 800, ...(Number.isFinite(maxZoom) && maxZoom > 0 && { maxZoom }) });
        }
    }

    _boundaryFilter() {
        const f = this.jur?.boundary.filter;
        if (!f) return true;
        const fill = v => Array.isArray(v) ? v.map(fill)
            : typeof v === 'string' && /^\{\{\w+\}\}$/.test(v) ? num(this._tokens?.[v.slice(2, -2)] ?? v)
            : typeof v === 'string' ? v.replace(/\{\{(\w+)\}\}/g, (m, k) => this._tokens?.[k] ?? m)
            : v;
        return fill(f);
    }

    /** Only the Point features of a boundary filter: the circle layers draw those. */
    _pointFilter(f) {
        return f === true ? IS_POINT : ['all', f, IS_POINT];
    }

    /** True when an area boundary is drawn under the point. */
    _jurAt(point) {
        const layers = JUR_PICK.filter(l => this.map.getLayer(l));
        return layers.length > 0 && this.map.queryRenderedFeatures(point, { layers }).length > 0;
    }

    /** Outline the selected area(s), as a line around polygons and a ring around points. */
    _applySelected() {
        const m = this.map, f = this._selectedFilter();
        if (m.getLayer('jur-selected')) m.setFilter('jur-selected', f);
        if (m.getLayer('jur-selected-point')) m.setFilter('jur-selected-point', this._pointFilter(f));
    }

    _selectedFilter() {
        const b = this.jur.boundary;
        const key = ['to-string', ['get', b.id_prop]];
        const byId = Array.isArray(this._selectedId) ? ['in', key, ['literal', this._selectedId]] : ['==', key, this._selectedId ?? '__none__'];
        return b.filter ? ['all', this._boundaryFilter(), byId] : byId;
    }

    _fillTokens(s) {
        return typeof s === 'string' ? s.replace(/\{\{(\w+)\}\}/g, (m, k) => this._tokens?.[k] ?? m) : s;
    }

    /**
     * New param tokens: re-filter the boundaries and the selected outline, or,
     * when the tile set itself follows a param, reload it and re-apply the
     * selection and any colours.
     */
    async setBoundaryTokens(tokens) {
        this._tokens = tokens;
        if (!this.jur) return;
        const b = this.jur.boundary;
        if (this._fillTokens(b.url) !== this._url || this._fillTokens(b.source_layer) !== this._srcLayer) {
            this._hoverId = null;
            await this.showJurisdiction(this.jur, tokens);
            this._applySelected();
            if (this._colors) await this.setJurisdictionColors(this._colors);
            return;
        }
        if (!b.filter) return;
        for (const id of ['jur-fill', 'jur-line']) if (this.map.getLayer(id)) this.map.setFilter(id, this._boundaryFilter());
        if (this.map.getLayer('jur-point')) this.map.setFilter('jur-point', this._pointFilter(this._boundaryFilter()));
        this._applySelected();
    }

    /**
     * Colour the boundaries themselves: colors is a Map id → colour (ids as
     * strings, matched by value), or null to restore the plain style. Areas
     * not in the map are left clear but stay clickable.
     */
    async setJurisdictionColors(colors) {
        await this.ready;
        this._colors = colors;
        const m = this.map;
        if (!m.getLayer('jur-fill')) return;
        const st = this._st;
        if (!colors || !colors.size) {
            m.setPaintProperty('jur-fill', 'fill-color', st.fill);
            m.setPaintProperty('jur-fill', 'fill-opacity', ['case', ['boolean', ['feature-state', 'hover'], false], st.hover_opacity, st.opacity]);
            m.setPaintProperty('jur-line', 'line-color', st.line);
            m.setPaintProperty('jur-line', 'line-opacity', st.line_opacity);
            m.setPaintProperty('jur-line', 'line-width', ['interpolate', ['linear'], ['zoom'], 5, 0.4, 10, 1.2]);
            m.setPaintProperty('jur-point', 'circle-color', st.point);
            m.setPaintProperty('jur-point', 'circle-opacity', st.point_opacity);
            return;
        }
        const match = ['match', ['to-string', ['get', this.jur.boundary.id_prop]]];
        for (const [id, c] of colors) match.push(String(id), c);
        match.push('rgba(0,0,0,0)');
        m.setPaintProperty('jur-fill', 'fill-color', match);
        m.setPaintProperty('jur-fill', 'fill-opacity', ['case', ['boolean', ['feature-state', 'hover'], false], 1, 0.82]);
        // thin bands vanish at world zoom; a coloured outline keeps them visible
        const line = match.slice();
        line[line.length - 1] = st.line;
        m.setPaintProperty('jur-line', 'line-color', line);
        m.setPaintProperty('jur-line', 'line-opacity', 0.95);
        m.setPaintProperty('jur-line', 'line-width', ['interpolate', ['linear'], ['zoom'], 1, 1.6, 5, 1.2, 10, 1.2]);
        // points with no score (outside the view) stay faint but clickable
        const pt = match.slice();
        pt[pt.length - 1] = 'rgba(120,120,120,0.35)';
        m.setPaintProperty('jur-point', 'circle-color', pt);
        m.setPaintProperty('jur-point', 'circle-opacity', 0.9);
    }

    /** Hover-highlight one area from outside the map (e.g. a table row); null clears. */
    highlight(id) {
        const m = this.map;
        if (!this.jur || !m.getSource('jur')) return;
        const src = { source: 'jur', sourceLayer: this._srcLayer };
        if (this._hoverId !== null) m.setFeatureState({ ...src, id: this._hoverId }, { hover: false });
        this._hoverId = null;
        if (id === null || id === undefined) return;
        const fid = Number.isFinite(Number(id)) ? Number(id) : id;
        this._hoverId = fid;
        m.setFeatureState({ ...src, id: fid }, { hover: true });
    }

    clearSelection() {
        this._selectedId = null;
        this._applySelected();
        this.clearChoropleth();
    }

    /**
     * rows: [{ [idField]: GEOID, [valueField]: number }], or, when app.tracts lists several
     * grids, { <level id>: rows } with one set of rows per grid, each keyed by its grid's id_prop.
     * spec: theme.map  { id_field, value_field, label, format, ramp, breaks? }
     * Each grid is drawn only within its own minzoom/maxzoom, so a coarse grid can stand in
     * for a fine one at low zoom. Quantile breaks come from the first grid with values.
     */
    async setChoropleth(spec, rows) {
        await this.ready;
        const m = this.map;
        const levels = tractLevels(this.app);
        const byLevel = Array.isArray(rows) ? { [levels[0].id]: rows } : rows || {};
        this.clearChoropleth();

        // with several grids, each grid's rows carry that grid's id_prop column
        const idField = L => (levels.length > 1 ? L.id_prop : spec.id_field);
        const sets = levels.map(L => {
            const values = new Map();
            for (const r of byLevel[L.id] || []) {
                const v = Number(r[spec.value_field]);
                if (Number.isFinite(v)) values.set(String(r[idField(L)]), v);
            }
            return values;
        });
        const first = sets.find(v => v.size);
        if (!first) return null;
        const breaks = spec.breaks || quantileBreaks([...first.values()], spec.ramp.length);
        const colorOf = v => spec.ramp[Math.min(spec.ramp.length - 1, breaks.filter(b => v >= b).length)];

        levels.forEach((L, i) => {
            const values = sets[i];
            if (!values.size) return;
            const src = `tracts-${L.id}`;
            if (!m.getSource(src)) m.addSource(src, { type: 'vector', url: `pmtiles://${L.url}` });
            const zoom = { ...(L.minzoom != null && { minzoom: L.minzoom }), ...(L.maxzoom != null && { maxzoom: L.maxzoom }) };
            const match = ['match', ['to-string', ['get', L.id_prop]]];
            for (const [id, v] of values) match.push(id, colorOf(v));
            match.push('rgba(0,0,0,0)');
            const filter = ['in', ['to-string', ['get', L.id_prop]], ['literal', [...values.keys()]]];
            m.addLayer({
                id: `tract-fill-${L.id}`, type: 'fill', source: src, 'source-layer': L.source_layer, filter, ...zoom,
                paint: { 'fill-color': match, 'fill-opacity': 0.78 },
            }, 'jur-fill');
            m.addLayer({
                id: `tract-line-${L.id}`, type: 'line', source: src, 'source-layer': L.source_layer, filter, ...zoom,
                paint: { 'line-color': '#fff', 'line-width': L.line_width ?? 0.4, 'line-opacity': 0.8 },
            }, 'jur-fill');
        });
        this._choro = { ...spec, levels: levels.map((L, i) => ({ ...L, values: sets[i] })) };
        return { breaks, ramp: spec.ramp, n: first.size };
    }

    clearChoropleth() {
        const m = this.map;
        if (m.getStyle()) for (const l of m.getStyle().layers) if (/^tract-(fill|line)-/.test(l.id)) m.removeLayer(l.id);
        this._choro = null;
    }
}

/**
 * app.tracts as a list of grids, each with an id: a single object (the original form) is one grid.
 *   { id?, url, source_layer, id_prop, line_width?, minzoom?, maxzoom? }
 */
export const tractLevels = app => (Array.isArray(app.tracts) ? app.tracts : app.tracts ? [app.tracts] : [])
    .map((t, i) => ({ ...t, id: String(t.id ?? i) }));

/** The query a theme's map runs on each grid: map.levels[<grid id>], else map.query. */
export const mapQueries = (app, spec) => tractLevels(app).map(L => ({ level: L.id, query: spec.levels?.[L.id] ?? spec.query }));

/* ------------------------------------------------ isochrones & hexagons */

const BAND_COLORS = ['#0f5132', '#2f8f5b', '#7cc59a', '#b9e3c6'];

Object.assign(MapView.prototype, {
    /** Generic click on empty map (used by point-based variants). */
    onMapClick(cb) {
        this.ready.then(() => this.map.on('click', e => cb(e.lngLat)));
    },

    async setOrigin(lngLat) {
        await this.ready;
        if (!this._origin) {
            const el = document.createElement('div');
            el.className = 'origin-marker';
            this._origin = new maplibregl.Marker({ element: el });
        }
        this._origin.setLngLat(lngLat).addTo(this.map);
    },

    clearOrigin() {
        this._origin?.remove();
    },

    /**
     * bands: [{ minutes, geometry }] ascending; `selected` minutes is emphasised.
     * Drawn largest-first so smaller bands sit on top.
     */
    async showIsochrones(bands, selected, { fit = true } = {}) {
        await this.ready;
        const m = this.map;
        const fc = {
            type: 'FeatureCollection',
            features: bands.map((b, i) => ({ type: 'Feature', geometry: b.geometry, properties: { minutes: b.minutes, rank: i, selected: b.minutes === selected } })).reverse(),
        };
        if (m.getSource('iso')) m.getSource('iso').setData(fc);
        else {
            m.addSource('iso', { type: 'geojson', data: fc });
            const color = ['match', ['get', 'rank'], 0, BAND_COLORS[0], 1, BAND_COLORS[1], 2, BAND_COLORS[2], BAND_COLORS[3]];
            m.addLayer({ id: 'iso-fill', type: 'fill', source: 'iso', paint: { 'fill-color': color, 'fill-opacity': ['case', ['get', 'selected'], 0.10, 0.03] } }, 'ref');
            m.addLayer({ id: 'iso-line', type: 'line', source: 'iso', paint: {
                'line-color': color,
                'line-width': ['case', ['get', 'selected'], 2.6, 1.2],
                'line-dasharray': ['case', ['get', 'selected'], ['literal', [1, 0]], ['literal', [2, 1.5]]],
            } });
        }
        if (fit) {
            const b = new maplibregl.LngLatBounds();
            const walk = c => (typeof c[0] === 'number' ? b.extend(c) : c.forEach(walk));
            bands.forEach(x => walk(x.geometry.coordinates));
            const narrow = window.matchMedia('(max-width: 820px)').matches;
            m.fitBounds(b, { padding: narrow ? 20 : 60, duration: 700, maxZoom: 15 });
        }
    },

    clearIsochrones() {
        if (this.map.getSource('iso')) this.map.getSource('iso').setData({ type: 'FeatureCollection', features: [] });
    },

    /**
     * Hexagon choropleth from rows [{ [id_field]: '89283082803ffff', [value_field]: n }].
     * Cell ids must be H3 *strings* (use h3_h3_to_string in SQL; UBIGINTs lose
     * precision as JSON numbers).
     */
    async setHexChoropleth(spec, rows) {
        await this.ready;
        const m = this.map;
        const values = new Map();
        for (const r of rows) {
            const v = Number(r[spec.value_field]);
            if (Number.isFinite(v) && r[spec.id_field]) values.set(String(r[spec.id_field]), v);
        }
        if (!values.size) { this.clearHexChoropleth(); return null; }
        const breaks = spec.breaks || quantileBreaks([...values.values()], spec.ramp.length);
        const colorOf = v => spec.ramp[Math.min(spec.ramp.length - 1, breaks.filter(b => v >= b).length)];
        const fc = { type: 'FeatureCollection', features: [] };
        for (const [id, v] of values) {
            const ring = h3.cellToBoundary(id, true);
            fc.features.push({ type: 'Feature', properties: { id, value: v, color: colorOf(v) }, geometry: { type: 'Polygon', coordinates: [ring] } });
        }
        if (m.getSource('hex')) m.getSource('hex').setData(fc);
        else {
            m.addSource('hex', { type: 'geojson', data: fc });
            m.addLayer({ id: 'hex-fill', type: 'fill', source: 'hex', paint: { 'fill-color': ['get', 'color'], 'fill-opacity': 0.72, 'fill-outline-color': 'rgba(255,255,255,0.6)' } }, m.getLayer('iso-fill') ? 'iso-fill' : 'ref');
            m.on('mousemove', 'hex-fill', e => {
                const f = e.features[0];
                if (!f || !this._hexSpec) return;
                this._popup.setLngLat(e.lngLat).setHTML(`${escapeHtml(this._hexSpec.label)}: <b>${fmt(f.properties.value, this._hexSpec.format)}</b>`).addTo(m);
            });
            m.on('mouseleave', 'hex-fill', () => this._popup.remove());
        }
        this._hexSpec = spec;
        return { breaks, ramp: spec.ramp, n: values.size };
    },

    clearHexChoropleth() {
        if (this.map.getSource('hex')) this.map.getSource('hex').setData({ type: 'FeatureCollection', features: [] });
        this._hexSpec = null;
    },
});

const num = v => (v !== '' && Number.isFinite(Number(v)) ? Number(v) : v);

/** Interior quantile cut points (ramp.length − 1 of them), deduplicated. */
export function quantileBreaks(vals, k) {
    const s = [...vals].sort((a, b) => a - b);
    const out = [];
    for (let i = 1; i < k; i++) {
        const q = s[Math.min(s.length - 1, Math.floor((i / k) * s.length))];
        if (!out.length || q > out[out.length - 1]) out.push(q);
    }
    return out;
}

export function renderLegend(el, spec, info) {
    if (!info) { el.hidden = true; return; }
    const { breaks, ramp } = info;
    const used = ramp.slice(0, breaks.length + 1);
    el.innerHTML = `
        <div class="title">${escapeHtml(spec.label)}</div>
        <div class="ramp">${used.map(c => `<span style="background:${c}"></span>`).join('')}</div>
        <div class="ends"><span>${breaks.length ? '< ' + fmt(breaks[0], spec.format) : ''}</span><span>${breaks.length ? '≥ ' + fmt(breaks[breaks.length - 1], spec.format) : ''}</span></div>
        <div class="tile-note">${escapeHtml(spec.note || 'Census tracts, quantile classes within this area')}</div>`;
    el.hidden = false;
    // per-class hover readout
    el.querySelectorAll('.ramp span').forEach((s, i) => {
        const a = i === 0 ? null : breaks[i - 1];
        const b = i < breaks.length ? breaks[i] : null;
        const txt = a === null ? `< ${fmt(b, spec.format)}` : b === null ? `≥ ${fmt(a, spec.format)}` : `${fmt(a, spec.format)} – ${fmt(b, spec.format)}`;
        hover(s, txt);
    });
}
