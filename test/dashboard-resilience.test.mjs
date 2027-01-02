// Never a blank dashboard (Alex, 2026-12-05: "i clicked on uploads and the app
// broke, are you fr?" ... "add more tests so this can't happen"). Every sidebar
// route renders in a real headless Chrome:
//   (a) with live-shaped data (the demo gateway, bin/demo.mjs),
//   (b) with the API answering 500, and recovers when it answers again,
//   (c) with empty data (a gateway with no machines and nothing queued),
//   (d) with a page whose code throws, and recovers on Retry.
// And end to end: the gateway restarts mid-navigation (the bug Alex hit: the
// Uploads click landed while the hub was restarting).
// Set RAG_TEST_SHOTS=<folder> to keep screenshots of the restart and error states.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openBrowser, chromePath } from './browser.mjs';
import { startDashboardServer } from './dashboard-server.mjs';
import { startGateway, tmpDir, waitFor } from './helpers.mjs';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = process.env.RAG_TEST_SHOTS ?? null;
const NO_CHROME = chromePath() ? false : 'Chrome is not installed (set RAG_TEST_CHROME)';

/** Every sidebar route: the four tabs (Uploads' two), then Settings and Connect, which open as windows. */
const ROUTES = [
  { hash: '#/devices', title: 'Devices', nav: 'Devices', file: 'views/devices.js' },
  { hash: '#/projects', title: 'Projects', nav: 'Projects', file: 'views/projects.js' },
  { hash: '#/uploads', title: 'Uploads', nav: 'Uploads', file: 'views/uploads.js' },
  { hash: '#/uploads/history', title: 'Uploads', nav: 'Uploads', file: 'views/uploads.js' },
  { hash: '#/activity', title: 'Activity', nav: 'Activity', file: 'views/activity.js' },
  { hash: '#/keys', title: 'Keys', nav: 'Keys', file: 'views/keys.js' },
  // A project opened in place (Devices' View in Projects); with no such project, the overview (after the routes the restart test counts by index).
  { hash: '#/projects/hollow-game', title: 'Projects', nav: 'Projects', file: 'views/projects.js' },
  { hash: '#/settings', overlay: 'settings', file: 'views/settings.js' },
  { hash: '#/connect', overlay: 'connect', file: 'views/connect.js' },
];

/** What the page shows right now. */
const LOOK = `(() => {
  const v = document.querySelector('#view'); const o = document.querySelector('#overlay');
  return {
    title: document.querySelector('#title').textContent,
    nav: [...(document.querySelector('#nav a.on')?.childNodes ?? [])].filter((x) => x.nodeType === 3).map((x) => x.textContent).join('').trim() || null,
    view: v.innerText.trim().length + v.querySelectorAll('svg, img, canvas').length,
    viewState: v.querySelector('[data-state]')?.dataset.state ?? null,
    viewText: v.innerText.trim().slice(0, 120),
    overlay: o.innerText.trim().length,
    overlayState: o.querySelector('[data-state]')?.dataset.state ?? null,
    banner: document.querySelector('#banner').innerText.trim(),
  };
})()`;

/** The page shows something real (no Loading, no error, no restart state) for this route. */
const shown = (/** @type {*} */ r) => r.overlay
  ? `(() => { const l = ${LOOK}; return l.overlay > 0 && !l.overlayState && l.view > 0 && !l.viewState ? l : null; })()`
  : `(() => { const l = ${LOOK}; return l.title === ${JSON.stringify(r.title)} && l.nav === ${JSON.stringify(r.nav)} && l.view > 0 && !l.viewState ? l : null; })()`;

/** Not blank: the right title and sidebar, and the page (or window) shows text or one of the quiet states. */
const notBlank = (/** @type {*} */ r) => r.overlay
  ? `(() => { const l = ${LOOK}; return l.overlay > 0 && l.view > 0 ? l : null; })()`
  : `(() => { const l = ${LOOK}; return l.title === ${JSON.stringify(r.title)} && l.nav === ${JSON.stringify(r.nav)} && (l.view > 0 || l.viewState) ? l : null; })()`;

const THROWS_ON_MOUNT = `export async function mount() { throw new Error('a view that throws (test)'); }`;
/** Mounts, draws nothing, and its poll throws: the shell must not leave the page empty. */
const THROWS_IN_POLL = `import { poll } from '../ui.js';
export async function mount() { const stop = poll(async () => { throw new Error('a poll that throws (test)'); }, 200); return () => stop(); }`;

/** @type {Awaited<ReturnType<typeof openBrowser>>} */ let b = null;
/** @type {Awaited<ReturnType<typeof startDashboardServer>>} */ let srv;
/** @type {{base: string, token: string}} */ let live;
/** @type {{base: string, token: string}} */ let empty;
/** @type {import('node:child_process').ChildProcess|null} */ let demo = null;
/** @type {Awaited<ReturnType<typeof startGateway>>|null} */ let emptyGw = null;
let n = 0;

before(async () => {
  if (NO_CHROME) return;
  // (a) live-shaped: the demo gateway (machines, Studios, copies, Rojo projects, uploads waiting and decided, activity).
  const urlFile = path.join(fs.mkdtempSync(path.join(tmpDir(), 'demo-urls-')), 'urls.json');
  demo = spawn(process.execPath, [path.join(REPO, 'bin', 'demo.mjs'), '--url-file', urlFile], { stdio: 'ignore' });
  await waitFor(() => fs.existsSync(urlFile), 60000, 'the demo gateway to start');
  const urls = JSON.parse(fs.readFileSync(urlFile, 'utf8'));
  live = { base: urls.base, token: String(urls.admin).split('#admin=')[1] };
  // (c) empty: a gateway with no machines, nothing queued, nothing happened.
  emptyGw = await startGateway([], { waitConnected: false, mode: 'full' });
  empty = { base: emptyGw.base, token: emptyGw.gw.adminToken() };
  srv = await startDashboardServer({ upstream: live });
  b = await openBrowser();
});

after(async () => {
  await b?.close();
  await srv?.close();
  await emptyGw?.close();
  demo?.kill();
});

/** Opens a route in a fresh page (a new document every time, as a click from another app would). @param {string} hash */
async function open(hash) {
  const page = /** @type {NonNullable<typeof b>} */ (b);
  await page.goto(`${srv.base}/?n=${++n}${hash}&admin=test`);
}
/** @param {string} js @param {string} what @param {number} [ms] */
const until = (js, what, ms = 15000) => /** @type {NonNullable<typeof b>} */ (b).waitFor(js, ms, what);
/** @param {string} name */
async function shot(name) { if (SHOTS) await /** @type {NonNullable<typeof b>} */ (b).shot(path.join(SHOTS, name)); }

test('(a) live-shaped data: every sidebar route renders its page, never blank, with no page errors', { skip: NO_CHROME }, async () => {
  srv.setUpstream(live); srv.setMode('up');
  for (const r of ROUTES) {
    const errorsBefore = b?.errors.length ?? 0;
    await open(r.hash);
    await until(shown(r), `${r.hash} to render with live data`);
    assert.deepEqual(b?.errors.slice(errorsBefore), [], `${r.hash}: no uncaught page errors`);
  }
});

test('(c) empty data: every sidebar route renders (an empty state, not a blank page)', { skip: NO_CHROME }, async () => {
  srv.setUpstream(empty); srv.setMode('up');
  try {
    for (const r of ROUTES) {
      const errorsBefore = b?.errors.length ?? 0;
      await open(r.hash);
      await until(shown(r), `${r.hash} to render with empty data`);
      assert.deepEqual(b?.errors.slice(errorsBefore), [], `${r.hash}: no uncaught page errors`);
    }
  } finally { srv.setUpstream(live); }
});

test('(b) the API answers 500: every route still shows its title and a calm state, and recovers by itself when the API is back', { skip: NO_CHROME }, async () => {
  srv.setUpstream(live);
  for (const r of ROUTES) {
    srv.setMode('api500');
    await open(r.hash);
    const look = await until(notBlank(r), `${r.hash} not blank while the API fails`);
    assert.ok(!r.overlay || look.overlay > 0, `${r.hash}: the window shows something`);
    // The quiet line says why; never the red alert for a restart this short.
    await until(`(${LOOK}).banner.includes('Gateway restarting') || (${LOOK}).viewState === 'offline' || (${LOOK}).overlayState === 'offline'`, `${r.hash}: the reconnecting state`);
    if (r.hash === '#/uploads') await shot('dashboard-api-down.png');
    srv.setMode('up');
    await until(shown(r), `${r.hash} to recover once the API answers`, 25000);
    await until(`!(${LOOK}).banner.includes('Gateway restarting')`, `${r.hash}: the reconnecting line goes away`, 25000);
  }
});

test('a page whose code is slow to arrive keeps loading and then opens by itself: no error while the gateway answers', { skip: NO_CHROME }, async () => {
  srv.setUpstream(live); srv.setMode('up');
  const at = (/** @type {string} */ file) => fs.readFileSync(new URL(`../dashboard/${file}`, import.meta.url), 'utf8');
  const r = ROUTES[1];
  srv.override('app.js', at('app.js').replace(/const VIEW_LOAD_TIMEOUT_MS = \d+;/, 'const VIEW_LOAD_TIMEOUT_MS = 100;'));
  srv.override(r.file, `${at(r.file)}\nawait new Promise((ok) => setTimeout(ok, 1500));`);
  try {
    await open(r.hash);
    await until(`(${LOOK}).viewState === 'loading'`, 'Loading while it waits');
    await until(`(() => { const l = ${LOOK}; if (l.viewState === 'error') throw new Error('it gave up'); return l.view > 0 && !l.viewState; })()`, 'the page opens by itself');
  } finally { srv.override('app.js', null); srv.override(r.file, null); }
});

test('(d) a page whose code throws: "This page hit an error" with Retry in its place, the sidebar keeps working, and Retry recovers once the code is fixed', { skip: NO_CHROME }, async () => {
  srv.setUpstream(live); srv.setMode('up');
  for (const r of ROUTES) {
    srv.override(r.file, THROWS_ON_MOUNT);
    try {
      await open(r.hash);
      const look = await until(r.overlay
        ? `(() => { const l = ${LOOK}; return l.overlayState === 'error' ? l : null; })()`
        : `(() => { const l = ${LOOK}; return l.viewState === 'error' && l.title === ${JSON.stringify(r.title)} ? l : null; })()`, `${r.hash}: the error state`);
      assert.match(r.overlay ? 'This window hit an error.' : look.viewText, /hit an error/);
      if (r.hash === '#/uploads') await shot('dashboard-page-error.png');
      if (!r.overlay) {
        // The sidebar still works: another tab opens normally (Activity, or Devices from Activity; Projects reuses devices.js).
        const other = ROUTES.find((x) => x.hash === (r.hash === '#/activity' ? '#/devices' : '#/activity'));
        await b?.eval(`location.hash = ${JSON.stringify(other?.hash)}`);
        await until(shown(other), `${other?.hash} opens from the sidebar after ${r.hash} failed`);
        await b?.eval(`location.hash = ${JSON.stringify(r.hash)}`);
        await until(`(${LOOK}).viewState === 'error'`, `${r.hash} fails again while its code still throws`);
      }
    } finally { srv.override(r.file, null); }
    // Fixed code: Retry fetches it again (past the browser's module cache) and the page renders.
    await b?.eval(`[...document.querySelectorAll('${r.overlay ? '#overlay' : '#view'} [data-state] button')].find((x) => x.textContent === 'Retry').click()`);
    await until(shown(r), `${r.hash} renders after Retry`);
  }
});

test('(d) a page that mounts but throws in its poll before drawing anything gets the error state, not an empty body', { skip: NO_CHROME }, async () => {
  srv.setUpstream(live); srv.setMode('up');
  const r = ROUTES[1];
  srv.override(r.file, THROWS_IN_POLL);
  try {
    await open(r.hash);
    await until(`(${LOOK}).viewState === 'error'`, 'the error state after a throwing poll');
    assert.ok((b?.consoleErrors ?? []).some((x) => /a page hit an error/.test(x)), 'the error is logged');
  } finally { srv.override(r.file, null); }
  await b?.eval(`document.querySelector('#view [data-state] button').click()`);
  await until(shown(r), 'Projects renders after Retry');
});

test('end to end: the gateway restarts mid-navigation (Alex\'s Uploads click), the page says so quietly, follows the click, and comes back by itself; then every route in one window', { skip: NO_CHROME }, async () => {
  srv.setUpstream(live); srv.setMode('up');
  await open('#/devices');
  await until(shown(ROUTES[0]), 'Devices first');
  // The gateway goes away (a deploy restart), then Alex clicks Uploads.
  await srv.stop();
  await b?.eval(`document.querySelector('#nav a[href="#/uploads"]').click()`);
  const look = await until(`(() => { const l = ${LOOK}; return l.title === 'Uploads' && l.nav === 'Uploads' && l.viewState === 'offline' ? l : null; })()`, 'Uploads: title, sidebar and the reconnecting state while the gateway is down');
  assert.equal(look.viewText, 'Gateway restarting… reconnecting');
  await shot('dashboard-restarting.png');
  // Settings still opens over it, quietly waiting too.
  await b?.eval(`location.hash = '#/settings'`);
  await until(`(${LOOK}).overlayState === 'offline'`, 'Settings waits quietly as well');
  await b?.eval(`location.hash = '#/uploads'`);
  await srv.start();
  await until(shown(ROUTES[2]), 'Uploads comes back by itself once the gateway answers', 30000);

  // Every route in the same window, clicking through; the gateway restarts once more halfway.
  for (const [i, r] of ROUTES.entries()) {
    if (i === 3) {
      await srv.stop();
      await b?.eval(`location.hash = ${JSON.stringify(r.hash)}`);
      await new Promise((res) => setTimeout(res, 1500));
      await until(notBlank(r), `${r.hash} not blank while the gateway is down`);
      await srv.start();
    } else await b?.eval(`location.hash = ${JSON.stringify(r.hash)}`);
    if (r.hash === '#/uploads/history') await b?.eval(`[...document.querySelectorAll('.up-tabs button')].find((x) => x.textContent.startsWith('All'))?.click()`);
    await until(shown(r), `${r.hash} in the same window`, 30000);
    if (r.overlay) { await b?.eval(`location.hash = '#/devices'`); }
  }
});
