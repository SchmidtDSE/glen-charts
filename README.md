# glen-charts

A library for small, static web apps that profile an area: pick a place, or a whole region, and see a set of themed panels (headline numbers, charts, rankings) computed with fixed SQL over the cloud-native DuckDB geo catalog. Every panel is SQL you can read, export and re-run in R or Python. No AI model is involved unless an app adds the optional [chat](#chat), whose answers show the SQL they ran.

An app is configuration: `config/app.json`, one folder per theme with its SQL, and precomputed `data/`. The library supplies the page layout, the map, the query engine (MCP server or DuckDB-wasm in the browser), the charts, the report export with runnable code and data citations, and a precompute CLI.

> **Frozen at v0.27.1 (2026-12-06).** glen-charts takes no new features, only fixes that a pinned page needs. Its building blocks are moving into [glen](https://github.com/SchmidtDSE/glen), so that one library serves maps, chat and charts; see [SchmidtDSE/glen#572](https://github.com/SchmidtDSE/glen/issues/572). Pages pinned to a glen-charts tag keep working, and each moves to glen when glen gives the same answers.

Status: **0.27.1**. Extracted from [tpl-cities](https://github.com/boettiger-lab/tpl-cities) and the [ca-30x30 Assessment Explorer](https://github.com/boettiger-lab/ca-30x30/tree/main/assessment). Both run on it; see [DESIGN.md](DESIGN.md) for the plan. `example/` is a complete minimal app.

## An app in four files

```
index.html                  your header + one <main id="glen"> + the module below
config/app.json             area types, params, map, labels
config/themes/<id>/theme.json + *.sql
data/                       written by the precompute CLI
```

```html
<link rel="stylesheet" href="https://cdn.jsdelivr.net/gh/SchmidtDSE/glen-charts@v0.4.4/core/style.css">
<link rel="stylesheet" href="app/style.css">   <!-- optional: override the :root palette tokens -->
...
<main id="glen"></main>
<script type="module">
  import { createExplorer } from 'https://cdn.jsdelivr.net/gh/SchmidtDSE/glen-charts@v0.4.4/core/explorer.js';
  createExplorer();               // or createExplorer({ extensions }) — see below
</script>
```

The page also loads MapLibre GL and PMTiles (see `example/index.html`). All fetches are relative to the page, so an app can be served from any path, including behind an auth proxy.

## Theming

The page's own stylesheet can override the palette tokens on `:root` (see the top of `core/style.css`): `--primary`, `--accent`, `--chrome-bg`, `--card-bg`, `--surface`, `--backdrop`, `--text`, `--text-2`, `--text-3`, `--line`, `--line-strong`, `--hover`, `--grid`, and for a dark theme also `--header-bg`, `--header-fg`, `--overlay-bg` (map legends), `--code-bg`, `--skeleton-a` / `--skeleton-b`, `--mix-base` (the base colour tints are mixed with, white by default) and `--on-primary` (text on primary-coloured buttons). `--header-h` sets the header height. Nothing in the library hard-codes a light surface colour, so a dark palette needs no other overrides.

## config/app.json

| Field | Meaning |
|---|---|
| `id` | short key for the reader's saved settings (sidebar width, settings height, code language) |
| `title`, `intro` | page title; HTML shown before an area is chosen |
| `mcp_url` | the duckdb-geo MCP server. A `config.json` next to the page with `mcp_server_url` overrides it at run time |
| `mcp_max_in_flight` | queries a page sends at once (default 3); the rest wait in the page, and their 300 s timeout starts when they are sent. Keeps one page from taking every query slot on a shared server |
| `engine` / `wasm` | `"mcp"` (default) or `"wasm"`; `wasm` holds the DuckDB-wasm options (see `core/wasm.js`) |
| `view` | initial map `{ center, zoom }` |
| `basemap` | `"light-gray"` (default), `"dark-gray"`, `"natgeo"`, `"satellite"`, or `{ tiles, attribution, ref_tiles?, label?, maxzoom? }`; `ref_tiles` is a label layer drawn above the data |
| `basemaps` | the basemaps a switch on the map offers, as names or objects like `basemap`; by default `basemap` and `"satellite"`. `basemap` picks the one shown first. `false`, or a list of one, leaves the switch out |
| `overview`, `themes` | theme folder names (or paths) under `config/themes/`; the overview card is always shown, the themes are toggled |
| `jurisdictions` | area types; see below |
| `statewide` | optional whole region: `{ aoi, aoi10, label, kind_label?, description?, selectable? }`. Gives a region mode (unless `selectable: false`) and "California: …" comparisons on every tile and a tick on bar charts |
| `params` | user-chosen settings that enter the SQL; see below |
| `reference` | optional published source to compare with on the region's own view: `{ values: "data/report.json", label, chart_label?, title?, citation?, url?, note? }` |
| `labels` | `{ area, sections, place_hint, map_chips }` step titles |
| `controls` | `{ collapse }`: whether the settings fold into one summary line once an area is chosen; see [The settings panel](#the-settings-panel) |
| `format` | `{ nodata: "—", pct_decimals: "auto" | 1 }` |
| `boundary_style` | `{ fill, opacity, hover_opacity, line, line_opacity, selected, selected_width, selected_opacity, point, point_opacity }` |
| `tracts` | `{ url, source_layer, id_prop, line_width? }` for themes that color tracts (`theme.map`). `line_width` is the cell outline width, a number or a MapLibre expression (default 0.4); use a zoom expression for cells only a pixel or two wide at the landing zoom. A list of grids, each with an `id` and a `minzoom` and/or `maxzoom`, swaps grids by zoom, e.g. a coarse H3 grid zoomed out and a fine one zoomed in; see `theme.map.levels` |
| `area_sources` | the library's own area sources, turned on without a page script: `[{ "type": "polygon", "label": "Draw or upload an area", "description": "…", "kind_label": "Drawn area" }]`. Types `polygon` and `isochrone` (which reads `routing` and `isochrones`); `id` names the mode when there are two of one type; `compare_with` sets the area type a drawn area is ranked among; `"res": 8` (polygon) fills at resolution 8 with no `{{AOI10}}`, about 49 times fewer cells for apps whose SQL reads only `h8`, at the cost of the boundary following res-8 cells (a 50 km box keeps about 2% fewer edge cells). See [Drawn areas among an area type](#drawn-areas-among-an-area-type) |
| `default_mode` | the area mode a link with no `#…` opens on, when there is more than one |
| `default_area` | `{ jurisdiction, id }`: the area whose profile a link with no `#…` opens on, instead of an empty picker |
| `live_note` | text shown when a named area has no precomputed file |
| `project_url`, `export_css` | source link and extra CSS for the exported report |
| `report` | the printable report's cover and citation; see [Report](#report) |
| `extensions` | path of the app's extension module, for the precompute CLI |
| `data_base` | folder holding `data/`, when a site variant shares another's |
| `live_results` | `true` runs a query's `all` SQL through the query server when its `precompute results` file is missing, once per page, so the leaderboard and percentile strips work with no precompute. A profile still runs its one-area query. Suits a few thousand areas on a private server; precompute for a large or public app |
| `pages` | extra tabs that show an HTML file, e.g. an About page: `[{ "id": "about", "label": "About", "file": "config/about.html", "full": true, "sources": true }]`. `full` hides the map and gives the panel the whole width; `sources` appends the citations of every dataset the app queries, from `data/sources.json` (`precompute sources`). The tab is kept in the link (`?view=about`) |
| `chat` | an optional assistant; see [Chat](#chat). Without this block no LLM code loads |
| `overlays` | map layers under the boundaries, as the extension `overlays` (below) with a declared popup; `"tiles"` (an XYZ raster URL, such as a TiTiler COG endpoint) instead of `url` and `source_layer` draws a raster layer, at 75% opacity unless `paint` sets `raster-opacity`; `"toggle": "Label"` adds a switch in the map legend: `popup_title` (a property) and `popup_fields` (`["Country", ["Area (ha)", "Area"]]`); `"visible": false` starts the layer switched off; `"above": true` draws it over the boundaries (and leaderboard colours) instead of under them; `"popup_priority": true` shows its popup rather than the area's wherever one of its features is under the pointer, for features that lie inside areas such as project footprints (without it the area's popup wins); a click still selects the area underneath; `"param_filters"` shows only the features that match the current settings (see [Overlay filters](#overlay-filters)) |

An area type:

```json
{ "id": "county", "label": "Counties", "singular": "County", "peer_label": "California counties",
  "aoi":   "SELECT DISTINCT h0, h8 FROM ... WHERE GEOID = '{{ID}}'",
  "aoi10": "SELECT DISTINCT h0, h8, h10 FROM ... WHERE GEOID = '{{ID}}'",
  "list":  "SELECT id, name, xmin, ymin, xmax, ymax FROM ...",
  "list_params": false,
  "boundary": { "url": "https://.../county.pmtiles", "source_layer": "county", "id_prop": "GEOID", "name_prop": "NAMELSAD",
                "filter": ["==", ["get", "STATEFP"], "06"] } }
```

- `list` rows need `id`, `name` and a bounding box. A box with `xmin > xmax` crosses the antimeridian and is fitted across it.
- Ids match by value, so a numeric id in the tiles (`20001.0`) finds `20001` in the list.
- `list_params: true` when the list depends on a param (areas that exist only at some settings); it is then re-read when the param changes.
- The boundary `filter` may contain param tokens (`"{{WIDTH}}"`, filled as a number when numeric) and follows the param.
- The boundary `url` and `source_layer` may contain param tokens too, for areas with one tile set per param value (`".../level_0{{LEVEL}}.pmtiles"`); the boundaries reload when the param changes, keeping the selection and leaderboard colours.
- The boundary `name_prop` may contain param tokens too, for tile sets whose name field differs.
- Point features in the boundary tiles are drawn as circles, with the same hover, click, selection ring and leaderboard colours as polygons, so an area type may be a set of sites. `boundary_style` takes `point` and `point_opacity` for their plain colour. Points with no leaderboard score stay grey and clickable.
- `boundary.style` overrides `app.boundary_style` for one area type, e.g. `{ "selected": "#c2410c", "selected_width": 1.2 }` for a thin outline on detailed polygons.
- `select_max_zoom` caps the zoom when the map fits to a chosen area, so a small area's neighbours stay in view (`14` suits parcels). Without it the map fits the area's box.
- `picker: "map"` chooses areas by clicking the map only: the search box gives way to `labels.place_hint` (e.g. "Click a coastline on the map").
- `multiple: true` lets the reader choose several areas of the type at once. Each pick from the list adds one, shown as a removable tag under the search box. A map click adds an area, or removes it if it is already chosen. The chosen areas are outlined together, the map fits to all of them, and the profile covers their union: `{{AOI}}` and `{{AOI10}}` are the `UNION` of each area's `aoi`/`aoi10`. The title lists the names, and the link holds the ids, comma-separated (`#county/06001,06013`). With several areas `{{ID}}` is unbound (and no precomputed single-area rows apply); use `{{IDS}}`, the ids as a quoted SQL list bound for one area or several, as in `GEOID IN ({{IDS}})`. Extension code reads them as `aoi.ids`. With one area chosen, everything is as without `multiple`. Opening a leaderboard row chooses that area alone, and so does the assistant's `select_area` unless it passes `add: true`. A chosen area stays chosen when a setting change leaves it out of the list.

### Params

```json
"params": [{ "id": "width", "label": "Band width", "token": "WIDTH", "options": [5, 10, 20, 50], "default": 10, "format": "{} km" }]
```

A query that does not depend on every param says which it uses: `"queries": { "site": { "file": "site.sql", "params": [] } }`. Its precomputed files and the whole-region file are then keyed by those params only, so `precompute` runs it once rather than once per combination, and changing an unrelated setting never sends it to a live query.

A param is drawn as a segmented control (or, with `"control": "slider"`, as a slider over its options, for ordered settings such as a resolution), kept in the link (`?width=20`), expanded as `{{WIDTH}}` in every SQL template (area, list and theme), and part of every cache key and precomputed file path. Its value is always one of its options, so it is safe in SQL. An option may be `{ "value": ..., "label": ... }`.

A slider param can hold offsets from a value that depends on the chosen area, such as a species' measured threshold that the reader may move up or down:

```json
{ "id": "adjust", "label": "Leaf threshold in °C", "token": "ADJUST", "control": "slider",
  "options": [-2, -1.5, -1, -0.5, 0, 0.5, 1, 1.5, 2], "default": 0,
  "relative": { "theme": "exposure", "query": "base", "field": "leaf_c", "format": "num1",
                "note": "The slider starts at the team's value, {} °C.", "offset_format": "{} °C from the team's value" } }
```

Once an area is chosen, the explorer runs `relative.query` (a theme query returning `field` in its first row) and labels each stop as that base plus the offset, so the reader sees absolute values. The token, the link and the cache key keep the offset, so a shared link means "the team's value plus 1" for whichever area it names. Before an area is chosen the stops show signed offsets; `offset_format` labels the offset in the report's settings line.

With `"control": "number"` a param is drawn as a box for a typed number instead, for a setting a reader may want to set exactly, such as a threshold. A typed value is held to the nearest option (and to the first or last option past either end), so the value is still one of the options and still safe in SQL; give the options at the precision the box should take, such as steps of 0.1. With `relative` the box shows and takes absolute values, base plus offset, and is disabled until an area is chosen. The line under the box gives the range a value is held to.

A headline, a chart, a chart series or `app.reference` may carry `"when": { "<param id>": value }` (or a list of values) to apply only at those settings. A setting that changes what a number means can then swap its tiles and labels, and keep a published reference value off a view it does not describe:

```json
"reference": { "values": "data/report.json", "label": "Report", "when": { "manager": "all" } },
...
{ "query": "protection", "field": "frac_gap12", "label": "In 30x30", "when": { "manager": "all" } },
{ "query": "protection", "field": "frac_gap12", "label": "Manager's land in 30x30", "when": { "manager": ["federal", "state"] } }
```

The export runs only the queries of the items shown.

A single-choice option may carry its own `tokens`, bound while it is chosen, so one setting can switch several templates at once. A source switch can then name each source's tile set, layer and name field together:

```json
{ "id": "source", "label": "Source", "token": "SOURCE", "default": "a",
  "options": [{ "value": "a", "label": "Source A", "tokens": { "UNIT_URL": "https://.../a.pmtiles", "UNIT_NAME": "name" } },
              { "value": "b", "label": "Source B", "tokens": { "UNIT_URL": "https://.../b.pmtiles", "UNIT_NAME": "facility_name" } }] }
```

The tokens are config text, not reader input, so they are safe in SQL and in boundary fields; they are not part of the file and cache key, which the option's value already sets.

A param may carry `when` too, which makes it a drill-down: its control shows only at those settings of the params before it, and elsewhere it is held at its default and left out of the file and cache key, so adding it does not rename the files of the settings it does not apply to. Under Federal, say, a second control picks one agency:

```json
{ "id": "agency", "label": "Agency", "token": "AGENCY", "default": "all", "when": { "manager": "federal" },
  "options": [{ "value": "all", "label": "All federal" }, { "value": "usfs", "label": "Forest Service" }] }
```

The keys are then `manager-state`, `agency-all_manager-federal` and `agency-usfs_manager-federal`.

With `"multiple": true` the reader may choose several options at once. The param is drawn as toggle pills, each chosen one highlighted, or as a menu when it has more than 8 options (see below). Its value is a list of options in option order:

```json
{ "id": "ptype", "label": "Project type", "token": "PTYPE", "multiple": true, "any": "Any", "default": "Any",
  "options": ["Any", "Acquisition", "Easement", "Restoration"] }
```

- The token is a SQL list: `'Acquisition', 'Restoration'`, with quotes doubled inside values, or bare numbers when every option is a number. Use it as `x IN ({{PTYPE}})` or `list_has_any(types, [{{PTYPE}}])`. Extension tokens get the list as `params.ptype`.
- `any` names an option that stands for all of them. It is exclusive: choosing it clears the others, and choosing another clears it. Clearing the last other pill falls back to it. Without `any`, the last pill cannot be cleared. Test it in SQL as `'Any' IN ({{PTYPE}}) OR ...`.
- `default` may be one value or a list.
- An option's `group` (`{ "value": "wcb", "label": "WCB", "group": "State" }`) puts its pill under a heading for the group, and the heading chooses the whole group, or clears it when all of it is chosen. Options without a group come first. Other fields on an option are ignored, so extension tokens may read their own from `app.params`.
- Option values may not contain a comma: the link and `set_param` separate values with commas A warning is logged when the config loads if one does.
- The link holds the list comma-separated (`?ptype=Acquisition,Restoration`), and the file and cache key joins it with `~` (`ptype-Acquisition~Restoration`; not `+`, which some servers, S3 among them, read as a space in a path). The report's settings line, the export and the assistant's `set_param` (comma-separated values) take lists too.
- A `when` that names a multiple param matches only when every chosen value is one it names.
- `precompute --param ptype=all` runs each option on its own, not every combination. `--param ptype=a,b` runs that one list. Other choices run live.
- Past 8 options the param is drawn as a menu: a button naming the choice ("All funders", "WCB, DWR", "State (19)" for a whole group, "WCB +2" past two names) over a checklist with a heading for each group, which chooses the group and shows how many of it are chosen. Past 12 options the checklist has a filter box, which matches option labels and group names. `"control": "menu"` draws a menu at any size, and `"control": "pills"` keeps pills at any size.
- `multiple` does not combine with `control: "slider"` or `"number"`.

With `"control": "range"` the value is two of the options, which are ordered stops, drawn as a slider with two handles. It binds `{{<TOKEN>_MIN}}` and `{{<TOKEN>_MAX}}`, or the two names in `"tokens"`:

```json
{ "id": "years", "label": "Years", "token": "YEAR", "control": "range", "options": [1990, 2000, 2010, 2015, 2020, 2025],
  "default": [2000, 2025], "all_label": "All years" }
```

```sql
WHERE year BETWEEN {{YEAR_MIN}} AND {{YEAR_MAX}}
```

- The default is the full span. The value is held to the declared stops, low first, so it is safe in SQL.
- The link holds `?years=2000,2020`, and the file and cache key `years-2000~2020`. The settings line shows "Years: 2000 – 2020", or `all_label` for the full span. The assistant's `set_param` takes `2000,2020`.
- Clicking a stop moves the nearer handle.
- `precompute --param years=all` runs every span (low ≤ high); `--param years=2000,2020` runs one.

### The settings panel

The settings (area type, area, params and sections) sit above the report in a box at most 40% of the sidebar tall, and scroll inside it. The bar under the box drags its height (arrow keys move it too, and a double-click resets it); the height is kept for the reader under the app's `id`. A pick list under a search box floats over the sidebar, so the box does not clip it.

Once an area is chosen, the settings can fold into one line that names the area and each setting ("Assembly District 5 · All funders · All years"), with an Edit button that opens them again; the Hide settings tab on the bar folds them. `app.controls.collapse` sets when they fold by themselves on the first area chosen (from the list, the map or a link, but not the whole region):

- `"auto"` (the default): only when the settings overflow their box, as on a phone or with many params.
- `true`: always.
- `false`: never, and the Hide settings tab is not shown.

```json
"controls": { "collapse": true }
```

### Phones

At 820px wide or less the sidebar becomes a bottom sheet over a full-height map, as in glen. Its handle drags it between three heights: lowered, with only the top of the settings showing, half the screen, and full. A tap on the handle raises it a step (and from full lowers it to half), and the arrow keys move it too. Choosing an area raises a lowered sheet to half. The map's legends and attribution sit above the sheet, and an area fitted to the map lands in the part that shows. Compare mode keeps the map above the panel.

## Themes

`config/themes/<id>/theme.json`:

```json
{ "label": "Park access", "color": "#2a78d6", "blurb": "...", "method": "...",
  "queries": { "stats": { "file": "stats.sql", "all": "stats-all.sql" } },
  "headlines": [ { "query": "stats", "row": { "variable": "x" }, "field": "value", "label": "...", "format": "pct",
                   "compare": true, "reference": "path.in.values", "rank": { "field": "value" } } ],
  "charts": [ { "type": "bar", "query": "...", "category": "label", "series": [{ "field": "frac", "label": "..." }],
                "stacked": true, "format": "pct", "compare": { "field": "frac" } } ],
  "map": { "query": "...", "id_field": "GEOID", "value_field": "v", "label": "...", "format": "pct", "ramp": ["#...", "..."] } }
```

A headline's `area_template` names the area under the value, with `{}` the area's label: `"area_template": "of {}"` reads "of Sonoma County" on a county and "of California" on the whole region, so a share is not mistaken for the region's when the region's value is shown beneath it.

`map.type: "hex"` draws H3 cells instead of tracts: `id_field` holds each cell's id as a string (`h3_h3_to_string`), so the page needs [h3-js](https://github.com/uber/h3-js).

When `app.tracts` lists several grids, `map.levels` names the query for each grid by its id (`{ "h6": "map_h6", "h7": "map" }`; a grid not named uses `map.query`). Each grid's rows carry that grid's `id_prop` column, and fixed `breaks` keep the colours the same across grids (quantile breaks come from the first grid).

Template tokens in theme SQL: `{{AOI}}` (the area's res-8 cells, `h0, h8`), `{{AOI10}}` (res-10 cells), `{{ID}}` and `{{KIND}}` for a named area (not for the whole region or a drawn polygon; `{{ID}}` not for several areas together), `{{IDS}}` (the named area's ids as a quoted SQL list), every param token, and any token the app registers. Tokens inside `--` comments are left as written. An unbound token is reported with the template's name; it never hides precomputed rows, because SQL is only expanded when it has to run. A query's optional `all` file computes the same rows for **every** area of a type at once, with an `id` column; the precompute CLI writes its results and the browser then serves each area from that file, and `percentile-strip` reads it as the distribution. Tokens in an `all` file: params, `{{KIND}}`, and `{{CELLS10}}` when the area type defines `cells10`.

**Formats:** `int`, `num`, `num1`, `num2`, `compact`, `pct` (0–1), `pct100`, `usd`, `acres`, `km2`, `ha`, `meters`, `degC`, `tempC`, `per1k`, `ordinal`, `text`. A NULL or NaN shows as `format.nodata`; bar charts leave it out rather than drawing zero.

### Chart types

- `bar` (default): grouped or stacked horizontal bars; `label_lines: 2` wraps long row labels; `pivot` builds rows from several one-row queries; `statewide_row` sets this area beside the region (and `reference_row` beside a published value).
- `percentile-strip`: one row per variable; a strip of every area's raw value with this area marked, the raw value, and its percentile rank among all areas of its type.

  ```json
  { "type": "percentile-strip", "title": "...", "query": "stats", "key": "variable", "label": "label", "value": "value",
    "format": "num1", "format_field": "fmt", "scale": "log", "scale_field": "scale",
    "rank_field": "pct", "rank_scale": 1, "direction_field": "dir", "peer_label": "coastal ecoregions", "note": "...",
    "label_lines": 2 }
  ```

  The rank is `rank_field` (0–100, times `rank_scale`; use 100 for a 0–1 `PERCENT_RANK`) when given, so the number on screen is the one in the exported SQL. Otherwise it is the mid-rank (share below plus half the ties), flipped where `direction_field` is negative. Without a distribution (a param value that was not precomputed) the row shows the raw value and says the rank is unavailable. A drawn area is placed among the areas of its comparison type; see [Drawn areas among an area type](#drawn-areas-among-an-area-type).

## Leaderboard

`app.json` `leaderboard` adds a second tab that ranks every area of one type by a combined score the reader can re-weight. It reads only precomputed all-areas results (`precompute results`), so every theme it uses needs an `all` SQL file.

```json
"leaderboard": {
  "jurisdiction": "ecoregion", "tab": "Leaderboard", "profile_tab": "Profile", "default": true,
  "title": "Coastal ecoregions, ranked", "intro": "<p>…</p>",
  "pillars": [{ "theme": "carbon", "query": "carbon", "weight": 1,
                "variables": { "irrecoverable_density": { "weight": 0 }, "fishing_effort": { "reverse": true } } }],
  "overall": { "label": "Overall", "note": "…" },
  "scope": { "theme": "priority", "query": "priority", "field": "priority_share", "min": 0.5,
             "detail_field": "priority_countries", "label": "Priority countries", "global_label": "Global", "note": "…" },
  "map": { "label": "Overall score", "ramp": ["#f7fcb9", "#c2e699", "#78c679", "#31a354", "#006837"] }
}
```

- Each pillar query returns one row per (area, variable) with `variable`, `label`, `value` and `dir` (+1 when higher is better, −1 when lower is better).
- Scoring runs in the browser. A variable's percentile is the mid-rank of `dir × value` among the areas in view (0–100, ties share the midpoint of their rank range); with every area in view it equals a SQL mid-rank `pct`. A pillar score is the weighted mean of its variables' percentiles; the overall score is the weighted mean of the pillar scores.
- The scoring panel sets pillar weights and, per variable, on/off, weight and direction. Weights run from 0 to 3. `pillars[].weight` and `variables` set the defaults; a ± column shows each area's change in rank from them.
- `scope` adds a Global / subset switch: the subset is the areas whose `field` (from the first row of that theme's results) is at least `min`. Percentiles are recomputed among the subset.
- `filter` adds a filter builder above the scoring, so the reader decides which areas are ranked. Its fields come from one precomputed query with one row per area:

  ```json
  "filter": { "theme": "parcel", "query": "parcel", "default": "corridors",
    "fields": [{ "field": "herd_max", "label": "Largest share of a herd", "unit": "%" },
               { "field": "easement_cost", "label": "Easement cost", "format": "usd", "scale": "log" },
               { "field": "county", "label": "County", "type": "text" }],
    "presets": [{ "id": "corridors", "label": "Corridors and winter ranges", "description": "…",
                  "groups": [[["gcrp", "<", 5]], [["herd_max", ">=", 10], ["winter_max", ">=", 50]]] }] }
  ```

  A filter is a list of groups that must all hold, and a group holds when any one of its conditions does, so the preset above reads "Grassland CRP under 5, and a herd share of 10 or more or winter range of 50 or more". Numeric fields take ≥, >, ≤, <, = and ≠ with a number box and a slider over the field's range (`"scale": "log"` spreads skewed values such as costs); an area with no value fails. Text fields take "is one of" or "is not one of" over their values (or `options`). Presets fill the builder with a filter the reader can then edit, and `default` names the one applied on opening. Areas that fail leave the view as areas outside the scope do: percentiles and ranks are recomputed among the areas that pass. The filter is kept in the link (`filter=herd_max.ge.10,winter_max.ge.50|gcrp.lt.5`) and noted in the CSV header. A drawn area has no field values and is not filtered.
- With a `filter` (or `"area_filter": true`), the reader may also draw an area on the map or upload GeoJSON polygons, and only the areas whose point lies inside are ranked; clearing it ranks them all again. The point is the list row's `x` and `y` when the `list` query returns them (give an interior point for irregular areas), else the middle of its box. The test runs in the browser with no query, and the area is not kept in the link.
- Names in the table show the area on the map; › opens its profile. Clicking the map finds the area's row. With `"open_on_click": true`, a name or a map click opens the profile instead, zoomed to the area. The map colours areas by overall score.
- `default: true` makes the leaderboard the landing view (a link without `view=leaderboard` still opens the profile it names).
- The view and any non-default scoring are kept in the URL (`?view=leaderboard&score=scope=priority;carbon=2;carbon.irrecoverable_mt=-1`), so a re-weighted view is a link. The CSV download records the scoring it used.

### Drawn areas among an area type

An area from a source (a drawn or uploaded polygon, a travel-time area) is compared with one area type: the source's `compare_with` in `area_sources` (`compareWith` for `polygonSource()` and `isochroneSource()`), else the leaderboard's `jurisdiction`. `"compare_with": false` turns it off. Each theme's queries still run live over `{{AOI}}`; what the comparison adds is where the result would fall among the type's precomputed areas.

- `percentile-strip` draws the type's areas as ticks and the drawn area as the dot. Its percentile counts it as one more member of the type, by the leaderboard's mid-rank rule, with direction from `direction_field` or else the row's `dir`. `rank_field` is not used, since a query over one drawn area cannot rank it.
- With a leaderboard over that type, the profile opens with a card giving the drawn area's overall and pillar scores under the leaderboard's current weights, and the rank it would take: "3rd of 220" among 219 areas plus itself. The card shows its progress while the pillar queries run. The leaderboard gets a "Rank your own area" button (`leaderboard.draw_label` renames it) that opens the profile in the draw mode.
- On the leaderboard, a drawn area chosen in the profile is one more row, marked "your area", at the rank it would take, with the card's scores. Its rank is one plus the number of areas in view that score higher as the table shows them, of their count plus one, so the areas' own ranks do not move. It re-places itself when weights, variables, directions or settings change, and stays in view whatever the name filter. In a `scope` view it is in or out by the same rule as the areas, from its own scope query. Opening the leaderboard scrolls the table to its row once, unless the reader has scrolled or is editing the scoring by then; a "Show its row" link in the note under the table does it again. Its row's name or › returns to its profile; it is not a CSV row, but the CSV's header notes its rank. Going to the leaderboard keeps the drawn area and its source: the profile comes back to it, unless a different area was chosen on the leaderboard.
- A rank column that a theme's `all` query computes (a `pct`) comes back empty from a query over one drawn area. `"drawn_pct": { "field": "pct", "key": "variable", "value": "value", "dir": "dir", "scale": 1 }` on the query fills it the same way, so bar charts and tiles on it work; `scale: 0.01` for a 0–1 column. A headline or chart that cannot apply to a drawn area (a pillar score from the `all` query, say) takes `"drawn": false` to be left off for areas from a source.
- Only some variables compare fairly between a drawn area and whole areas: shares, means and densities do, totals do not. Mark a variable `"comparable": false` in the pillar's `variables`, or return a `comparable` column that is false in the query's rows. Such a variable shows its value without a percentile, and is left out of the drawn area's scores; the card names what it left out.
- A drawn area's SQL sees only `{{AOI}}`, so a query whose named areas are filtered in the area type's `aoi` (a band width, say) needs the same filter in the theme SQL for drawn areas; see `example/config/themes/physical/stats.sql`.

## Chat

An app may add an assistant beside the report. It is optional: the explorer imports `core/chat.js` only when `app.json` has a `chat` block, so an app without one loads no LLM code and every panel stays fixed, reviewable SQL.

```json
"chat": {
  "title": "Chat",
  "tab": "Chat",
  "system_prompt": "config/chat.md",
  "examples": ["Which of these grants have no match requirement?"],
  "welcome": "Ask about this area.",
  "llm_endpoint": "/api/llm"
}
```

- `llm_endpoint` names a model proxy ([open-llm-proxy](https://github.com/boettiger-lab/open-llm-proxy)), and the model picker offers the models of the app key's tier, with its default selected, as in glen apps. A fixed list may be given instead as `llm_models` (`[{ "value", "label", "endpoint", "api_key" }]`) and `llm_model`. Either may come from `config.json` next to the page, so a deployment can point at a server-side proxy and keep keys out of the app.
- `tab` puts the chat in a tab of its own, beside the map, after the profile, leaderboard and pages; a string names the tab (`true` uses `title`). Without it the chat is a dock under the report. The tab's conversation is kept when the reader moves between tabs, and choosing an area on the map from the chat tab keeps the chat open.
- The agent loop and the chat interface are [glen-harness](https://github.com/SchmidtDSE/glen-harness)'s, loaded from `harness_url` (default: glen-harness v0.11.1 on jsDelivr, the version glen v4.12 uses). It is the chat geo-agent apps show: a stop button (and Esc) to end a turn, each turn's tool calls and SQL in a collapsible list, a model selector and the auto-approve and reasoning toggles. Its colours follow the app's `--primary`. A development page can set `window.GLEN_HARNESS` to a local checkout.
- The chat's session export is off by default, because its SQL holds the area tokens unexpanded; `"export": true` turns it on.
- The assistant's tools work through the explorer's own query engine: `query` (SQL, with the area tokens `{{AOI}}`, `{{AOI10}}`, `{{ID}}`, `{{KIND}}` and every param expanded for the chosen area), `current_view` (the area, settings and every panel's current results), `add_card`, `select_area` and `set_param`.
- Over the map: `set_layer` switches a map layer (an overlay with a `toggle`) on or off; `color_areas` colours the areas whose ids a query returns, in one colour or in quantile classes of a value column, with a legend, and fits the map to them; `zoom_to` fits the map to areas or a box; `clear_map` removes the colours. With a leaderboard, `get_ranking` gives its variables, filter fields, presets, current state and top areas, and `set_ranking` changes the filter (a preset, or groups of conditions), the theme weights and the variable weights, colours the map by the new score and keeps the change in the link, so the leaderboard tab opens with it. `open_view` moves the reader to another tab when they ask.
- `add_card` shows a result as a table or a bar chart in the chat. **Add to report** turns it into a report panel whose SQL re-runs for each area the reader picks, with its SQL under "Method & SQL" like any other panel.
- The system prompt describes the tools and tokens, lists every panel's SQL template so the model can reuse its datasets and joins, and appends the app's own `system_prompt` file.

## Report

Beside **Export** (a self-contained HTML file with every query's code and output), the **Report** button opens the view on the screen as a document to print or save as PDF, for readers rather than re-runners. A cover gives the title, the map as the reader framed it (redrawn at a fixed landscape size) and the overview's headline numbers. One section per theme follows, each on a new page, with its tiles and charts as rendered, extension charts included. The back matter gives the app's notes, each theme's method, a "how to cite" line, the link to the live view and the dataset citations from `data/sources.json`. Pages carry a running header (title and settings) and page numbers. The report reuses the page's stylesheets, so apps restyle it with their own CSS. It prints on white paper, so it starts from the library's default palette tokens even when an app re-themes `:root` (a dark theme would otherwise print light text on white); set tokens on `body.pr-body` to style the report. Each chart prints at the width it was drawn at on screen, so text is the same size in every chart. The browser's print dialog saves it ("Save as PDF").

```json
"report": {
  "title": "{area}",
  "subtitle": "{kind} · {settings}",
  "org": "Example Lab",
  "logo": "img/logo.svg",
  "accent": "#006837",
  "page": "letter",
  "citation": "{org}{app}: {title}. Report generated {date}. {url}",
  "note": "<p>Shown under About this report.</p>"
}
```

Every field is optional. Title templates take `{area}`, `{kind}`, `{settings}` (the param summary) and `{app}`; an extension's `reportTitle(aoi, ctx)` gives a title that depends on the settings, such as "BLM land in Mojave Desert". `logo` is a URL or a list of `{ src, alt }`; `page` is `"letter"` or `"A4"`; the citation template adds `{title}`, `{org}` (with its full stop), `{date}`, `{year}` and `{url}`.

## Extensions

What configuration cannot express, an app passes to `createExplorer({ extensions })` from its own module (`app/extensions.js`, also named in `app.json` `extensions` so the CLI gets its tokens and cites its overlays; the CLI imports it under Node, so it must not touch `document` or `maplibregl` at load time):

```js
export default {
  tokens:   { LAND: (aoi, app, params) => '...SQL...' },        // extra template tokens
  charts:   { representation: { load(ctx), render(el, chart, data, ctx), css } },
  overlays: [{ id, url, source_layer, type, paint, popup: props => html, popup_priority, legend: html, toggle: 'Show …',
               param_filters, filter: (params, app) => expression }],         // see Overlay filters
  sources:  [polygonSource()],                                   // area modes beyond the area types; see Area sources
  reportHead: (aoi, ctx) => html,                                // under the report title
  shortName:  label => short,                                    // chart row labels
  reportTitle: (aoi, ctx) => title,                              // the printable report's title for this view
  views:    [{ id, label, full, render(el, ctx) }],             // extra tabs drawn by the app; ctx = { engine, app, explorer }
};
```

### Overlay filters

An overlay can follow the params, showing only the features that match the current settings. Each entry of `param_filters` names a param and a tile property, and keeps the features whose property is among the chosen options' values: each option's own value, or, with `values`, the named field of each option (a value or a list):

```json
"param_filters": [
  { "param": "manager", "property": "MNG_AG_LEV", "values": "levels" },
  { "param": "agency",  "property": "MNG_AGENCY", "values": "agencies" }
]
```

An entry does nothing where its param does not apply (`when`), where its `any` option is chosen, or where a chosen option has no `values` field, so an "All" option shows every feature. Entries that apply are combined, and the overlay's legend gains a line naming the choice ("Showing BLM only"). An overlay's `filter`, a MapLibre expression or, in an extension, `(params, app) => expression | null`, is combined with them. The properties must be in the tiles, not only in the parquet.

A chart type's `load(ctx)` returns its data (default: the query's rows); `ctx` is `{ engine, theme, chart, aoi, isRegion, params, opts }`. Imports of glen-charts from jsDelivr inside an extension module resolve to the local library when the CLI runs it.

### Area sources

A source adds an area mode with its own controls. The library ships two, which `area_sources` in `app.json` turns on without any JavaScript:

- `sources/polygon-source.js`, `polygonSource()`: draw a polygon or upload GeoJSON. Not kept in the link. An upload in Web Mercator (a `crs` naming EPSG:3857, as ArcGIS exports it) is converted to longitude/latitude, and one naming any other projection is refused. Uploaded polygons are simplified at a quarter of the fill resolution's hexagon edge (about 19 m at resolution 10), since H3's polyfill time grows with cells times vertices; the upload message gives the vertex counts before and after. Where simplifying would make a ring cross itself, the original positions are kept on the segments involved. A polygon part of 1,000 km² or more is filled at resolution 8 and expanded to its resolution-10 children: a direct resolution-10 fill of a large area outlasts the query timeout, and the two agree to within 0.01% of cells. A polygon smaller than one resolution-10 cell (about 1.5 ha, so many parcels) gets the cell under an interior point. A page fills a drawn or uploaded area once: the first query fills it and returns its cells compacted (`h3_compact_cells`), and every chart's query lists those cells and expands them to their children instead of filling the polygon again. The cells stay in the page and the queries; nothing is written to storage. Queries list the cells when that is shorter SQL than the polygons, up to 1,000,000 cells; otherwise (a small drawn polygon, say) each query fills the polygon.
- `sources/isochrone-source.js`, `isochroneSource()`: the area reachable from a point (map click or address search) by walking, cycling or driving within a time budget, from a [Valhalla](https://github.com/valhalla/valhalla) router. Its bands add `{{BANDS10}}` (every cell with the smallest band that reaches it), `{{ORIGIN_LAT}}` and `{{ORIGIN_LON}}` to theme SQL, and the point, mode and time are kept in the link (`#@37.8,-122.27?mode=walk&t=15`). Configured in `app.json`:

  ```json
  "routing":    { "url": "https://valhalla1.openstreetmap.de" },
  "isochrones": { "modes": ["walk", "bike", "drive"], "minutes": [5, 10, 15], "default_mode": "walk", "default_minutes": 15,
                  "geocode_bbox": [-124.5, 32.5, -114.1, 42.1], "hint": "Click anywhere in California to start" }
  ```

An app whose only area mode is a source opens on it, and leaves the mode out of the link. A source is an object:

```js
{ id, label, description, kindLabel,
  mount(stepEl, ctx),            // draw its controls; ctx = { mapView, engine, app, setAoi, select, showHint, hideHint, showMessage, writeHash }
  activate({ restoring }), deactivate(),
  pause?(),                      // keep the area while the leaderboard is open: stop drawing or taking map clicks;
                                 // activate({ restoring: true }) resumes. Without it the area is dropped.
  reportHead?(aoi) → html,       // under the report title
  hashState?() → { path, query }, restore?(path, query),   // state kept in the link
  hashable: false }              // instead of hashState/restore: not kept in the link
```

## Compare mode

`core/compare.js`, `createCompare()`, is a second page shell for apps that score many units against comparison sets rather than profile one area. The reader picks a country, draws or uploads focal polygons (each shape or GeoJSON feature is its own unit), chooses a comparison set for each other role (a catalog preset, drawn or uploaded polygons, or none) and a basket of metrics. Every focal unit is then scored metric by metric in the browser (`core/score.js`): its mid-rank percentile among the floor and ceiling units, its percentage contrast with the floor median, and its retention of the ceiling median, with the median across the basket and its leave-one-metric-out range.

`app.json` holds a `compare` block:

```json
"compare": {
  "countries": "data/countries.json",
  "default_country": "PE",
  "strata": { "label": "Ecoregion", "plural": "ecoregions", "sql": "SELECT h0, h8, ECO_ID AS stratum, ECO_NAME AS name FROM ..." },
  "landscapes": [{ "id": "strata", "label": "Same ecoregions", "default": true }, { "id": "country", "label": "Whole country" }],
  "roles": [
    { "id": "focal", "label": "Focal farms", "singular": "Focal farm", "color": "#c2410c", "help": "..." },
    { "id": "floor", "label": "Floor", "color": "#8a6d3b", "default": "cocoa",
      "presets": [{ "id": "cocoa", "label": "...", "countries": ["PE"], "sql": "SELECT h9::VARCHAR AS id, NULL AS name, h9 AS cell FROM ... WHERE h0 IN ({{H0S}})" }] },
    { "id": "ceiling", "label": "Ceiling", "color": "#1d6b44", "default": "wdpa", "presets": [{ "...": "..." }] }
  ],
  "precompute": { "countries": ["PE"] },
  "map_cells": "SELECT DISTINCT h0, h8 FROM read_parquet('.../countries/hex/h0=*/data_0.parquet') WHERE country = '{{ISO2}}' AND h0 IN ({{H0S}})",
  "layers_page": "layers.html"
}
```

- The country list holds `{ id, iso3, name, bbox, h0s }` per country and sets `{{ISO2}}`, `{{ISO3}}` and `{{H0S}}` (its resolution-0 cells, for partition pruning) in every query.
- A preset's `sql` returns `(id, name, cell)`, one row per H3 cell of each unit. `map: { pmtiles, source_layer, id_prop, name_prop }` draws its units from a tile set; otherwise single-cell units are drawn as hexagons from their ids, which needs [h3-js](https://github.com/uber/h3-js).
- `strata.sql` returns `(h0, h8, stratum, name)`. With the "strata" landscape, comparison units count only in the strata the focal units touch.
- Each theme has one query, `units`, over `{{UNITS}}`: a relation of `(grp, id, stratum, cell)` rows with cells at resolution 8, 9 or 10. It returns one row per `(grp, id, stratum, variable)` with `value`, the area-weighted mean over the unit's cells in that stratum, and `w`, the area behind it. The theme lists its `variables`: `{ id, label, dir, format, unit?, default?, source?, resolution?, licence?, range_check? }`. A theme with `"scored": false` holds covariates, which are shown and checked against each set's range but not scored.
- The focal role may list `examples: [{ label, file, countries? }]`, GeoJSON files relative to the app, each shown as a button that loads its polygons into the editor, for demonstrations.
- Drawn and uploaded polygons are filled with resolution-10 cells on the query server; a polygon smaller than one cell gets the cell under an interior point. A run resolves the live units once and writes their cells into each theme query as a literal.
- Catalog presets are read from `precompute baselines` files when they exist, and run live otherwise.
- With more than one focal unit, the ratings card also rates them together as one area: each metric takes the area-weighted median over the units, so one unusual unit cannot move it far, and is then rated as for a single unit. The CSV carries it as unit `all`.
- The map has a layer picker that shows any one variable of the country's themes as hexagons. A hexagon's value comes from its theme's own `units` query with the hexagon treated as a unit, so the map shows what a unit of that size would score. Below zoom 8 the map reads the country's overview from `precompute maps` (resolution 6, about 36 km²); zoomed in, it queries the hexagons in view live at resolution 7, 8 and then 9 (about 10 ha). Colour classes are quantiles of the overview, so they mean the same at every zoom. `compare.map_cells` is the SQL that returns the country's resolution-8 cells `(h0, h8)` for the overview. `#layer=<id>` in the URL opens the explorer with that layer shown.
- `compare.layers_page` names a page documenting each layer (e.g. `"layers.html"`), which each metric then links to. `core/layers.js`, `createLayers({ explorer })`, renders it from the themes: each variable's facts from `theme.json`, then the Markdown file `<theme dir>/layers/<variable id>.md`, rendered with [marked](https://marked.js.org) when the page loads it, then the theme's method and SQL.
- Each focal unit is rated on five bands from the floor median (rank 1) to the ceiling median (rank 5), the quintile ranks of the Wallacea Trust methodology. `compare.rating` sets `basis` (the theme ids the headline rating uses; the other scored themes are rated beside it), and optionally `colors` and `labels`; labels name each role's `anchor` through `{floor}` and `{ceiling}`. A metric whose floor and ceiling medians are too close to separate is left out of the ratings.

## Precompute

```
npx github:SchmidtDSE/glen-charts#v0.14.0 precompute --site <app dir> <job> [args] [flags]
```

| Job | Writes |
|---|---|
| `lists [jur ...]` | `data/lists/<jur>[-<params>].json` |
| `statewide [theme ...]` | `data/statewide.json` (or `data/statewide/<params>.json`) |
| `areas <jur> [id ...]` | `data/areas/<jur>[/<params>]/<id>.json`, every query for each area; skips existing files unless `--force`; `--theme a,b` re-runs only those themes |
| `results [theme ...]` | `data/results/<theme>/<query>/<jur>[-<params>].json` from each query's `all` file; `--jur a,b` limits area types |
| `distributions <jur>` | `data/distributions/<jur>[/<params>]/<theme>.json` from the area files (no queries) |
| `peers [theme ...]` | `data/peers/<theme>/<jur>.json` from a theme's `peers` SQL |
| `sources` | `data/sources.json`, the STAC records of every dataset the config reads or maps (including the extensions module's overlays), for the export's citations |
| `baselines [country ...]` | compare mode: `data/baselines/<country>/<preset>.json`, every catalog preset's units scored on every theme; `--preset a,b` limits presets, `--theme a,b` re-runs only those themes |
| `maps [country ...]` | compare mode: `data/maps/<country>/<theme>.json`, every variable of each theme on the country's resolution-6 hexagons, the map's overview; `--theme a,b` limits the themes |
| (none) | lists, statewide, peers, sources |

`--param width=all` runs every option; `--param width=20` one; the default is each param's default. `MCP_URL` overrides `mcp_url`; `MCP_TIMEOUT_MS` overrides the 300 s query timeout (for a local query server running whole-catalog scans).

The browser always looks for a precomputed file before running a query live, for the whole region as for a named area, and both run the same SQL through the same engine, so a precomputed number is the live number.

## License

BSD 2-Clause; see [LICENSE](LICENSE). Tool use is disclosed in [DISCLOSURE.md](DISCLOSURE.md).
