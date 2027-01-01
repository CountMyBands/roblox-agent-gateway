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
  ['#/settings/all', '.set-body .set-row'], ['#/settings/machine/agent', '.set-body .set-row'], ['#/connect', '.wdlg-b'], ['#/add-machine', '.code-box'], ['#/host-rojo/win', '.wdlg.hr'],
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
