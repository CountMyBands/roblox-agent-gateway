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
  g = await startGateway([mockMachine('win', {}, { label: 'Windows PC' }), mockMachine('agent', {}, { label: "Alex's MacBook" })], { mode: 'full' });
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
  await b.goto(`${srv.base}/?n=1#/settings/general?find=Machine%20enabled&admin=test`);
  await b.waitFor(`!!${sw}`, 15000, 'the Machine enabled switch');
  assert.equal(await b.eval(`${sw}.getAttribute('aria-checked')`), 'true');
  await b.eval(`${sw}.click()`);
  await b.waitFor(`!!document.querySelector('#overlay .off-dlg')`, 5000, 'the ask');
  assert.match(await b.eval(`document.querySelector('#overlay .off-dlg').textContent`), /Turn off Alex's MacBook\?.*Wave 3 check is in use/);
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

test('the first Settings open draws once, complete: no half-empty "Loading…" frame first (Alex 2026-12-06: "it flickered")', { skip: NO_CHROME }, async () => {
  await b.goto(`${srv.base}/?n=4#/devices&admin=test`);
  await b.waitFor(`!!document.querySelector('.dv-col')`, 15000, 'the Devices map');
  // Watch every frame the overlay goes through on the first open.
  await b.eval(`(() => { window.__seen = []; const o = new MutationObserver(() => { const t = document.querySelector('.set-win')?.textContent ?? ''; if (t) window.__seen.push(t.includes('Loading…') ? 'loading' : document.querySelectorAll('.set-nav-i').length); }); o.observe(document.body, { subtree: true, childList: true, characterData: true }); location.hash = '#/settings/general&admin=test'; })()`);
  await b.waitFor(`!!document.querySelector('.set-win .set-row')`, 15000, 'Settings drawn');
  const seen = await b.eval(`window.__seen`);
  assert.ok(!seen.includes('loading'), `no Loading frame on a fast hub: ${JSON.stringify(seen.slice(0, 5))}`);
  assert.equal(new Set(seen).size, 1, 'the nav never grows after the first frame');
  assert.deepEqual(b.errors, [], 'no uncaught errors');
});

const KEEP = ['data.recordings.keepDays', 'data.images.keepDays', 'data.blender.keepDays'];
const keepIn = `document.querySelector('#overlay [data-rule="@keep"] input')`;
const IDLE = 'testCopies.idleCloseMinutes';
const IDLE_PAGE = '#/settings/general?find=End%20unused%20playtests';
const idleIn = `document.querySelector('#overlay [data-rule="${IDLE}"] input')`;
const type = (/** @type {number} */ n, box = idleIn) => b.eval(`(() => { const i = ${box}; i.focus(); i.value = '${n}'; i.dispatchEvent(new Event('change', { bubbles: true })); i.blur(); })()`);
const toastText = `document.querySelector('#toast')?.textContent ?? ''`;
const undoBtn = `[...document.querySelectorAll('#toast button')].find((x) => x.textContent === 'Undo')`;
const valueOf = async (/** @type {string} */ id) => (await g.api('GET', '/settings')).body.rules.find((/** @type {*} */ r) => r.id === id).global.value;

test('a row that is several settings saves them all, and its one Undo puts them all back, not a newer change made elsewhere', { skip: NO_CHROME }, async () => {
  await b.goto(`${srv.base}/?n=5#/settings/general&admin=test`);
  await b.waitFor(`!!${keepIn}`, 15000, 'the Keep row');
  const all = () => Promise.all(KEEP.map(valueOf));
  const before = await all();
  const shownBefore = await b.eval(`${keepIn}.value`);
  // Someone else saves another setting right after this save reaches the gateway: the newest change is theirs.
  srv.answer(async ({ method, path }) => {
    if (method !== 'POST' || path !== '/settings') return null;
    await g.api('POST', '/settings', { rule: IDLE, value: 21 });
    return null;
  });
  await type(9, keepIn);
  await b.waitFor(`!!${undoBtn}`, 10000, 'the toast with Undo');
  srv.answer(null);
  assert.deepEqual(await all(), [9, 9, 9], 'saved');
  await b.eval(`${undoBtn}.click()`);
  for (const until = Date.now() + 10_000; (await all()).includes(9) && Date.now() < until;) await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(await all(), before);
  await b.waitFor(`${keepIn}?.value === '${shownBefore}'`, 5000, 'the value from before the save');
  assert.equal(await valueOf(IDLE), 21, 'the other change stays');
  assert.deepEqual(b.errors, [], 'no uncaught errors');
});

test('Reset offers Undo too; an Undo after someone else changed the setting keeps their value and shows it', { skip: NO_CHROME }, async () => {
  await g.api('POST', '/settings', { rule: IDLE, value: 9 });
  await b.goto(`${srv.base}/?n=8${IDLE_PAGE}&admin=test`);
  await b.waitFor(`${idleIn}?.value === '9'`, 15000, 'the setting');
  const reset = `document.querySelector('#overlay [data-rule="${IDLE}"] .set-reset')`;
  await b.eval(`${reset}.click()`);
  await b.waitFor(`!!${undoBtn} && /^Reset to default/.test(${toastText})`, 5000, 'the reset toast with Undo');
  assert.notEqual(await valueOf(IDLE), 9);
  await b.eval(`${undoBtn}.click()`);
  await b.waitFor(`${idleIn}?.value === '9'`, 5000, 'the value from before the reset');

  await type(11);
  await b.waitFor(`!!${undoBtn} && /^Saved/.test(${toastText})`, 5000, 'the saved toast');
  await g.api('POST', '/settings', { rule: IDLE, value: 13 });
  await b.eval(`${undoBtn}.click()`);
  await b.waitFor(`/changed again since/.test(${toastText})`, 5000, 'why it was not undone');
  await b.waitFor(`${idleIn}?.value === '13'`, 5000, 'the value it has now');
  assert.equal(await valueOf(IDLE), 13);
});

test("an Undo that fails says so, wherever the page is", { skip: NO_CHROME }, async () => {
  await b.goto(`${srv.base}/?n=6${IDLE_PAGE}&admin=test`);
  await b.waitFor(`!!${idleIn}`, 15000, 'the setting');
  await type(5);
  await b.waitFor(`!!${undoBtn}`, 5000, 'the toast with Undo');
  srv.answer(({ path }) => (path === '/settings/revert' ? { status: 500, json: { error: 'The disk is full.' } } : null));
  await b.eval(`${undoBtn}.click()`);
  await b.waitFor(`/disk is full/i.test(${toastText})`, 5000, 'why it was not undone');
  srv.answer(null);
});

test('a setting that was saved never says it failed, even when the page cannot be read again', { skip: NO_CHROME }, async () => {
  await b.goto(`${srv.base}/?n=7${IDLE_PAGE}&admin=test`);
  await b.waitFor(`!!${idleIn}`, 15000, 'the setting');
  srv.answer(({ method, path }) => (method === 'GET' && path.startsWith('/settings') ? { status: 500, json: { error: 'broken on purpose (test)' } } : null));
  await type(6);
  await b.waitFor(`/^Saved/.test(${toastText})`, 5000, 'the saved toast');
  assert.equal(await b.eval(`document.querySelector('#overlay .set-err')?.textContent ?? null`), null, 'no "could not save"');
  assert.equal(await b.eval(`${idleIn}.value`), '6', 'the saved value shows');
  srv.answer(null);
  assert.equal(await valueOf(IDLE), 6);
});
