import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { loadPR, parsePR } from './github.mjs';

const files = new Map(await Promise.all([
    ['/', 'index.html', 'text/html'],
    ['/app.mjs', 'app.mjs', 'text/javascript'],
    ['/style.css', 'style.css', 'text/css'],
].map(async ([route, name, type]) => [route, { type, body: await readFile(new URL(name, import.meta.url)) }])));

export async function startPanel(pr, log, load = loadPR) {
    let data, automation, pending, error, url;
    const refresh = () => {
        if (!pending) {
            pending = load(pr).then(result => {
                data = result;
                error = undefined;
            }).catch(cause => {
                error = cause.message;
                log(`PR Caretaker: ${error}`);
                throw cause;
            }).finally(() => { pending = undefined; });
        }
        return pending;
    };
    function record(input) {
        if (!input || parsePR(input.url).url !== pr.url || Object.keys(input).length !== 6 ||
            !['addressReviews', 'fixCI', 'resolveConflicts', 'markReady'].every(k => typeof input[k] === 'boolean') ||
            !['never', 'ifUnchanged', 'always'].includes(input.merge)) {
            throw new Error('Supply the five observed Agent Merge settings for this exact PR.');
        }
        automation = { ...input, observed: new Date().toISOString() };
        return automation;
    }
    function summary() {
        if (!data) throw new Error(error || 'No PR data yet.');
        return { url: pr.url, title: data.title, head: data.headRefOid, state: data.state,
            merge: data.mergeStateStatus, review: data.reviewDecision, counts: data.counts,
            failures: data.checks.filter(c => c.group === 'failed'),
            unresolved: data.threads.filter(t => !t.resolved).map(t => ({
                url: t.first.url, title: t.first.bodyText.split('\n')[0], outdated: t.outdated,
            })), automation, updated: data.updated, error };
    }

    const server = createServer(async (req, res) => {
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Referrer-Policy', 'no-referrer');
        res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'");
        const send = (status, value, type = 'application/json') => {
            res.writeHead(status, { 'Content-Type': `${type}; charset=utf-8` });
            res.end(type === 'application/json' ? JSON.stringify(value) : value);
        };
        if (`http://${req.headers.host}` !== url || (req.headers.origin && req.headers.origin !== url)) {
            return send(403, { error: 'Invalid origin.' });
        }
        const file = files.get(req.url);
        if (req.method === 'GET' && file) return send(200, file.body, file.type);
        if (req.headers['x-caretaker'] !== 'panel') return send(403, { error: 'Use the canvas.' });
        if (req.method === 'POST' && req.url === '/refresh') {
            try { await refresh(); }
            catch (cause) { return send(502, { data, automation, error: cause.message }); }
        } else if (req.method !== 'GET' || req.url !== '/state') {
            return send(404, { error: 'Unknown route.' });
        }
        send(200, { data, automation, error });
    });
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    url = `http://127.0.0.1:${server.address().port}`;
    server.on('error', cause => log(cause.message));
    return {
        pr, url, refresh, record, summary,
        close: () => new Promise((resolve, reject) => {
            server.close(cause => cause ? reject(cause) : resolve());
            server.closeAllConnections();
        }),
    };
}
