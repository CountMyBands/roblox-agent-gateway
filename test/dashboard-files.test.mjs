// The dashboard's files as the gateway serves them (serveDashboard, src/core/server.js): without opening them, which
// fails inside app.asar while Electron cannot rename in the temp folder, and otherwise as express.static did. And
// npm run update's question whether the dashboard loads (scripts/dashboard-check.mjs).
import './temp.mjs';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { DASHBOARD_CSP, DASHBOARD_DIR, serveDashboard } from '../src/core/server.js';
import { dashboardProblem } from '../scripts/dashboard-check.mjs';

/** @type {http.Server[]} */
const servers = [];
/** @param {(app: import('express').Express) => void} routes @returns {Promise<number>} its port */
async function serve(routes) {
  const app = express();
  routes(app);
  app.use((_req, res) => { res.status(404).send('fell through'); });
  const server = http.createServer(app);
  servers.push(server);
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', () => resolve(null)); });
  return /** @type {import('node:net').AddressInfo} */ (server.address()).port;
}
/** A request whose path is sent exactly as written (fetch would tidy "..") @param {number} port @param {string} at @param {{method?: string, headers?: Record<string, string>}} [o] @returns {Promise<{status: number, headers: http.IncomingHttpHeaders, body: Buffer}>} */
const ask = (port, at, { method = 'GET', headers = {} } = {}) => new Promise((resolve, reject) => {
  http.request({ host: '127.0.0.1', port, path: at, method, headers, agent: false }, (res) => {
    /** @type {Buffer[]} */
    const chunks = [];
    res.on('data', (c) => chunks.push(c)).on('end', () => resolve({ status: Number(res.statusCode), headers: res.headers, body: Buffer.concat(chunks) }));
  }).on('error', reject).end();
});

const files = fs.readdirSync(DASHBOARD_DIR, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
  .map((e) => path.relative(DASHBOARD_DIR, path.join(e.parentPath, e.name)).split(path.sep).join('/'));
let port = 0;
let old = 0;
before(async () => {
  port = await serve(serveDashboard);
  old = await serve((app) => app.use(express.static(DASHBOARD_DIR)));
});
after(() => { for (const s of servers) s.close(); });

test('the dashboard loads when its files can be read but not opened (app.asar while nothing can be renamed in the temp folder)', async (t) => {
  const notFound = (/** @type {*} */ file) => Object.assign(new Error(`ENOENT, ${file} not found in app.asar`), { code: 'ENOENT' });
  const packed = (/** @type {*} */ file) => String(file).startsWith(DASHBOARD_DIR);
  const real = { open: fs.open, createReadStream: fs.createReadStream };
  t.mock.method(fs, 'open', (/** @type {*} */ file, /** @type {*[]} */ ...rest) => (packed(file) ? rest.at(-1)(notFound(file)) : /** @type {*} */ (real.open)(file, ...rest)));
  t.mock.method(fs, 'createReadStream', (/** @type {*} */ file, /** @type {*} */ o) => real.createReadStream(file, packed(file) ? { ...o, fs: { ...fs, open: fs.open } } : o));
  assert.equal((await ask(old, '/')).status, 404, 'express.static, as it was: the fault is there');
  for (const file of files) {
    const res = await ask(port, `/${file}`);
    assert.equal(res.status, 200, file);
    assert.ok(res.body.equals(fs.readFileSync(path.join(DASHBOARD_DIR, file))), file);
  }
  assert.equal(await dashboardProblem(`http://127.0.0.1:${port}`), null);
});

test('every file keeps its content type, caching, CSP and nosniff; / is index.html', async () => {
  for (const at of ['/', '/?x=1', ...files.map((f) => `/${f}`)]) {
    const [now, was] = [await ask(port, at), await ask(old, at)];
    assert.equal(now.status, 200, at);
    assert.ok(now.body.equals(was.body), at);
    assert.equal(now.headers['content-type']?.toLowerCase(), was.headers['content-type']?.toLowerCase(), at);
    assert.equal(now.headers['content-length'], was.headers['content-length'], at);
    assert.equal(now.headers['cache-control'], at.endsWith('.woff2') ? 'public, max-age=3600' : was.headers['cache-control'], at);
    assert.equal(now.headers['content-security-policy'], DASHBOARD_CSP, at);
    assert.equal(now.headers['x-content-type-options'], 'nosniff', at);
  }
});

test('an unchanged file answers 304, a changed one in full; HEAD sends no body', async () => {
  const { headers } = await ask(port, '/app.js');
  assert.ok(headers.etag);
  const same = await ask(port, '/app.js', { headers: { 'if-none-match': String(headers.etag) } });
  assert.deepEqual([same.status, same.body.length, same.headers.etag], [304, 0, headers.etag]);
  assert.equal((await ask(port, '/app.js', { headers: { 'if-none-match': '"other"' } })).status, 200);
  const head = await ask(port, '/app.js', { method: 'HEAD' });
  assert.deepEqual([head.status, head.body.length, head.headers['content-length']], [200, 0, headers['content-length']]);
});

test('unknown paths, folders, other methods, dotfiles and ways out of the folder fall through', async () => {
  for (const at of ['/nothing.js', '/views', '/views/', '/app.js/', '/app.js/x', '/.env', '/views/.hidden', '/../package.json', '/views/../../package.json',
    '/%2e%2e/package.json', '/..%2fpackage.json', '/..%5cpackage.json', '/views%5c..%5c..%5cpackage.json', '/c:/windows/win.ini', '/app.js::$DATA', '/app.js%00', '/%', '/%zz']) {
    const res = await ask(port, at);
    assert.deepEqual([res.status, String(res.body)], [404, 'fell through'], at);
  }
  assert.equal(String((await ask(port, '/app.js', { method: 'POST' })).body), 'fell through');
});

test('the update asks for the page, a script and a stylesheet, and says which one fails', async () => {
  /** @param {string} broken @param {(res: import('express').Response) => void} answer */
  const without = async (broken, answer) => {
    const at = await serve((app) => { app.get(broken, (_req, res) => answer(res)); serveDashboard(app); });
    return dashboardProblem(`http://127.0.0.1:${at}`);
  };
  const missing = (/** @type {import('express').Response} */ res) => { res.status(404).type('html').send('Error: ENOENT'); };
  assert.equal(await without('/', missing), 'GET / answered 404');
  assert.equal(await without('/app.js', missing), 'GET /app.js answered 404');
  assert.equal(await without('/theme.css', missing), 'GET /theme.css answered 404');
  assert.match(String(await without('/', (res) => { res.json({}); })), /^GET \/ gave no such file \(application\/json/);
  assert.match(String(await without('/', (res) => { res.type('html').send('<p>hello</p>'); })), /^GET \/ is not the dashboard/);
  const gone = http.createServer();
  const closed = await new Promise((resolve) => { gone.listen(0, '127.0.0.1', () => { const { port: p } = /** @type {*} */ (gone.address()); gone.close(() => resolve(p)); }); });
  assert.match(String(await dashboardProblem(`http://127.0.0.1:${closed}`)), /^GET \/ /);
});
