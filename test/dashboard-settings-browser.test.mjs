// Settings in a real headless Chrome (QA pass, 2026-12-06): turning off a machine an agent is working
// on asks first (Turn off / Cancel); Cancel changes nothing, Turn off saves it.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { openBrowser, chromePath } from './browser.mjs';
import { startDashboardServer } from './dashboard-server.mjs';
import { mockMachine, startGateway } from './helpers.mjs';

const NO_CHROME = chromePath() ? false : 'Chrome is not installed (set RAG_TEST_CHROME)';

/** @type {*} */ let g; /** @type {*} */ let stub; /** @type {*} */ let srv; /** @type {*} */ let b;
/** @type {string[]} */ const posts = [];

before(async () => {
  if (NO_CHROME) return;
  g = await startGateway([mockMachine('win', {}, { label: 'Windows PC' }), mockMachine('agent', {}, { label: "MacBook" })], { mode: 'full' });
  // The real gateway behind a shim: an agent is working in a window on 'agent', and settings writes are counted.
  stub = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = chunks.length ? Buffer.concat(chunks) : null;
    if (req.method === 'POST' && String(req.url).startsWith('/api/settings')) posts.push(`${req.url} ${body?.toString('utf8') ?? ''}`);
    const r = await fetch(`${g.base}${req.url}`, { method: req.method, headers: /** @type {*} */ (req.headers), ...(body ? { body } : {}) });
    let out = Buffer.from(await r.arrayBuffer());
    if (req.method === 'GET' && String(req.url).split('?')[0] === '/api/devices-map' && r.ok) {
      const j = JSON.parse(out.toString('utf8'));
      j.studios = [...(j.studios ?? []), { id: 'agent:wave3', machine: 'agent', name: 'Wave 3 check', inUse: true }];
      out = Buffer.from(JSON.stringify(j));
    }
    res.writeHead(r.status, { 'content-type': r.headers.get('content-type') ?? 'application/octet-stream' });
    res.end(out);
  });
  await new Promise((resolve) => stub.listen(0, '127.0.0.1', () => resolve(null)));
  srv = await startDashboardServer({ upstream: { base: `http://127.0.0.1:${stub.address().port}`, token: g.gw.adminToken() } });
  b = await openBrowser();
});
after(async () => { await b?.close(); await srv?.close(); stub?.close(); await g?.close(); });

const sw = `document.querySelector('#overlay [role=switch][aria-label="Machine enabled"]')`;
const btn = (/** @type {string} */ label) => `[...document.querySelectorAll('#overlay .off-dlg button')].find((x) => x.textContent.trim() === ${JSON.stringify(label)})`;

test('turning off a machine an agent works on asks first; Cancel changes nothing, Turn off saves it', { skip: NO_CHROME }, async () => {
  await b.goto(`${srv.base}/?n=1#/settings/machine/agent&admin=test`);
  await b.waitFor(`!!${sw}`, 15000, 'the Machine enabled switch');
  assert.equal(await b.eval(`${sw}.getAttribute('aria-checked')`), 'true');
  await b.eval(`${sw}.click()`);
  await b.waitFor(`!!document.querySelector('#overlay .off-dlg')`, 5000, 'the ask');
  assert.match(await b.eval(`document.querySelector('#overlay .off-dlg').textContent`), /Turn off MacBook\?.*An agent is working in Wave 3 check/);
  assert.deepEqual(posts, [], 'nothing saved while it asks');
  await b.eval(`${btn('Cancel')}.click()`);
  await b.waitFor(`!document.querySelector('#overlay .off-dlg')`, 5000, 'the ask closed');
  assert.deepEqual(posts, [], 'Cancel saves nothing');
  assert.equal(await b.eval(`${sw}.getAttribute('aria-checked')`), 'true', 'still on');
  await b.eval(`${sw}.click()`);
  await b.waitFor(`!!${btn('Turn off')}`, 5000, 'the ask again');
  await b.eval(`${btn('Turn off')}.click()`);
  await b.waitFor(`${sw}?.getAttribute('aria-checked') === 'false'`, 5000, 'the machine turned off');
  assert.equal(posts.length, 1);
  assert.match(posts[0], /"rule":"machines.enabled".*"target":"agent".*"value":false/);
  assert.deepEqual(b.errors, [], 'no uncaught errors');
});

test('Studio\'s generate tools: All machines\' Tools card has the block switch above the grid; a machine page shows them as one locked line linking to it', { skip: NO_CHROME }, async () => {
  await b.goto(`${srv.base}/?n=2#/settings/all&admin=test`);
  await b.waitFor(`!!document.querySelector('#overlay .tools-card #gen-block [role=switch]')`, 15000, 'the block switch in the Tools card');
  assert.ok(await b.eval(`document.querySelectorAll('#overlay .tools-card .tool-group:not(.tool-blocked)').length > 0`), 'the grid is still there under it');
  await b.goto(`${srv.base}/?n=3#/settings/machine/agent&admin=test`);
  await b.waitFor(`!!document.querySelector('#overlay .tool-blocked-line')`, 15000, 'the locked line');
  assert.match(await b.eval(`document.querySelector('#overlay .tool-blocked-line').textContent`), /^Blocked: Studio's generate toolsChange$/);
  assert.equal(await b.eval(`document.querySelector('#overlay .tool-blocked-line a').getAttribute('href')`), '#/settings/all');
  assert.equal(await b.eval(`[...document.querySelectorAll('#overlay .tool-row, #overlay [role=switch]')].some((x) => /generate_mesh/.test(x.closest('.tool-group')?.textContent ?? '') && !x.closest('.tool-blocked'))`), false, 'no generate switch');
  assert.deepEqual(b.errors, [], 'no uncaught errors');
});
