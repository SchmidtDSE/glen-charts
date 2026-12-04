// node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { score, defaultState } from '../core/leaderboard.js';

test('score reuses percentiles across weight changes and gives the same result as without the cache', () => {
    const pillars = [0, 1].map(p => ({ theme: { id: 't' + p }, variables: [0, 1, 2].map(v => ({ key: `t${p}.v${v}`, dir: v === 2 ? -1 : 1 })) }));
    const rows = Array.from({ length: 60 }, (_, i) => ({ id: String(i), inScope: true, vals: Object.fromEntries(pillars.flatMap(p => p.variables.map(v => [v.key, (i * 7 + v.key.length * 13) % 17]))) }));
    const spec = { pillars: pillars.map(p => ({ theme: p.theme.id })) };
    const data = { pillars, rows };
    const st = defaultState(spec);
    for (const p of pillars) for (const v of p.variables) st.vars[v.key] = { w: 1, rev: false };
    const cache = { key: null, pct: new Map() };
    score(data, st, spec, cache);
    assert.equal(cache.pct.size, 6);
    st.pillars.t1 = 3;
    st.vars['t0.v1'] = { w: 2, rev: true };          // a reversed variable gets its own entry
    const a = score(data, st, spec, cache), b = score(data, st, spec);
    assert.equal(cache.pct.size, 7);
    assert.deepEqual(a.rows.map(r => [r.overall, r.rank]), b.rows.map(r => [r.overall, r.rank]));
});
