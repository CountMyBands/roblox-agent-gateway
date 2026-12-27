// Uploads History in a real headless Chrome (QA pass, 2026-12-06): "Copy Asset ID" copies the id and
// says Copied, with no page error (the click handler read e.currentTarget after an await, which is null by then).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { openBrowser, chromePath } from './browser.mjs';
import { startDashboardServer } from './dashboard-server.mjs';
import { mockMachine, startGateway } from './helpers.mjs';

const NO_CHROME = chromePath() ? false : 'Chrome is not installed (set RAG_TEST_CHROME)';

// One finished upload, as /api/uploads lists it in history.
const DONE = {
  id: 41, state: 'completed', tool: 'upload_images', type: 'Images', title: 'Upload 1 image', model: 'Claude Test',
  createdAt: '2026-12-06T02:57:10.922Z', decidedAt: '2026-12-06T02:57:10.976Z', finishedAt: '2026-12-06T02:57:11.020Z', decidedBy: 'user', approvedBy: 'hub',
  account: 'Main', project: { target: 'win:dig', machine: 'win', name: 'Diamond Dig', game: { name: 'Diamond Dig' } },
  batch: [{ index: 0, name: 'Coin', fileName: 'coin.png', kind: 'image', mimeType: 'image/png', url: '/api/uploads/requests/41/file?i=0' }],
  review: { state: 'done', verdict: 'clear', summary: 'All fine', images: [{ index: 0, label: 'coin.png', verdict: 'clear', reason: '' }] },
  result: { items: [{ index: 0, ok: true, id: '5088', reference: 'rbxassetid://5088' }], uploaded: 1, failed: 0, account: 'Main' },
};

/** What /api/uploads' history holds; a test may change it. */
let history = [DONE];
/** @type {*} */ let g; /** @type {*} */ let stub; /** @type {*} */ let srv; /** @type {*} */ let b;

before(async () => {
  if (NO_CHROME) return;
  g = await startGateway([mockMachine('win', {}, { label: 'Windows PC' })], { mode: 'full' });
  // The real gateway behind a shim that adds the finished upload to /api/uploads' history.
  stub = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const r = await fetch(`${g.base}${req.url}`, { method: req.method, headers: /** @type {*} */ (req.headers), ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) });
    let body = Buffer.from(await r.arrayBuffer());
    if (req.method === 'GET' && String(req.url).split('?')[0] === '/api/uploads' && r.ok) {
      const j = JSON.parse(body.toString('utf8'));
      j.history = [...history, ...(j.history ?? [])];
      body = Buffer.from(JSON.stringify(j));
    }
    res.writeHead(r.status, { 'content-type': r.headers.get('content-type') ?? 'application/octet-stream' });
    res.end(body);
  });
  await new Promise((resolve) => stub.listen(0, '127.0.0.1', () => resolve(null)));
  srv = await startDashboardServer({ upstream: { base: `http://127.0.0.1:${stub.address().port}`, token: g.gw.adminToken() } });
  b = await openBrowser();
});
after(async () => { await b?.close(); await srv?.close(); stub?.close(); await g?.close(); });

test('History: Copy Asset ID copies and says Copied, with no page error', { skip: NO_CHROME }, async () => {
  await b.goto(`${srv.base}/?n=1#/uploads&admin=test`);
  await b.eval(`Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { window.__copied = t; } } })`);
  // One tab list on the page (Alex 2026-12-06): Waiting · All · Uploaded · Declined, no topbar toggle.
  await b.waitFor(`[...document.querySelectorAll('.up-strip [role=tab]')].map((x) => x.textContent.trim().replace(/\\d+$/, '')).join('|') === 'Waiting|All|Uploaded|Declined'`, 15000, 'the one tab list');
  assert.equal(await b.eval(`[...document.querySelectorAll('.topbar [role=tab], #actions [role=tab]')].length`), 0, 'no Waiting/History toggle in the top bar');
  // Nothing waits here: the page opens on All, and Waiting carries no count.
  await b.waitFor(`document.querySelector('.up-strip [aria-selected=true]')?.textContent.trim() === 'All'`, 10000, 'All picked when nothing waits');
  assert.equal(await b.eval(`document.querySelector('.up-strip .seg-n') === null`), true);
  await b.eval(`[...document.querySelectorAll('.up-strip [role=tab]')].find((x) => x.textContent.trim() === 'Uploaded').click()`);
  await b.waitFor(`[...document.querySelectorAll('main *')].some((x) => x.childElementCount === 0 && x.textContent.trim() === 'coin')`, 10000, 'the uploaded tile');
  await b.eval(`[...document.querySelectorAll('main *')].find((x) => x.childElementCount === 0 && x.textContent.trim() === 'coin').click()`);
  await b.waitFor(`[...document.querySelectorAll('main button')].some((x) => x.textContent.trim() === 'Copy Asset ID')`, 5000, 'the Copy Asset ID button');
  await b.eval(`[...document.querySelectorAll('main button')].find((x) => x.textContent.trim() === 'Copy Asset ID').click()`);
  await b.waitFor(`[...document.querySelectorAll('main button')].some((x) => x.textContent.trim() === 'Copied')`, 5000, 'the button saying Copied');
  assert.equal(await b.eval('window.__copied'), 'rbxassetid://5088');
  assert.deepEqual(b.errors, [], 'no uncaught errors');
  assert.equal(b.consoleErrors.filter((t) => /a page hit an error/.test(t)).length, 0, 'the app never logged a page error');
});

test('History redraws when a request in the middle changes, and the search box keeps the typing', { skip: NO_CHROME }, async () => {
  const at = (/** @type {number} */ id, /** @type {*} */ extra = {}) => ({ ...DONE, id, batch: [{ ...DONE.batch[0], name: `Coin${id}`, fileName: `coin${id}.png` }], ...extra });
  history = [at(53), at(52, { state: 'running', result: null, finishedAt: null }), at(51)];
  const tile = `([...document.querySelectorAll('.up-tile')].find((x) => /coin52/.test(x.textContent))?.textContent ?? '')`;
  try {
    await b.goto(`${srv.base}/?n=2#/uploads&admin=test`);
    await b.waitFor(`/coin52/.test(${tile})`, 15000, 'the one still uploading');
    await b.eval(`(() => { const x = document.querySelector('.up-search'); window.__box = x; x.focus(); x.value = 'coin5'; x.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    const before = await b.eval(tile);
    history = [at(53), at(52, { state: 'failed', result: null, error: 'x' }), at(51)];
    await b.waitFor(`${tile} !== '' && ${tile} !== ${JSON.stringify(before)}`, 15000, 'its new outcome');
    assert.deepEqual(await b.eval(`[document.activeElement === window.__box, window.__box.isConnected, window.__box.value]`), [true, true, 'coin5']);
    assert.deepEqual(b.errors, []);
  } finally { history = [DONE]; }
});
