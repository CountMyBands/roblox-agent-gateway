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
import { DASHBOARD_DIR, serveDashboard } from '../src/core/server.js';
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
  assert.equal(await dashboardProblem(`http://127.0.0.1:${old}`), 'GET / answered 404', 'and the update says so, not "up"');
  for (const file of files) {
    const res = await ask(port, `/${file}`);
    assert.equal(res.status, 200, file);
    assert.ok(res.body.equals(fs.readFileSync(path.join(DASHBOARD_DIR, file))), file);
  }
  assert.equal(await dashboardProblem(`http://127.0.0.1:${port}`), null);
});

test('unknown paths, folders, other methods, dotfiles and ways out of the folder fall through', async () => {
  for (const at of ['/nothing.js', '/views', '/views/', '/app.js/', '/app.js/x', '/.env', '/views/.hidden', '/../package.json', '/views/../../package.json',
    '/%2e%2e/package.json', '/..%2fpackage.json', '/..%5cpackage.json', '/views%5c..%5c..%5cpackage.json', '/c:/windows/win.ini', '/app.js::$DATA', '/app.js%00', '/%', '/%zz']) {
    const res = await ask(port, at);
    assert.deepEqual([res.status, String(res.body)], [404, 'fell through'], at);
  }
  assert.equal(String((await ask(port, '/app.js', { method: 'POST' })).body), 'fell through');
});
