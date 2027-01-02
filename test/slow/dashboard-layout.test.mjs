// Every page, panel and dialog of the dashboard on a phone and a tablet screen, in a real headless Chrome: nothing out of
// reach, the sidebar along the bottom, and each window's head and foot on the screen. Not part of npm test (it takes
// test/*.test.mjs): run it after changing the page layout (dashboard/*.css, the sidebar, a new page or window) with
//   node scripts/run-tests.mjs test/slow/dashboard-layout.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openBrowser, chromePath } from '../browser.mjs';
import { startDashboardServer } from '../dashboard-server.mjs';
import { mockMachine, startGateway } from '../helpers.mjs';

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
  ['#/settings/machine/agent', '.set-body .set-row'], ['#/connect', '.wdlg-b'], ['#/add-machine', '.code-box'], ['#/host-rojo/win', '.wdlg.hr'],
];

for (const [name, width, height] of /** @type {[string, number, number][]} */ ([['phone', 390, 844], ['tablet', 768, 1024]])) {
  test(`a ${name} (${width}x${height}): every page, panel and dialog fits, with the sidebar along the bottom`, { skip: NO_CHROME }, async () => {
    await b.resize(width, height);
    const errorsBefore = b.errors.length;
    for (const [hash, ready] of SCREENS) {
      await b.goto(`${srv.base}/?n=${++n}${hash}&admin=test`);
      await b.waitFor(`!!document.querySelector(${JSON.stringify(ready)})`, undefined, `${hash} to draw`);
      assert.deepEqual(await b.eval(OUTSIDE), [], `${hash}: nothing is out of reach`);
      const [left, top, right, bottom] = await b.eval(box('.side'));
      assert.deepEqual([left, right, bottom], [0, width, height], `${hash}: the bar spans the bottom`);
      assert.ok(bottom - top < 70, `${hash}: and stays a bar`);
      const dialog = await b.eval(`document.querySelector('.wdlg, .set-win') ? ${box('.wdlg, .set-win')} : null`);
      if (dialog) assert.ok(dialog[1] >= 0 && dialog[3] <= height, `${hash}: the window's head and foot are on the screen`);
      if (hash.startsWith('#/settings/')) {
        const [l, , r] = await b.eval(box('.set-nav-i.on'));
        assert.ok(l >= 0 && r <= width, `${hash}: the open page's name is in view`);
        assert.ok(await b.eval(`document.querySelector('.set-search input').offsetWidth > 100`), `${hash}: Search is there, the only way to a setting no page shows`);
      }
    }
    if (width < 600) {
      await b.goto(`${srv.base}/?n=${++n}#/devices/machine/win&admin=test`);
      await b.waitFor(`!!document.querySelector('.dv.panel-open .dv-panel .ph')`, undefined, 'the panel');
      assert.deepEqual(await b.eval(box('.dv-panel')), await b.eval(box('#view')), 'the panel has the whole page');
    }
    assert.deepEqual(b.errors.slice(errorsBefore), []);
  });
}
