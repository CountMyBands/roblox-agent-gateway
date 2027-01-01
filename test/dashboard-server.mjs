// A dashboard server for browser tests: the dashboard's files from disk, and
// /api/* passed through to a real gateway (the hub's admin token added here, so
// the page acts as the hub's own window). The test controls what the page
// meets:
//   mode 'up'      the gateway's answers as they are
//   mode 'api500'  every /api call fails with 500 (the gateway is broken)
//   stop()/start() the whole server goes away and comes back on the same port (a restart)
//   override(file, source)  serves other code for one dashboard file (a view that throws)
//   answer(fn)     fn({method, path, body, json}) sees every /api answer on its way back (path without /api) and may
//                  return {status, json} to answer that instead; null passes it through, answer(null) stops
//   refuse(fn)     fn({method, path}) sees every /api call before the gateway does and may return {status, json}: the
//                  gateway never gets that call, so nothing changes there; refuse(null) stops
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUSY_PC_MS } from './helpers.mjs';
import { NETWORK_ADMIN_TOKEN_HEADER } from '../src/constants/network.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dashboard');
const TYPES = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };

/**
 * app.js waits 8 s for a page's or window's script, then shows "hit an error" until someone presses Retry. Chrome on a
 * full processor is later than that (2027-01-01), and no wait in a test gets past it, so the page waits BUSY_PC_MS here.
 * @param {Buffer} source
 */
function patientApp(source) {
  const limit = /const VIEW_LOAD_TIMEOUT_MS = \d+;/g;
  const text = source.toString('utf8');
  if (text.match(limit)?.length !== 1) throw new Error('dashboard/app.js no longer has one VIEW_LOAD_TIMEOUT_MS: change patientApp in test/dashboard-server.mjs with it');
  return text.replace(limit, `const VIEW_LOAD_TIMEOUT_MS = ${BUSY_PC_MS};`);
}

/** @param {{upstream: {base: string, token: string}}} o */
export async function startDashboardServer({ upstream }) {
  patientApp(fs.readFileSync(path.join(ROOT, 'app.js'))); // throws here, not as a page that does not load
  let mode = 'up';
  let up = upstream;
  /** @type {Map<string, string>} */
  const overrides = new Map();
  /** @type {((o: {method: string, path: string, body: *, json: *}) => ({status?: number, json: *}|null|undefined|Promise<*>))|null} */
  let answering = null;
  /** @type {((o: {method: string, path: string}) => ({status: number, json: *}|null|undefined))|null} */
  let refusing = null;
  const server = http.createServer(async (req, res) => {
    const url = new URL(String(req.url), 'http://x');
    try {
      if (url.pathname.startsWith('/api/')) {
        if (mode === 'api500') { res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: 'broken on purpose (test)' })); return; }
        const no = refusing?.({ method: String(req.method), path: url.pathname.slice('/api'.length) });
        if (no) { req.resume(); res.writeHead(no.status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(no.json)); return; }
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const headers = { [NETWORK_ADMIN_TOKEN_HEADER]: up.token };
        if (req.headers['content-type']) headers['content-type'] = String(req.headers['content-type']);
        const r = await fetch(`${up.base}${url.pathname}${url.search}`, { method: req.method, headers, ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) });
        const body = Buffer.from(await r.arrayBuffer());
        if (answering) {
          const read = (/** @type {Buffer} */ b) => { try { return JSON.parse(b.toString('utf8')); } catch { return null; } };
          const own = await answering({ method: String(req.method), path: url.pathname.slice('/api'.length), body: chunks.length ? read(Buffer.concat(chunks)) : null, json: read(body) });
          if (own) { res.writeHead(own.status ?? 200, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(own.json)); return; }
        }
        res.writeHead(r.status, { 'content-type': r.headers.get('content-type') ?? 'application/octet-stream', 'cache-control': 'no-store' });
        res.end(body);
        return;
      }
      const rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname).replace(/^\/+/, '');
      const file = path.join(ROOT, rel);
      if (!file.startsWith(ROOT)) { res.writeHead(403); res.end(); return; }
      const type = TYPES[path.extname(file)] ?? 'application/octet-stream';
      if (overrides.has(rel)) { res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' }); res.end(overrides.get(rel)); return; }
      const data = await fs.promises.readFile(file);
      res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
      res.end(rel === 'app.js' ? patientApp(data) : data);
    } catch (e) {
      if (!res.headersSent) res.writeHead(e?.code === 'ENOENT' ? 404 : 502);
      res.end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(null)));
  const port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
  return {
    base: `http://127.0.0.1:${port}`,
    /** @param {'up'|'api500'} m */
    setMode(m) { mode = m; },
    /** @param {{base: string, token: string}} u */
    setUpstream(u) { up = u; },
    /** @param {string} file a path under dashboard/, e.g. 'views/uploads.js' @param {string|null} source */
    override(file, source) { if (source === null) overrides.delete(file); else overrides.set(file, source); },
    /** @param {typeof answering} fn */
    answer(fn) { answering = fn; },
    /** @param {typeof refusing} fn */
    refuse(fn) { refusing = fn; },
    /** The server goes away: every open connection is cut and the port refuses. */
    async stop() { server.closeAllConnections(); await new Promise((resolve) => server.close(() => resolve(null))); },
    /** And comes back on the same port. */
    async start() { await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', () => { server.off('error', reject); resolve(null); }); }); },
    async close() { try { server.closeAllConnections(); server.close(); } catch { /* closed */ } },
  };
}
