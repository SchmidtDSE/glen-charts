/**
 * Minimal MCP client for the duckdb-geo server — one stateless POST per call.
 *
 * Works in the browser and in Node ≥ 18 (global fetch), so the precompute
 * script and the app share exactly the same query path.
 *
 * Every query is wrapped so DuckDB returns a single JSON array (one cell),
 * which sidesteps parsing the server's markdown table output.
 *
 * A client sends at most maxInFlight calls at once (default 3) and queues the
 * rest, so one page's charts do not take every query slot on a shared server
 * at the same moment. The timeout starts when a call is sent, not while it
 * waits in the queue.
 */

let _id = 0;

export class McpQueryClient {
    /**
     * headers: extra request headers, e.g. { Authorization: 'Bearer …' } for a private replica (Node only; never put a secret in browser code).
     * maxInFlight: calls sent at once; the rest wait their turn.
     */
    constructor(url, { timeoutMs = 300000, headers = {}, maxInFlight = 3 } = {}) {
        this.url = url;
        this.timeoutMs = timeoutMs;
        this.headers = headers;
        this.maxInFlight = Math.max(1, maxInFlight);
        this.inFlight = 0;
        this.waiting = [];
    }

    async callTool(name, args) {
        if (this.inFlight >= this.maxInFlight) await new Promise(resolve => this.waiting.push(resolve));
        else this.inFlight++;
        try {
            return await this.send(name, args);
        } finally {
            // hand the slot straight to the next call, or free it
            const next = this.waiting.shift();
            if (next) next();
            else this.inFlight--;
        }
    }

    async send(name, args) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
        try {
            const res = await fetch(this.url, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Accept': 'application/json, text/event-stream',
                    ...this.headers,
                },
                body: JSON.stringify({
                    jsonrpc: '2.0', id: ++_id, method: 'tools/call',
                    params: { name, arguments: args },
                }),
                signal: ctrl.signal,
            });
            if (!res.ok) throw new Error(`MCP HTTP ${res.status}`);
            const text = await res.text();
            const msg = parseRpc(text);
            if (msg.error) throw new Error(msg.error.message || 'MCP error');
            const out = msg.result?.content?.map(c => c.text).join('\n') ?? '';
            if (msg.result?.isError || /^\s*SQL Error/i.test(out)) throw new Error(out.slice(0, 600));
            return out;
        } finally {
            clearTimeout(timer);
        }
    }

    /** Run SQL and return an array of row objects. */
    async query(sql) {
        const wrapped = `SELECT CAST(to_json(list(__q)) AS VARCHAR) AS __json FROM (\n${sql.trim().replace(/;\s*$/, '')}\n) __q`;
        const text = await this.callTool('query', { sql: wrapped });
        return extractJson(text);
    }
}

function parseRpc(text) {
    // Streamable HTTP may answer with plain JSON or an SSE stream.
    const t = text.trim();
    if (t.startsWith('{')) return JSON.parse(t);
    let last = null;
    for (const line of t.split('\n')) {
        if (line.startsWith('data:')) {
            const m = JSON.parse(line.slice(5));
            if (m.result || m.error) last = m;
        }
    }
    if (!last) throw new Error('Empty MCP response');
    return last;
}

function extractJson(text) {
    const a = text.indexOf('[');
    const b = text.lastIndexOf(']');
    if (a < 0 || b < a) return [];   // zero rows → to_json(list()) is NULL
    return JSON.parse(text.slice(a, b + 1));
}
