/**
 * Optional assistant for a glen-charts app (app.json "chat"). The explorer
 * imports this module only when the app has a chat block, so apps without one
 * load no LLM code and run exactly as before.
 *
 *   "chat": {
 *     "title": "Chat",
 *     "system_prompt": "config/chat.md",      // app guidance, appended to the built-in prompt
 *     "examples": ["…", "…"],                 // suggested questions
 *     "welcome": "…",
 *     "llm_endpoint": "/api/llm",             // a model proxy: the picker offers its tier's models
 *     "llm_models": [{ "value", "label", "endpoint", "api_key" }], "llm_model": "…",   // or a fixed list
 *     "tab": "Chat",                          // a tab of its own beside the map, instead of a dock in the sidebar
 *     "harness_url": "https://cdn.jsdelivr.net/gh/SchmidtDSE/glen-harness@v0.11.1"
 *   }
 *
 * The endpoint or models may instead come from the page's config.json
 * (llm_endpoint, llm_models, llm_model), which a deployment writes at start so
 * no key is in the app.
 *
 * The agent loop, tool registry and chat interface are glen-harness's (the
 * same chat geo-agent apps show), loaded from harness_url. The tools are
 * glen's own, over the explorer's query engine:
 *   query         run SQL; area tokens ({{AOI10}}, {{ID}}, params …) are expanded for the chosen area
 *   current_view  the chosen area, settings, panels and their current results
 *   add_card      show a result as a table or bar chart; the reader can add it to the report,
 *                 where it is a live panel that re-runs for each area
 *   select_area   choose a named area by type and name
 *   set_param     change a setting
 * and, over the map and the leaderboard:
 *   set_layer     switch a map layer on or off
 *   color_areas   colour areas on the map from a query (ids, optionally a value)
 *   zoom_to       fit the map to areas by id, or to a box
 *   clear_map     remove the assistant's colours
 *   get_ranking, set_ranking   read or change the leaderboard's filter and weights
 *   open_view     switch the reader to another tab
 */

import { renderBarChart } from './charts.js';
import { quantileBreaks, renderLegend } from './map.js';
import { clampW } from './leaderboard.js';
import * as F from './filter.js';
import { fmt, escapeHtml } from './format.js';
import { optionValue, optionLabel, paramActive, paramValueLabel, paramValues, multiValue, rangeValue, paramTokenNames } from './engine.js';

const HARNESS = 'https://cdn.jsdelivr.net/gh/SchmidtDSE/glen-harness@v0.11.1';
const RAMP = ['#fde0c5', '#facba6', '#f59e72', '#e8613c', '#b3301b'];   // the assistant's colours, apart from the leaderboard's greens
const HIGHLIGHT = '#d9480f';
const MAX_ROWS = 100;          // rows of a query result passed back to the model
const MAX_CHARS = 20000;

export async function mountChat(explorer) {
    const chat = new Chat(explorer);
    await chat.init();
    return chat;
}

export class Chat {
    constructor(ex) {
        this.ex = ex;
        this.app = ex.config.app;
        this.spec = this.app.chat || {};
        this.pinned = [];                       // card specs added to the report
        this.cards = new Map();                 // id → { spec, rows } shown in chat
        this.tabbed = !!this.spec.tab;          // a tab of its own (explorer view "chat") rather than a dock
    }

    /** Put the cursor in the input (the chat tab, on opening). */
    focus() {
        requestAnimationFrame(() => this.mount?.input?.focus({ preventScroll: true }));
    }

    async init() {
        const dock = this.dock = document.createElement('section');
        let body;
        if (this.tabbed) {
            // the explorer's chat tab shows this element in the report panel; it is made once,
            // so the conversation survives a change of tab
            dock.className = 'chat-dock chat-tab';
            dock.innerHTML = '<div class="chat-body"></div>';
            body = dock.querySelector('.chat-body');
            this.expand = () => {};
        } else {
            dock.className = 'chat-dock compact';      // header and input only, until the reader uses it
            dock.innerHTML = `
                <div class="chat-head">
                    <b>${escapeHtml(this.spec.title || 'Chat')}</b>
                    <button type="button" class="ghost-btn chat-toggle">Show</button>
                </div>
                <div class="chat-body"></div>`;
            this.ex.$('#sidebar').appendChild(dock);
            body = dock.querySelector('.chat-body');
            const toggle = dock.querySelector('.chat-toggle');
            this.expand = (open = true) => {
                dock.classList.toggle('compact', !open);
                toggle.textContent = open ? 'Hide' : 'Show';
            };
            toggle.onclick = () => this.expand(dock.classList.contains('compact'));
        }
        const off = why => { body.innerHTML = `<p class="chat-off">${escapeHtml(why)}</p>`; };

        const rt = this.ex.runtime || {};
        const endpoint = rt.llm_endpoint || this.spec.llm_endpoint || null;
        let models = rt.llm_models || this.spec.llm_models || [];
        if (!endpoint && !models.length) { off('No language model is configured for this app, so the chat is off.'); return; }
        // window.GLEN_HARNESS points a development page at a local checkout
        const base = (this.spec.harness_url || globalThis.GLEN_HARNESS || HARNESS).replace(/\/$/, '');
        const [{ Agent, ToolRegistry, applyProxyModelList }, { ChatUI, buildChatPanel, loadChatDeps }] = await Promise.all([
            import(`${base}/src/index.js`), import(`${base}/ui/index.js`), this.loadGuidance(),
        ]);
        await loadChatDeps();
        let model = rt.llm_model || this.spec.llm_model;
        if (endpoint) {
            // a model proxy (open-llm-proxy): the picker offers the models of the app key's tier
            const cfg = { llm_endpoint: endpoint, ...(rt.llm_api_key ? { llm_api_key: rt.llm_api_key } : {}) };
            try {
                await applyProxyModelList(cfg);
                models = cfg.llm_models;
                model = models.some(m => m.value === model) ? model : cfg.llm_model;
            } catch (err) {
                console.error(err);
                if (!models.length) { off(`The chat is off: ${err.message}`); return; }
            }
        }

        const registry = new ToolRegistry({ memoTools: [] });
        for (const t of this.tools()) registry.registerLocal(t);
        const chat = this;
        // The system prompt carries the current area and settings, so it is rebuilt for every message.
        class GlenAgent extends Agent {
            processMessage(text) {
                this.setSystemPrompt(chat.systemPrompt());
                return super.processMessage(text);
            }
        }
        const config = {
            llm_models: models,
            llm_model: model || models[0].value,
            auto_approve: true,
            max_tool_calls: this.spec.max_tool_calls ?? 15,
            // the report's code chunks would hold unexpanded area tokens, so export is off unless asked for
            export: this.spec.export ?? false,
            welcome: { message: this.spec.welcome || '', examples: this.spec.examples || [] },
        };
        const version = import.meta.url.match(/glen-charts@([^/]+)/)?.[1] || 'dev';
        this.agent = new GlenAgent(config, registry, { clientName: `glen-charts/${version}` });
        const mount = this.mount = buildChatPanel(body, { placeholder: this.spec.placeholder || 'Ask a question' });
        this.ui = new ChatUI(this.agent, config, mount);
        mount.input.addEventListener('focus', () => this.expand(true));
        mount.messages.addEventListener('click', e => { if (e.target.closest('.welcome-example-btn')) this.expand(true); });
    }

    async loadGuidance() {
        this.guidance = this.spec.system_prompt
            ? await fetch(`${this.ex.base}/${this.spec.system_prompt}`, { cache: 'no-cache' }).then(r => (r.ok ? r.text() : '')).catch(() => '')
            : '';
    }


    systemPrompt() {
        const ex = this.ex, app = this.app, s = ex.state;
        const themes = [ex.config.overview, ...ex.config.themes].filter(Boolean);
        const panels = themes.map(t => `### Panel "${t.label}" (theme ${t.id})\n${t.blurb || ''}\n` +
            Object.keys(t.queries).map(q => `Query ${q}:\n\`\`\`sql\n${t.sql[q].trim()}\n\`\`\``).join('\n')).join('\n\n');
        const types = app.jurisdictions.map(j => `${j.id} (${j.label})`).join(', ');
        const params = app.params.map(p => `${p.id} (${p.control === 'range' ? `tokens {{${paramTokenNames(p)[0]}}} and {{${paramTokenNames(p)[1]}}}, the low and high ends of the chosen range` : `token {{${p.token || p.id.toUpperCase()}}}`}${p.multiple ? ', several values at once: the token is a quoted SQL list for IN (...)' : ''}): ${p.options.map(o => `${optionValue(o)}${typeof o === 'object' && o.label ? ` = ${o.label}` : ''}`).join(', ')}${p.multiple && p.any !== undefined ? ` (${p.any} means all)` : ''}${p.when ? ` (only when ${Object.entries(p.when).map(([k, v]) => `${k} is ${[].concat(v).join(' or ')}`).join(' and ')})` : ''}`).join('\n');
        return `You are the assistant in "${app.title || document.title}", a map and report of fixed panels about an area the reader chooses. You answer questions with data, by running SQL on DuckDB (with the spatial, h3 and httpfs extensions) through the query tool. Never invent numbers: every number you state comes from a query result or from current_view.

Area tokens. SQL you pass to query or add_card may use these tokens, which are expanded for the area the reader has chosen:
- {{AOI}}: a SELECT returning DISTINCT (h0, h8), the area's H3 cells at resolution 8.
- {{AOI10}}: a SELECT returning DISTINCT (h0, h8, h10), its cells at resolution 10. Prefer it for people and boundary-sensitive measures.
- {{ID}} and {{KIND}}: the area's id and type, for named areas only (not for drawn areas). {{ID}} is unbound when several areas are chosen together.
- {{IDS}}: the chosen named area's ids, or several areas' ids, as a quoted SQL list for IN (...).
- Settings: ${params ? '\n' + params : 'none.'}
Join on h0 as well as the cell id, as the panel SQL below does: h0 is the partition key. Start with WITH aoi AS MATERIALIZED ({{AOI10}}).

Area types: ${types}${ex.ext.sources.length ? `, and ${ex.ext.sources.map(x => x.label).join(', ')}` : ''}.

Tools:
- current_view: the chosen area, settings and every panel's current results. Call it first when the question is about what the reader sees.
- query: run SQL and read the rows. Keep results small: aggregate, and LIMIT lists.
- add_card: show a result to the reader as a table or a bar chart. Use it whenever a table or chart helps; the reader can add the card to the report, where it re-runs for every area they pick, so write its SQL with the area tokens rather than with a fixed id where the question is about the chosen area, and do not name the area in its title or note. Select only the columns the reader needs, with readable names.
- select_area, set_param: change the area or a setting when the reader asks to. A setting that takes several values takes them comma-separated; an area type that takes several areas adds one with add: true.
${this.mapGuide()}
Style: answer in a few plain sentences, with units, and say what the numbers cover. If a question cannot be answered from the data, say so.

${this.guidance ? `## App guidance\n${this.guidance}\n\n` : ''}## Panels and their SQL
These are the queries behind the panels; reuse their datasets, columns and joins.

${panels}

## Current state
${this.stateText()}`;
    }

    /** The system prompt's lines on the map and leaderboard tools. */
    mapGuide() {
        const layers = this.layers();
        const jurs = this.app.jurisdictions;
        const lines = [];
        if (layers.length) lines.push(`- set_layer: switch a map layer on or off. Layers: ${layers.map(l => `${l.id} (${l.label}${l.group ? `, ${l.group}` : ''})`).join('; ')}.`);
        if (jurs.length) {
            lines.push(`- color_areas: show the reader which areas a query picks out, on the map. Its SQL returns the area ids as id (the ids {{ID}} takes; see each area type's SQL below) and optionally a numeric column to colour by. Use it whenever the answer is a set of areas ("which parcels…", "show me…"). zoom_to fits the map to areas or a box; clear_map removes the colours.`);
            const sqlOf = j => { const t = String(j.aoi10 || j.aoi || '').trim().replace(/\s+/g, ' '); return t.length > 600 ? t.slice(0, 600) + ' …' : t; };
            lines.push(`  Area types and the SQL that maps an id to its cells:\n${jurs.map(j => `  ${j.id}: ${sqlOf(j)}`).join('\n')}`);
        }
        if (this.app.leaderboard) {
            const lb = this.app.leaderboard;
            lines.push(`- get_ranking, set_ranking: the ${lb.tab || 'Leaderboard'} tab ranks every ${(this.ex.leaderboardJur().singular || 'area').toLowerCase()} by a weighted score of percentiles${lb.filter ? `, among those that pass a filter` : ''}. When the reader asks to rank, prioritise, filter or reweigh, call get_ranking for the variables, ${lb.filter ? 'filter fields, presets ' : ''}and current state, then set_ranking; it colours the map by the new score and returns the top areas. Say what you changed.`);
        }
        lines.push('- open_view: move the reader to another tab, only when they ask to see it.');
        return lines.join('\n') + '\n';
    }

    stateText() {
        const s = this.ex.state;
        const a = s.aoi;
        const area = a ? `Area: ${a.label} (type ${a.kind}${a.id != null && a.kind !== 'polygon' ? `, id ${a.id}` : a.ids?.length > 1 ? `, ids ${a.ids.join(', ')}` : ''}).` : 'No area is chosen yet; area tokens are unbound until the reader picks one or you call select_area.';
        const ps = this.app.params.filter(p => paramActive(p, this.app, s.params)).map(p => `${p.label || p.id}: ${p.multiple || p.control === 'range' ? paramValueLabel(p, s.params[p.id]) : optionLabel(p, p.options.find(o => String(optionValue(o)) === String(s.params[p.id])) ?? s.params[p.id])}`).join('; ');
        const views = this.ex.views();
        const tab = views.length > 1 ? `\nThe reader is on the ${views.find(v => v.id === s.view)?.label || s.view} tab${this.tabbed ? ' (the chat is a tab of its own, beside the map)' : ''}.` : '';
        const lb = this.ex.lb?.data ? `\nLeaderboard: filter ${this.ex.lb.filterText() || 'none'}; ${this.ex.lb.stateString() ? `changed from the defaults (${this.ex.lb.stateString()})` : 'default weights'}.` : '';
        const layers = this.layers().filter(l => l.visible).map(l => l.label);
        return `${area}${ps ? `\nSettings: ${ps}.` : ''}${tab}${lb}${this.layers().length ? `\nMap layers on: ${layers.length ? layers.join(', ') : 'none'}.` : ''}`;
    }

    /* --------------------------------------------------------------- tools */

    tools() {
        return [
            {
                name: 'query',
                description: 'Run a DuckDB SQL query and return its rows as JSON. Area tokens such as {{AOI10}} are expanded for the chosen area.',
                inputSchema: { type: 'object', properties: { sql: { type: 'string', description: 'SQL, optionally with area tokens' } }, required: ['sql'] },
                execute: async ({ sql }) => {
                    const rows = await this.run(sql);
                    return clip({ row_count: rows.length, rows: rows.slice(0, MAX_ROWS), truncated: rows.length > MAX_ROWS });
                },
            },
            {
                name: 'current_view',
                description: "The chosen area, the settings, and every panel's current results (first rows of each panel query).",
                inputSchema: { type: 'object', properties: {} },
                execute: () => this.currentView(),
            },
            {
                name: 'add_card',
                description: 'Show a query result to the reader as a table or a horizontal bar chart, in the chat; the reader can add it to the report. Write the SQL with area tokens when it is about the chosen area.',
                inputSchema: {
                    type: 'object',
                    properties: {
                        title: { type: 'string', description: 'Short noun-phrase title' },
                        sql: { type: 'string' },
                        chart: { type: 'string', enum: ['table', 'bar'] },
                        category: { type: 'string', description: 'bar: the column naming each bar' },
                        value: { type: 'string', description: 'bar: the numeric column' },
                        value_label: { type: 'string' },
                        format: { type: 'string', description: 'bar: number format, one of int, num, num1, pct (0-1), usd, acres, compact' },
                        note: { type: 'string', description: 'One sentence under the title saying what is shown' },
                    },
                    required: ['title', 'sql', 'chart'],
                },
                execute: async spec => {
                    if (spec.chart === 'bar' && !(spec.category && spec.value)) throw new Error('A bar card needs category and value columns.');
                    const rows = await this.run(spec.sql);
                    const id = `c${this.cards.size + 1}`;
                    this.cards.set(id, { spec, rows });
                    this.showCard(id);
                    return clip({ shown: true, card: id, row_count: rows.length, first_rows: rows.slice(0, 5) });
                },
            },
            {
                name: 'select_area',
                description: `Choose a named area, by area type and name. Area types: ${this.app.jurisdictions.map(j => j.id).join(', ')}.${this.app.jurisdictions.some(j => j.multiple) ? ` With add: true, ${this.app.jurisdictions.filter(j => j.multiple).map(j => j.id).join(', ')} keep the areas already chosen and add this one.` : ''}`,
                inputSchema: { type: 'object', properties: { type: { type: 'string' }, name: { type: 'string' }, ...(this.app.jurisdictions.some(j => j.multiple) ? { add: { type: 'boolean' } } : {}) }, required: ['type', 'name'] },
                execute: async ({ type, name, add = false }) => {
                    const jur = this.app.jurisdictions.find(j => j.id === type || j.label.toLowerCase() === String(type).toLowerCase());
                    if (!jur) throw new Error(`Unknown area type ${type}.`);
                    const all = await this.ex.engine.listFeatures(jur, this.ex.state.params);
                    const q = String(name).toLowerCase();
                    const f = all.find(x => String(x.name).toLowerCase() === q) || all.find(x => String(x.name).toLowerCase().startsWith(q)) || all.find(x => String(x.name).toLowerCase().includes(q));
                    if (!f) throw new Error(`No ${jur.singular || jur.label} named ${name}.`);
                    // a chat tab stays open: the area is chosen on the map, and its profile is there when the reader opens it
                    const stay = this.tabbed && this.ex.state.view === 'chat';
                    if (!stay && this.ex.state.view !== 'profile') await this.ex.setView('profile', { carry: false });
                    if (this.ex.state.mode !== jur.id) await this.ex.setMode(jur.id);
                    this.ex.pick(f, { replace: !(add && jur.multiple) });
                    const chosen = this.ex.chosen();
                    return chosen.length > 1 ? { selected: chosen.map(x => x.name), type: jur.id, ids: chosen.map(x => x.id) } : { selected: f.name, type: jur.id, id: f.id };
                },
            },
            {
                name: 'set_param',
                description: `Change a setting. ${this.app.params.map(p => `${p.id}${p.multiple ? ' (one or more, comma-separated)' : p.control === 'range' ? ' (low,high)' : ''}: ${p.options.map(optionValue).join(', ')}`).join('; ')}`,
                inputSchema: { type: 'object', properties: { id: { type: 'string' }, value: { type: 'string' } }, required: ['id', 'value'] },
                execute: async ({ id, value }) => {
                    const p = this.app.params.find(x => x.id === id);
                    if (!p) throw new Error(`Unknown setting ${id}.`);
                    if (p.control === 'range') {
                        const v = rangeValue(p, value);
                        if (!v) throw new Error(`${id} takes two of ${p.options.map(optionValue).join(', ')}, as low,high.`);
                        await this.ex.setParam(id, v);
                        return { [id]: v };
                    }
                    if (p.multiple) {
                        const given = Array.isArray(value) ? value.map(String) : p.options.some(o => String(optionValue(o)) === String(value)) ? [String(value)] : String(value).split(',').map(x => x.trim()).filter(Boolean);
                        const bad = given.filter(v => !p.options.some(o => String(optionValue(o)) === v));
                        if (!given.length || bad.length) throw new Error(`${id} takes one or more of ${p.options.map(optionValue).join(', ')}${bad.length ? `; not ${bad.join(', ')}` : ''}.`);
                        const v = multiValue(p, given);
                        await this.ex.setParam(id, v);
                        return { [id]: paramValues(p, v) };
                    }
                    if (!p.options.some(o => String(optionValue(o)) === String(value))) throw new Error(`${id} must be one of ${p.options.map(optionValue).join(', ')}.`);
                    await this.ex.setParam(id, value);
                    return { [id]: value };
                },
            },
            ...this.mapTools(),
            ...(this.app.leaderboard ? this.rankingTools() : []),
        ];
    }

    /* ---------------------------------------------------------- map tools */

    /** The map layers the reader can switch, with their state. */
    layers() {
        return (this.ex.overlays || []).filter(o => o.toggle).map(o => {
            const cb = this.ex.$(`#overlay-legend .ov[data-ov="${CSS.escape(o.id)}"] input`);
            return { id: o.id, label: o.toggle, group: o.group || null, visible: cb ? cb.checked : o.visible !== false };
        });
    }

    /** The area type whose boundaries the map colours: the chosen one, else the leaderboard's, else the first. */
    async mapJur() {
        const ex = this.ex, s = ex.state;
        if (s.jur) return s.jur;
        const jur = this.app.leaderboard ? ex.leaderboardJur() : this.app.jurisdictions[0];
        if (!jur) throw new Error('This app has no area type to colour.');
        await ex.setMode(jur.id, { keepFeature: true });
        return jur;
    }

    async fitIds(jur, ids) {
        const want = new Set(ids.map(String));
        const feats = (await this.ex.engine.listFeatures(jur, this.ex.state.params)).filter(f => want.has(String(f.id)));
        const boxes = feats.map(f => ['xmin', 'ymin', 'xmax', 'ymax'].map(k => Number(f[k]))).filter(b => b.every(Number.isFinite));
        if (!boxes.length) return 0;
        const [x0, y0, x1, y1] = [Math.min(...boxes.map(b => b[0])), Math.min(...boxes.map(b => b[1])), Math.max(...boxes.map(b => b[2])), Math.max(...boxes.map(b => b[3]))];
        this.ex.mapView.map.fitBounds([[x0, y0], [x1, y1]], { padding: 50, duration: 700, maxZoom: 14 });
        return feats.length;
    }

    mapTools() {
        const layers = this.layers();
        const jurs = this.app.jurisdictions;
        return [
            ...(layers.length ? [{
                name: 'set_layer',
                description: `Switch a map layer on or off. Layers: ${layers.map(l => `${l.id} (${l.label})`).join('; ')}.`,
                inputSchema: { type: 'object', properties: { layer: { type: 'string', description: 'Layer id or label' }, visible: { type: 'boolean' } }, required: ['layer', 'visible'] },
                execute: ({ layer, visible }) => {
                    const q = String(layer).toLowerCase();
                    const o = this.layers().find(l => l.id.toLowerCase() === q) || this.layers().find(l => l.label.toLowerCase() === q) || this.layers().find(l => l.label.toLowerCase().includes(q));
                    if (!o) throw new Error(`No layer ${layer}. Layers: ${this.layers().map(l => l.id).join(', ')}.`);
                    this.ex.mapView.setOverlayVisible(o.id, !!visible);
                    const cb = this.ex.$(`#overlay-legend .ov[data-ov="${CSS.escape(o.id)}"] input`);
                    if (cb) cb.checked = !!visible;
                    return { layer: o.id, label: o.label, visible: !!visible };
                },
            }] : []),
            ...(jurs.length ? [{
                name: 'color_areas',
                description: `Colour areas on the map from a query. The SQL returns a column id with the area ids (${jurs.map(j => j.id).join(', ')}; the ids that {{ID}} takes), and optionally a numeric column named by value, which colours the areas in quantile classes with a legend; without value they are highlighted in one colour. Other areas are left clear. Replaces the assistant's earlier colours and the leaderboard's.`,
                inputSchema: {
                    type: 'object',
                    properties: {
                        sql: { type: 'string' },
                        value: { type: 'string', description: 'Optional numeric column to colour by' },
                        label: { type: 'string', description: 'Legend title: what is coloured, with units' },
                        zoom: { type: 'boolean', description: 'Fit the map to the coloured areas (default true)' },
                    },
                    required: ['sql', 'label'],
                },
                execute: async ({ sql, value = null, label, zoom = true }) => {
                    const jur = await this.mapJur();
                    const rows = (await this.run(sql)).filter(r => r.id !== null && r.id !== undefined);
                    if (!rows.length) throw new Error('The query returned no rows with an id.');
                    const legend = this.ex.$('#map-legend');
                    let colors;
                    if (value) {
                        if (!(value in rows[0])) throw new Error(`The query has no column ${value}.`);
                        const vals = rows.map(r => Number(r[value])).filter(Number.isFinite);
                        const ramp = RAMP;
                        const breaks = quantileBreaks(vals, ramp.length);
                        const colorOf = v => ramp[Math.min(ramp.length - 1, breaks.filter(b => v >= b).length)];
                        colors = new Map(rows.filter(r => Number.isFinite(Number(r[value]))).map(r => [String(r.id), colorOf(Number(r[value]))]));
                        renderLegend(legend, { label, format: 'num1', note: 'Quantile classes among the coloured areas' }, { breaks, ramp });
                    } else {
                        colors = new Map(rows.map(r => [String(r.id), HIGHLIGHT]));
                        legend.innerHTML = `<div class="title">${escapeHtml(label)}</div><div class="ramp"><span style="background:${HIGHLIGHT}"></span></div><div class="tile-note">${colors.size} ${escapeHtml((colors.size === 1 ? jur.singular || jur.label : jur.label).toLowerCase())}</div>`;
                        legend.hidden = false;
                    }
                    await this.ex.mapView.setJurisdictionColors(colors);
                    const shown = zoom ? await this.fitIds(jur, [...colors.keys()]) : null;
                    return clip({ colored: colors.size, area_type: jur.id, ...(zoom ? { found_on_map: shown } : {}), first_rows: rows.slice(0, 5) });
                },
            }, {
                name: 'zoom_to',
                description: 'Fit the map to areas by id, or to a box [west, south, east, north] in degrees.',
                inputSchema: { type: 'object', properties: { ids: { type: 'array', items: { type: 'string' } }, bbox: { type: 'array', items: { type: 'number' } } } },
                execute: async ({ ids = null, bbox = null }) => {
                    if (Array.isArray(bbox) && bbox.length === 4 && bbox.every(Number.isFinite)) {
                        this.ex.mapView.map.fitBounds([[bbox[0], bbox[1]], [bbox[2], bbox[3]]], { padding: 40, duration: 700 });
                        return { bbox };
                    }
                    if (!ids?.length) throw new Error('Give ids or a bbox.');
                    const n = await this.fitIds(await this.mapJur(), ids);
                    if (!n) throw new Error('None of those ids is a known area.');
                    return { zoomed_to: n };
                },
            }, {
                name: 'clear_map',
                description: "Remove the colours that color_areas or set_ranking put on the map.",
                inputSchema: { type: 'object', properties: {} },
                execute: async () => {
                    await this.ex.mapView.setJurisdictionColors(null);
                    this.ex.$('#map-legend').hidden = true;
                    return { cleared: true };
                },
            }] : []),
            {
                name: 'open_view',
                description: `Switch the reader to another tab: ${this.ex.views().filter(v => v.id !== 'chat').map(v => `${v.id} (${v.label})`).join(', ')}. Only when the reader asks to see one: it moves them away from this chat.`,
                inputSchema: { type: 'object', properties: { view: { type: 'string' } }, required: ['view'] },
                execute: async ({ view }) => {
                    const v = this.ex.views().find(x => x.id === view || x.label.toLowerCase() === String(view).toLowerCase());
                    if (!v) throw new Error(`No tab ${view}.`);
                    await this.ex.setView(v.id, { carry: false });
                    return { view: v.id };
                },
            },
        ];
    }

    /* ------------------------------------------------------ ranking tools */

    /** The leaderboard with its data loaded; off its own tab it draws into a detached element. */
    async leaderboard() {
        const ex = this.ex;
        const lb = ex.ensureLeaderboard();
        if (ex.state.view !== 'leaderboard' && (!lb.data || lb.el.isConnected || lb.params !== ex.state.params)) {
            lb.el = document.createElement('div');
            lb.token++;
            await lb.load(ex.state.params, ex.paramNote());
        }
        if (!lb.data) throw new Error('The ranking could not be loaded.');
        return lb;
    }

    rankingSummary(lb, top = 10) {
        const res = lb.result || lb.compute();
        const pillars = lb.data.pillars;
        const rows = res.rows.filter(r => r.rank).sort((a, b) => a.rank - b.rank).slice(0, Math.max(0, Math.min(50, top)));
        return {
            ranked: res.ranked, in_view: res.inView, of: lb.data.rows.length,
            filter: lb.filterText() || 'none',
            weights: Object.fromEntries(pillars.map(p => [p.theme.id, lb.state.pillars[p.theme.id] ?? 1])),
            changed_variables: Object.fromEntries(Object.entries(lb.state.vars).filter(([k, v]) => {
                const p = this.app.leaderboard.pillars?.find(x => k.startsWith(x.theme + '.'));
                const d = p?.variables?.[k.slice(p.theme.length + 1)] || {};
                return v.w !== clampW(d.weight ?? 1) || v.rev !== !!d.reverse;
            }).map(([k, v]) => [k, v.rev ? -v.w : v.w])),
            top: rows.map(r => ({ rank: r.rank, id: r.id, name: r.name, overall: round1(r.overall), ...Object.fromEntries(pillars.map(p => [p.theme.id, round1(r.pillars[p.theme.id])])) })),
        };
    }

    rankingTools() {
        const spec = this.app.leaderboard, fl = spec.filter;
        return [{
            name: 'get_ranking',
            description: "The leaderboard's current filter, weights and top-ranked areas, and the variables and filter fields it can use.",
            inputSchema: { type: 'object', properties: { top: { type: 'integer', description: 'How many top areas to list (default 10, at most 50)' } } },
            execute: async ({ top = 10 } = {}) => {
                const lb = await this.leaderboard();
                return clip({
                    ...this.rankingSummary(lb, top),
                    pillars: lb.data.pillars.map(p => ({ id: p.theme.id, label: p.label, variables: p.variables.map(v => ({ key: v.key, label: v.label, weight: lb.state.vars[v.key]?.w ?? 1, reversed: !!lb.state.vars[v.key]?.rev, higher_is_better: v.dir > 0 })) })),
                    ...(fl ? {
                        filter_fields: lb.data.filterFields.map(f => ({ field: f.field, label: f.label, type: f.type || 'number', ...(f.type === 'text' ? { options: f.options?.slice(0, 40) } : { min: f.min, max: f.max }) })),
                        presets: (fl.presets || []).map(p => ({ id: p.id, label: p.label })),
                    } : {}),
                });
            },
        }, {
            name: 'set_ranking',
            description: 'Change the leaderboard: its filter (a preset, or groups of conditions), the theme weights and the variable weights. The map is coloured by the new overall score and the top areas are returned. Weights run from 0 (off) to 3 in steps of 0.25. Call get_ranking first for the field names and variable keys.',
            inputSchema: {
                type: 'object',
                properties: {
                    preset: { type: 'string', description: 'A filter preset id; replaces the filter' },
                    filter: { type: 'array', description: 'Replaces the filter: a list of groups that must all hold, each a list of conditions of which any one holds. A condition is [field, op, value], op one of >=, >, <=, <, =, != (numbers) or in, nin (value a list of strings). [] clears the filter.', items: { type: 'array', items: { type: 'array' } } },
                    weights: { type: 'object', description: 'Theme id → weight', additionalProperties: { type: 'number' } },
                    variables: { type: 'object', description: 'Variable key (theme.variable) → weight; a negative weight reverses its direction', additionalProperties: { type: 'number' } },
                    reset: { type: 'boolean', description: 'Start from the default filter and weights' },
                    top: { type: 'integer' },
                },
            },
            execute: async ({ preset = null, filter = null, weights = null, variables = null, reset = false, top = 10 }) => {
                const ex = this.ex;
                const lb = await this.leaderboard();
                if (reset) lb.setStateString('');
                if (preset !== null) {
                    const p = (fl?.presets || []).find(x => x.id === preset || x.label?.toLowerCase() === String(preset).toLowerCase());
                    if (!p) throw new Error(`No preset ${preset}. Presets: ${(fl?.presets || []).map(x => x.id).join(', ') || 'none'}.`);
                    lb.state.filter = F.fromConfig(p.groups, fl.fields);
                }
                if (filter !== null) {
                    if (!fl) throw new Error('This leaderboard has no filter.');
                    const known = new Set(fl.fields.map(f => f.field));
                    const bad = filter.flat().map(c => (Array.isArray(c) ? c[0] : c?.f)).filter(f => !known.has(f));
                    if (bad.length) throw new Error(`Unknown filter fields: ${[...new Set(bad)].join(', ')}. Call get_ranking for the fields.`);
                    lb.state.filter = F.fromConfig(filter, fl.fields);
                }
                for (const [t, w] of Object.entries(weights || {})) {
                    if (!(t in lb.state.pillars)) throw new Error(`No theme ${t}. Themes: ${Object.keys(lb.state.pillars).join(', ')}.`);
                    lb.state.pillars[t] = clampW(w);
                }
                for (const [k, w] of Object.entries(variables || {})) {
                    if (!(k in lb.state.vars)) throw new Error(`No variable ${k}. Call get_ranking for the keys.`);
                    lb.state.vars[k] = { w: clampW(Math.abs(w)), rev: Number(w) < 0 };
                }
                if (ex.state.view === 'leaderboard') lb.renderBody();
                else {
                    await this.mapJur();
                    lb.result = lb.compute();
                    ex.colorByScore(lb.result);
                }
                ex.writeHash();
                return clip(this.rankingSummary(lb, top));
            },
        }];
    }

    async run(sql) {
        const aoi = this.ex.state.aoi;
        const expanded = aoi ? this.ex.engine.expandFor(sql, await this.ex.engine.prepared(aoi), 'chat') : sql;
        if (/\{\{\w+\}\}/.test(expanded)) throw new Error('The SQL uses area tokens, but no area is chosen. Ask the reader to choose one, or call select_area.');
        return this.ex.engine.client.query(expanded, { aoi });
    }

    async currentView() {
        const ex = this.ex, aoi = ex.state.aoi;
        const out = { state: this.stateText(), panels: [] };
        if (!aoi) return out;
        for (const t of [ex.config.overview, ...ex.orderedThemes()].filter(Boolean)) {
            const res = {};
            await Promise.all(Object.keys(t.queries).map(async q => {
                try { res[q] = (await ex.engine.run(t, q, aoi)).slice(0, 20); } catch (err) { res[q] = `failed: ${err.message.slice(0, 200)}`; }
            }));
            out.panels.push({ panel: t.label, theme: t.id, results: res });
        }
        return clip(out);
    }

    /* ------------------------------------------------------------- display */

    showCard(id) {
        const { spec, rows } = this.cards.get(id);
        const el = document.createElement('div');
        el.className = 'chat-message assistant card-msg';
        el.innerHTML = `<section class="card chat-card"><h4>${escapeHtml(spec.title)}</h4>${spec.note ? `<p class="card-blurb">${escapeHtml(spec.note)}</p>` : ''}<div class="plot"></div></section><button type="button" class="ghost-btn chat-pin">Add to report</button>`;
        this.ui.addElement(el);
        renderCardBody(el.querySelector('.plot'), spec, rows);
        const b = el.querySelector('.chat-pin');
        b.onclick = () => {
            this.pinned.push({ ...spec, id });
            b.disabled = true;
            b.textContent = 'Added to report';
            const r = this.ex.$('#report');
            if (this.ex.state.view === 'profile' && this.ex.state.aoi) {
                r.appendChild(this.pinnedCard(this.pinned[this.pinned.length - 1], this.ex.state.aoi, () => true));
                r.lastElementChild.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            }
        };
    }

    /** Cards added from chat, as live report panels re-run for this area. Called by the explorer after the themes. */
    renderPinned(report, aoi, isCurrent) {
        for (const spec of this.pinned) report.appendChild(this.pinnedCard(spec, aoi, isCurrent));
    }

    pinnedCard(spec, aoi, isCurrent) {
        const card = document.createElement('section');
        card.className = 'card theme-card chat-pinned';
        card.innerHTML = `
            <div class="card-head"><h3><span class="dot"></span>${escapeHtml(spec.title)}</h3><button type="button" class="ghost-btn" title="Remove from the report">Remove</button></div>
            ${spec.note ? `<p class="card-blurb">${escapeHtml(spec.note)}</p>` : ''}
            <div class="plot skeleton" style="height:80px"></div>
            <details class="method"><summary>Method &amp; SQL</summary><div class="method-body"><p>Added from the chat. The query re-runs for each area.</p><pre></pre></div></details>`;
        card.querySelector('.card-head button').onclick = () => {
            this.pinned = this.pinned.filter(p => p !== spec);
            card.remove();
        };
        const plot = card.querySelector('.plot');
        let sql = spec.sql;
        try { sql = this.ex.engine.expandFor(spec.sql, aoi, spec.title); } catch (err) { sql = `-- ${err.message}\n${spec.sql}`; }
        card.querySelector('pre').textContent = sql;
        this.run(spec.sql).then(rows => {
            if (!isCurrent()) return;
            plot.classList.remove('skeleton');
            plot.style.height = '';
            renderCardBody(plot, spec, rows);
        }).catch(err => {
            if (!isCurrent()) return;
            plot.classList.remove('skeleton');
            plot.style.height = '';
            plot.innerHTML = `<div class="err">Query failed for this area: ${escapeHtml(err.message.split('\n')[0].slice(0, 160))}</div>`;
        });
        return card;
    }
}

/** A card's table or bar chart. */
export function renderCardBody(el, spec, rows) {
    if (!rows?.length) { el.innerHTML = '<div class="sub">No rows for this area.</div>'; return; }
    if (spec.chart === 'bar') {
        renderBarChart(el, { category: spec.category, series: [{ field: spec.value, label: spec.value_label || spec.value }], format: spec.format || 'num', sort: 'desc', limit: 25 }, rows);
        return;
    }
    const cols = Object.keys(rows[0]).slice(0, 8);
    const cell = v => (typeof v === 'number' ? fmt(v, Number.isInteger(v) ? 'int' : 'num1') : v === null || v === undefined ? '—'
        : escapeHtml(Array.isArray(v) ? v.join('; ') : String(v).replace(/^(\d{4}-\d{2}-\d{2})[ T]00:00:00(\.0+)?Z?$/, '$1')));
    el.innerHTML = `<div class="table-wrap"><table class="chat-table"><thead><tr>${cols.map(c => `<th>${escapeHtml(c)}</th>`).join('')}</tr></thead><tbody>${rows.slice(0, 50).map(r => `<tr>${cols.map(c => `<td class="${typeof r[c] === 'number' ? 'num' : ''}">${cell(r[c])}</td>`).join('')}</tr>`).join('')}</tbody></table></div>${rows.length > 50 ? `<div class="sub">First 50 of ${rows.length} rows.</div>` : ''}`;
}

const round1 = v => (v === null || v === undefined ? null : Math.round(v * 10) / 10);

/** JSON for the model, cut to MAX_CHARS. */
function clip(obj) {
    const s = JSON.stringify(obj);
    return s.length > MAX_CHARS ? s.slice(0, MAX_CHARS) + '… [truncated]' : s;
}
