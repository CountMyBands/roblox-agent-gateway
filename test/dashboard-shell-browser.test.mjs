// The dashboard's shell in a real headless Chrome on a real gateway: what the sidebar, the topbar and the quiet line
// say when one background read fails, the Keys badge against the "need you" list, and Back from an open panel.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openBrowser, chromePath } from './browser.mjs';
import { startDashboardServer } from './dashboard-server.mjs';
import { mockMachine, startGateway } from './helpers.mjs';

const NO_CHROME = chromePath() ? false : 'Chrome is not installed (set RAG_TEST_CHROME)';

/** @type {*} */ let g; /** @type {*} */ let srv; /** @type {*} */ let b;
let n = 0;

before(async () => {
  if (NO_CHROME) return;
  g = await startGateway([mockMachine('win', {}, { label: 'Windows PC' }), mockMachine('agent', {}, { label: "Alex's MacBook" })], { mode: 'full' });
  srv = await startDashboardServer({ upstream: { base: g.base, token: g.gw.adminToken() } });
  b = await openBrowser();
});
after(async () => { await b?.close(); await srv?.close(); await g?.close(); });

const open = (/** @type {string} */ hash) => b.goto(`${srv.base}/?n=${++n}${hash}&admin=test`);
const text = (/** @type {string} */ css) => `(document.querySelector(${JSON.stringify(css)})?.textContent ?? null)`;
const BADGE = text('#nav a[href="#/keys"] .count');
const UPLOADS = text('#nav a[href="#/uploads"] .count');
const PILL = text('.triage-pill .t-txt');

/** One failed key slot, one lacking a scope and a refused cookie. @param {*} json */
const badKeys = (json) => ({
  ...json, keys: [], cookie: { set: true, valid: false },
  slots: [{ use: 'images', label: 'Images', status: 'failed' }, { use: 'audio', label: 'Audio', status: 'missing' }],
});

test("one failed background read keeps the last known counts; they move again once it works", { skip: NO_CHROME }, async () => {
  /** @type {Set<string>} */ const failing = new Set();
  let trays = 0;
  let waiting = 2;
  srv.answer(({ path, json }) => {
    if (path === '/tray') trays += 1;
    if (failing.has(path)) return { status: 500, json: { error: 'broken on purpose (test)' } };
    if (path === '/tray') return { json: { ...json, approvals: waiting } };
    if (path === '/keys') return { json: badKeys(json) };
    return null;
  });
  try {
    await open('#/connect');
    await b.waitFor(`${UPLOADS} === '2' && ${BADGE} === '3' && ${PILL} === '4 need you'`, 15000, 'the counts');
    for (const p of ['/tray', '/keys', '/devices-map']) failing.add(p);
    const from = trays;
    for (const until = Date.now() + 20000; trays < from + 2 && Date.now() < until;) await new Promise((r) => setTimeout(r, 100));
    await new Promise((r) => setTimeout(r, 300)); // not-a-rule: the page draws the failed read
    assert.deepEqual(await b.eval(`[${UPLOADS}, ${BADGE}, ${PILL}]`), ['2', '3', '4 need you'], 'nothing looks solved because a read failed');
    failing.clear(); waiting = 0;
    await b.waitFor(`${UPLOADS} === null && ${PILL} === '3 need you'`, 15000, 'the new counts');
  } finally { srv.answer(null); }
});

test('the Keys badge and the list of what needs you agree, in number and in colour', { skip: NO_CHROME }, async () => {
  srv.answer(({ path, json }) => (path === '/keys' ? { json: badKeys(json) } : path === '/tray' ? { json: { ...json, approvals: 0 } } : null));
  try {
    await open('#/projects');
    await b.waitFor(`${BADGE} === '3' && ${PILL} === '3 need you'`, 15000, 'the badge and the pill');
    assert.deepEqual(await b.eval(`[document.querySelector('#nav a[href="#/keys"] .count').classList.contains('bad'), document.querySelector('.triage-pill').classList.contains('bad')]`), [true, true], 'both red: a key check failed');
    await b.eval(`document.querySelector('.triage-pill').click()`);
    const rows = await b.eval(`[...document.querySelectorAll('.triage-row')].map((r) => [r.querySelector('.t-txt').textContent, r.querySelector('.t-ic').classList.contains('crit')])`);
    assert.deepEqual(rows, [['Images key needs check', true], ['Roblox cookie invalid', true], ['Audio key missing scope', false]]);
  } finally { srv.answer(null); }
});

for (const [name, hash, path] of [['Devices', '#/devices', '/devices-map'], ['Projects', '#/projects', '/rojo/projects'], ['Uploads', '#/uploads', '/uploads'], ['Keys', '#/keys', '/keys'], ['Activity', '#/activity', '/activity']]) {
  test(`${name}: a page that has stopped updating says so in one grey line, until it reads again`, { skip: NO_CHROME }, async () => {
    const LINE = text('#banner .banner-quiet');
    await open(hash);
    await b.waitFor(`document.querySelector('#title').textContent === ${JSON.stringify(name)} && document.querySelector('#view').textContent.trim().length > 0`, 15000, `${name} drawn`);
    await b.waitFor(`!document.querySelector('#view [data-state]') && !/Loading/.test(document.querySelector('#view').textContent)`, 15000, `${name} read once`);
    assert.equal(await b.eval(LINE), null, 'nothing while it reads');
    srv.answer((/** @type {*} */ o) => (o.path === path ? { status: 500, json: { error: 'broken on purpose (test)' } } : null));
    try {
      await b.waitFor(`/^Not updating since \\d/.test(${LINE} ?? '')`, 15000, 'the quiet line');
      assert.equal(await b.eval(`document.querySelectorAll('#banner > *').length`), 1, 'one line');
    } finally { srv.answer(null); }
    await b.waitFor(`${LINE} === null`, 15000, 'the line gone');
  });
}

test('Projects keeps its machines while the map cannot be read', { skip: NO_CHROME }, async () => {
  await open('#/projects');
  await b.waitFor(`/Windows PC/.test(document.querySelector('#view').textContent)`, 15000, 'the machines');
  srv.answer(({ path }) => (path === '/devices-map' ? { status: 500, json: { error: 'broken on purpose (test)' } } : null));
  try {
    await b.waitFor(`/^Not updating/.test(${text('#banner .banner-quiet')} ?? '')`, 15000, 'the quiet line');
    assert.match(await b.eval(`document.querySelector('#view').textContent`), /Windows PC/);
  } finally { srv.answer(null); }
});

test('Back from an open panel closes it, on every page that opens one', { skip: NO_CHROME }, async () => {
  srv.answer(({ path }) => (path === '/rojo/projects' ? { json: { projects: [{ id: 'harbor', name: 'harbor', machine: 'win', state: 'stopped', projectPath: 'C:\\games\\harbor\\default.project.json' }], summary: {} } } : null));
  try {
    await open('#/projects');
    await b.waitFor(`!!document.querySelector('.pj-list button')`, 15000, 'a project');
    await b.eval(`document.querySelector('.pj-list button').click()`);
    await b.waitFor(`location.hash === '#/projects/harbor' && !!document.querySelector('.has-ins')`, 5000, 'its panel');
    await b.eval(`history.back()`);
    await b.waitFor(`location.hash.startsWith('#/projects') && !location.hash.includes('harbor') && !document.querySelector('.has-ins')`, 5000, 'the panel closed');

    await open('#/devices');
    await b.waitFor(`!!document.querySelector('[data-machine="agent"]')`, 15000, 'the map');
    await b.eval(`location.hash = '#/devices/machine/agent'`);
    await b.waitFor(`document.querySelector('.dv').classList.contains('panel-open')`, 5000, 'the machine panel');
    await b.eval(`history.back()`);
    await b.waitFor(`!document.querySelector('.dv').classList.contains('panel-open')`, 5000, 'the panel closed');

    // Activity's filter is in the address too: its sidebar link goes back to the plain page.
    await open('#/activity');
    await b.waitFor(`!!document.querySelector('.act-chips button')`, 15000, 'the filters');
    await b.eval(`[...document.querySelectorAll('.act-chips button')].find((x) => x.textContent === 'Everything').click()`);
    assert.equal(await b.eval(`location.hash`), '#/activity?filter=all');
    await b.eval(`document.querySelector('#nav a[href="#/activity"]').click()`);
    await b.waitFor(`document.querySelector('.act-chips button.on').textContent === 'Actions'`, 5000, 'the plain page');
    assert.deepEqual(b.errors, [], 'no uncaught errors');
  } finally { srv.answer(null); }
});
