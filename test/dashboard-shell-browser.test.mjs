// The dashboard's shell in a real headless Chrome on a real gateway: what the sidebar, the topbar and the quiet line
// say when one background read fails, the Keys badge against the "need you" list, and Back from an open panel.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openBrowser, chromePath } from './browser.mjs';
import { startDashboardServer } from './dashboard-server.mjs';
import { mockMachine, startGateway } from './helpers.mjs';
import { constant } from '../src/constants/index.js';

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

/** A failed key in two slots, one lacking a scope and a refused cookie: three things to do. @param {*} json */
const badKeys = (json) => ({
  ...json, keys: [], cookie: { set: true, valid: false },
  slots: [
    { use: 'images', label: 'Images', keyId: 'k1', keyLabel: 'main', status: 'failed' }, { use: 'models', label: 'Models', keyId: 'k1', keyLabel: 'main', status: 'failed' },
    { use: 'audio', label: 'Audio', keyId: 'k2', keyLabel: 'spare', status: 'missing' },
  ],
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
    await b.waitFor(`${UPLOADS} === '2' && ${BADGE} === '3' && ${PILL} === '5 need you'`, 15000, 'the counts');
    for (const p of ['/tray', '/keys', '/devices-map']) failing.add(p);
    const from = trays;
    for (const until = Date.now() + 60_000; trays < from + 2 && Date.now() < until;) await new Promise((r) => setTimeout(r, 100));
    await new Promise((r) => setTimeout(r, 300)); // not-a-rule: the page draws the failed read
    assert.deepEqual(await b.eval(`[${UPLOADS}, ${BADGE}, ${PILL}]`), ['2', '3', '5 need you'], 'nothing looks solved because a read failed');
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
    assert.deepEqual(rows, [['Key main needs a check', true], ['Roblox cookie invalid', true], ['Key spare is missing a permission', false]]);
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

// ------------------------------------------------------------ narrow screens

/** Everything drawn that sticks out of the screen and that no scrolling part around it can bring back. */
const OUTSIDE = `(() => [...document.querySelectorAll('body *')].filter((el) => {
  const r = el.getBoundingClientRect();
  if (!r.width || !r.height || (r.right <= innerWidth + 1 && r.left >= -1)) return false;
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const at = p.getBoundingClientRect();
    if (/(auto|scroll|hidden)/.test(getComputedStyle(p).overflowX) && at.right <= innerWidth + 1 && at.left >= -1) return false;
  }
  return true;
}).map((el) => String(el.className?.baseVal ?? el.className) || el.tagName))()`;
/** A box of the page, rounded: [left, top, right, bottom]. @param {string} css */
const box = (css) => `(() => { const r = document.querySelector(${JSON.stringify(css)}).getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map(Math.round); })()`;

/** Pages, a panel and dialogs, each with the part that shows it is drawn. */
const SCREENS = [
  ['#/devices', '.dv [data-machine]'], ['#/devices/machine/win', '.dv.panel-open .dv-panel .ph'], ['#/projects', '#view .tab-pane > *'], ['#/uploads', '.up-page'],
  ['#/activity', '.act-main'], ['#/keys', '.ky-page'], ['#/settings/general', '.set-body .set-row'], ['#/settings/uploads', '.set-body .set-row'],
  ['#/settings/general', '.set-body .set-row'], ['#/settings/machine/agent', '.set-body .set-row'], ['#/connect', '.wdlg-b'], ['#/add-machine', '.code-box'], ['#/host-rojo/win', '.wdlg.hr'],
];

for (const [name, width, height] of /** @type {[string, number, number][]} */ ([['phone', 390, 844], ['tablet', 768, 1024]])) {
  test(`a ${name} (${width}x${height}): every page, panel and dialog fits, with the sidebar along the bottom`, { skip: NO_CHROME }, async () => {
    const small = await openBrowser({ width, height });
    try {
      for (const [hash, ready] of SCREENS) {
        await small.goto(`${srv.base}/?n=${++n}${hash}&admin=test`);
        await small.waitFor(`!!document.querySelector(${JSON.stringify(ready)})`, 15000, `${hash} to draw`);
        assert.deepEqual(await small.eval(OUTSIDE), [], `${hash}: nothing is out of reach`);
        const [left, top, right, bottom] = await small.eval(box('.side'));
        assert.deepEqual([left, right, bottom], [0, width, height], `${hash}: the bar spans the bottom`);
        assert.ok(bottom - top < 70, `${hash}: and stays a bar`);
        const dialog = await small.eval(`document.querySelector('.wdlg, .set-win') ? ${box('.wdlg, .set-win')} : null`);
        if (dialog) assert.ok(dialog[1] >= 0 && dialog[3] <= height, `${hash}: the window's head and foot are on the screen`);
        if (hash.startsWith('#/settings/')) {
          const [l, , r] = await small.eval(box('.set-nav-i.on'));
          assert.ok(l >= 0 && r <= width, `${hash}: the open page's name is in view`);
          assert.ok(await small.eval(`document.querySelector('.set-search input').offsetWidth > 100`), `${hash}: Search is there, the only way to a setting no page shows`);
        }
      }
      if (width < 600) {
        await small.goto(`${srv.base}/?n=${++n}#/devices/machine/win&admin=test`);
        await small.waitFor(`!!document.querySelector('.dv.panel-open .dv-panel .ph')`, 15000, 'the panel');
        assert.deepEqual(await small.eval(box('.dv-panel')), await small.eval(box('#view')), 'the panel has the whole page');
      }
      assert.deepEqual(small.errors, []);
    } finally { await small.close(); }
  });
}

test("the app window's narrowest size keeps the desktop layout", { skip: NO_CHROME }, async () => {
  const app = await openBrowser({ width: constant('app.APP_WINDOW_MIN_WIDTH').value, height: 800 });
  try {
    await app.goto(`${srv.base}/?n=${++n}#/devices/machine/win&admin=test`);
    await app.waitFor(`!!document.querySelector('.dv.panel-open .dv-panel .ph')`, 15000, 'the panel');
    assert.deepEqual(await app.eval(box('.side')), [0, 0, 216, 800]);
    assert.equal(await app.eval(`document.querySelector('.dv-panel').offsetWidth`), 384);
  } finally { await app.close(); }
});
