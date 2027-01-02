// The dashboard in a real headless Chrome: the one file that starts a browser for it, so every check shares one Chrome,
// one demo gateway (bin/demo.mjs: made-up machines, projects and waiting uploads, and a fake Roblox, so nothing leaves
// this PC) and one empty gateway. The pages poll several times a second here (fast, test/dashboard-server.mjs).
//   - never a blank page (Alex, 2026-12-05: "i clicked on uploads and the app broke, are you fr?"), with data, with
//     none, and while the gateway restarts
//   - a page that stops updating says so
//   - Approve and Decline on Uploads, Stop, Start, Restart and Remove on Projects do what they say, and ask first
//   - a Settings row that stands for several settings saves them all, and Undo puts them all back; Search opens one no page shows
//   - a closed Add a machine window leaves no pairing code behind
// Each check opens its page anew and leaves the server as it found it. Every page on phone and tablet screens:
// test/slow/dashboard-layout.test.mjs.
import { test, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openBrowser, chromePath } from './browser.mjs';
import { startDashboardServer } from './dashboard-server.mjs';
import { startGateway, tmpDir, waitFor } from './helpers.mjs';

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const NO_CHROME = chromePath() ? false : 'Chrome is not installed (set RAG_TEST_CHROME)';
/** The machine the demo and its projects run on. */
const HUB = 'win';
/** A demo project that runs and syncs into no window, and the window of its game. */
const PROJECT = 'diamond-dig';
const ITS_WINDOW = 'win:dig';

/** Every sidebar route, then the ones that open as windows. */
const DEVICES = { hash: '#/devices', title: 'Devices' };
const UPLOADS = { hash: '#/uploads', title: 'Uploads' };
const ROUTES = [
  DEVICES,
  { hash: '#/projects', title: 'Projects' },
  { hash: `#/projects/${PROJECT}`, title: 'Projects' },
  UPLOADS,
  { hash: '#/uploads/history', title: 'Uploads' },
  { hash: '#/activity', title: 'Activity' },
  { hash: '#/keys', title: 'Keys' },
  { hash: '#/settings', overlay: true },
  { hash: '#/settings/access', overlay: true },
  { hash: '#/connect', overlay: true },
  { hash: '#/add-machine', overlay: true },
  { hash: `#/host-rojo/${HUB}`, overlay: true },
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
  };
})()`;

/** The page shows something real (no Loading, no error, no restart state) for this route. @param {{title?: string, overlay?: boolean}} r */
const shown = (r) => r.overlay
  ? `(() => { const l = ${LOOK}; return l.overlay > 0 && !l.overlayState && l.view > 0 && !l.viewState ? l : null; })()`
  : `(() => { const l = ${LOOK}; return l.title === ${JSON.stringify(r.title)} && l.nav === ${JSON.stringify(r.title)} && l.view > 0 && !l.viewState ? l : null; })()`;

/** @type {*} */ let b = null;
/** @type {*} */ let srv = null;
/** @type {*} */ let emptyGw = null;
/** @type {import('node:child_process').ChildProcess|null} */ let demo = null;
/** @type {{base: string, token: string}} */ let live;
/** @type {{base: string, token: string}} */ let empty;
let n = 0;

before(async () => {
  if (NO_CHROME) return;
  const urlFile = path.join(fs.mkdtempSync(path.join(tmpDir(), 'demo-urls-')), 'urls.json');
  const child = spawn(process.execPath, [path.join(REPO, 'bin', 'demo.mjs'), '--url-file', urlFile], { stdio: 'ignore', windowsHide: true });
  demo = child;
  process.once('exit', () => child.kill());
  // While it starts. A fresh install: no machines, nothing queued, nothing happened.
  emptyGw = await startGateway([], { waitConnected: false, mode: 'full' });
  empty = { base: emptyGw.base, token: emptyGw.gw.adminToken() };
  b = await openBrowser();
  const urls = await waitFor(() => {
    if (child.exitCode !== null) throw new Error(`the demo gateway ended by itself (exit ${child.exitCode}); run node bin/demo.mjs to see why`);
    try { return JSON.parse(fs.readFileSync(urlFile, 'utf8')); } catch { return null; }
  }, 120_000, 'the demo gateway to start');
  live = { base: urls.base, token: String(urls.admin).split('#admin=')[1] };
  srv = await startDashboardServer({ upstream: live, fast: true });
});
afterEach(() => { srv?.answer(null); srv?.refuse(null); srv?.setUpstream(live); });
after(async () => {
  await b?.close();
  await srv?.close();
  await emptyGw?.close();
  demo?.kill();
});

/** Opens a route in a fresh page (a new document every time, as a click from another app would). @param {string} hash */
const open = (hash) => b.goto(`${srv.base}/?n=${++n}${hash}&admin=test`);
/** @param {string} js @param {string} what */
const until = (js, what) => b.waitFor(js, undefined, what);
/** The demo's own answer, past the page. @param {string} route */
async function api(route) {
  const res = await fetch(`${srv.base}/api${route}`);
  assert.equal(res.status, 200, route);
  return res.json();
}
/** Clicks the button that says this, once it is there and can be clicked. @param {string} label @param {string} [within] */
const click = (label, within = 'body') => until(
  `(() => { const x = [...document.querySelectorAll(${JSON.stringify(`${within} button`)})].find((y) => y.textContent.trim() === ${JSON.stringify(label)} && !y.disabled); x?.click(); return Boolean(x); })()`,
  `a ${label} button in ${within}`);

test('every page and window renders, with data and on a fresh install: never blank, no page errors', { skip: NO_CHROME }, async () => {
  for (const [data, upstream] of /** @type {const} */ ([['the demo', live], ['a fresh install', empty]])) {
    srv.setUpstream(upstream);
    for (const r of ROUTES) {
      const errorsBefore = b.errors.length;
      await open(r.hash);
      await until(shown(r), `${r.hash} to render with the data of ${data}`);
      assert.deepEqual(b.errors.slice(errorsBefore), [], `${r.hash}, ${data}: no uncaught page errors`);
    }
  }
});

test('the gateway restarts as Uploads is clicked: the page says so quietly, follows the click, and comes back by itself', { skip: NO_CHROME }, async () => {
  await open(DEVICES.hash);
  await until(shown(DEVICES), 'Devices first');
  await srv.stop();
  try {
    await b.eval(`document.querySelector('#nav a[href="#/uploads"]').click()`);
    const look = await until(`(() => { const l = ${LOOK}; return l.title === 'Uploads' && l.nav === 'Uploads' && l.viewState === 'offline' ? l : null; })()`, 'Uploads: title, sidebar and the reconnecting state while the gateway is down');
    assert.equal(look.viewText, 'Gateway restarting… reconnecting');
    // Settings still opens over it, quietly waiting too.
    await b.eval(`location.hash = '#/settings'`);
    await until(`(${LOOK}).overlayState === 'offline'`, 'Settings waits quietly as well');
    await b.eval(`location.hash = '#/uploads'`);
  } finally { await srv.start(); }
  await until(shown(UPLOADS), 'Uploads comes back by itself once the gateway answers');
});

test('a page that has stopped updating says so in one grey line, until it reads again', { skip: NO_CHROME }, async () => {
  const LINE = `(document.querySelector('#banner .banner-quiet')?.textContent ?? null)`;
  for (const [title, hash, read] of [['Devices', '#/devices', '/devices-map'], ['Projects', '#/projects', '/rojo/projects'], ['Uploads', '#/uploads', '/uploads'], ['Keys', '#/keys', '/keys'], ['Activity', '#/activity', '/activity']]) {
    await open(hash);
    await until(shown({ title }), `${title} drawn`);
    // Read once: Activity draws its frame before that, the others say Loading.
    await until(title === 'Activity' ? `!!document.querySelector('.act-row:not(.act-head)')` : `!/Loading/.test(document.querySelector('#view').textContent)`, `${title} read once`);
    assert.equal(await b.eval(LINE), null, `${title}: nothing while it reads`);
    srv.answer((/** @type {*} */ o) => (o.path === read ? { status: 500, json: { error: 'broken on purpose (test)' } } : null));
    await until(`/^Not updating since \\d/.test(${LINE} ?? '')`, `${title}: the quiet line`);
    assert.equal(await b.eval(`document.querySelectorAll('#banner > *').length`), 1, `${title}: one line`);
    srv.answer(null);
    await until(`${LINE} === null`, `${title}: the line gone`);
  }
});

test('Uploads: Decline all declines that request and Approve all uploads that one; nothing is decided before a click', { skip: NO_CHROME }, async () => {
  const waiting = async () => (await api('/uploads')).pending.map((/** @type {*} */ r) => r.id);
  const decided = async (/** @type {number} */ id) => (await api('/uploads')).history.find((/** @type {*} */ r) => r.id === id && r.decidedAt);
  const [first, second, ...more] = await waiting();
  assert.ok(first && second && !more.length, 'the demo has two requests waiting');
  await open(UPLOADS.hash);
  /** Opens one waiting request (the list on the left, in the gateway's order) and presses its button. @param {number} at @param {'Approve'|'Decline'} what */
  const decide = async (at, what) => {
    await until(`(() => { const q = document.querySelectorAll('.up-q')[${at}]; q?.click(); return Boolean(q) && document.querySelectorAll('.up-q')[${at}].classList.contains('on'); })()`, `waiting request ${at + 1} picked`);
    await until(`(() => { const x = [...document.querySelectorAll('.up-head button')].find((y) => /^${what} all \\d+$/.test(y.textContent.trim()) && !y.disabled); x?.click(); return Boolean(x); })()`, `${what} all`);
  };

  await decide(1, 'Decline');
  const no = await waitFor(() => decided(second), undefined, 'the second request to be declined');
  assert.equal(no.state, 'denied');
  assert.deepEqual(await waiting(), [first], 'the other one still waits');

  await until(`document.querySelectorAll('.up-q').length === 1`, 'the declined one to leave the list');
  await decide(0, 'Approve');
  const yes = await waitFor(async () => { const r = await decided(first); return r?.state === 'completed' ? r : null; }, undefined, 'the first request to go up');
  assert.ok(yes.result.uploaded > 0 && !yes.result.failed, JSON.stringify(yes.result));
  await until(`/Nothing is waiting for you/.test(document.querySelector('#view').textContent)`, 'the page to say nothing waits');
  assert.equal((await decided(second)).state, 'denied', 'approving one never touches the declined one');
});

test('Projects: a link opens that project; Stop, Start and Restart work; Remove, and Restart of a Studio window, ask first', { skip: NO_CHROME }, async () => {
  const project = async () => (await api('/rojo/projects')).projects.find((/** @type {*} */ p) => p.id === PROJECT);
  const state = async () => (await project())?.state;
  const ROW = `document.querySelector('[data-project="${PROJECT}"]')`;
  const WORD = `${ROW}?.querySelector('.pj-row .pj-row-st')?.textContent?.trim()`;
  const question = (/** @type {RegExp} */ said) => until(`${said}.test(document.querySelector('.pj-ins .inline-ask')?.textContent ?? '')`, `the question ${said}`);
  // Its game's window has lost the gateway's plugin, so the project's panel offers to restart that window.
  srv.answer((/** @type {*} */ o) => (o.path === '/devices-map' && o.json?.studios
    ? { json: { ...o.json, studios: o.json.studios.map((/** @type {*} */ s) => (s.id === ITS_WINDOW ? { ...s, health: { reason: 'pluginNotLoaded' } } : s)) } } : null));
  /** @type {string[]} */
  const restarts = [];
  srv.refuse((/** @type {*} */ o) => { if (o.path !== '/studio-action') return null; restarts.push(o.method); return { status: 409, json: { error: 'not in this test' } }; });

  await open(`#/projects/${PROJECT}`);
  await until(`${ROW}?.classList.contains('open') && !!document.querySelector('.pj-ins[data-project="${PROJECT}"]')`, 'the project picked, with its panel open');
  await until(`${WORD} === 'Running'`, 'the demo project running');
  await click('Stop', '.pj-ins');
  await waitFor(async () => (await state()) === 'stopped', undefined, 'Stop to stop the server');
  await until(`${WORD} === 'Stopped'`, 'its row to say Stopped');
  await click('Start', '.pj-ins');
  await waitFor(async () => (await state()) === 'running', undefined, 'Start to start it again');
  await until(`${WORD} === 'Running'`, 'its row to say Running');
  const { pid } = await project();
  await click('Restart', '.pj-ins .pj-acts');
  await waitFor(async () => { const p = await project(); return p.state === 'running' && p.pid && p.pid !== pid; }, undefined, 'Restart to start a new server');

  await click('Remove', '.pj-ins');
  await question(/files on disk are not touched/);
  await click('Cancel', '.pj-ins .inline-ask');
  assert.equal(await state(), 'running', 'Cancel removed nothing');

  await click('Restart', '.pj-ins .dv-choice');
  await question(/Unsaved changes in Studio will be lost\./);
  assert.deepEqual(restarts, [], 'nothing restarts before the answer');
  await click('Restart', '.pj-ins .inline-ask');
  await waitFor(() => restarts.length === 1, undefined, 'the answer to restart it');
  assert.deepEqual(b.errors, []);
});

test('Settings: the row that keeps three settings saves them all, and its one Undo puts each back; Search opens a setting no page shows', { skip: NO_CHROME }, async () => {
  const KEEP = ['data.recordings.keepDays', 'data.images.keepDays', 'data.blender.keepDays'];
  const saved = async () => { const { rules } = await api('/settings'); return KEEP.map((id) => rules.find((/** @type {*} */ r) => r.id === id).global.value); };
  const before = await saved();
  const box = `document.querySelector('#overlay [data-rule="@keep"] input')`;
  await open('#/settings/general');
  await until(`!!${box}`, 'the Keep row');
  await b.eval(`(() => { const i = ${box}; i.focus(); i.value = '9'; i.dispatchEvent(new Event('change', { bubbles: true })); i.blur(); })()`);
  await until(`[...document.querySelectorAll('#toast button')].some((x) => x.textContent === 'Undo')`, 'the toast with Undo');
  assert.deepEqual(await saved(), [9, 9, 9]);
  await click('Undo', '#toast');
  await waitFor(async () => JSON.stringify(await saved()) === JSON.stringify(before), undefined, 'Undo to put each back');

  const search = `document.querySelector('#overlay .set-search input')`;
  await b.eval(`(() => { const i = ${search}; i.value = 'Studio call timeout'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await until(`!!document.querySelector('#overlay [data-rule="health.callTimeoutMs"] input')`, 'the setting, ready to change');
  assert.deepEqual(b.errors, []);
});

test('Add a machine: once its window is closed the code pairs nothing any more, also a code that arrives after the close', { skip: NO_CHROME }, async () => {
  const pairing = async () => (await api('/devices/pairing')).state;
  const close = async () => {
    await b.eval(`document.querySelector('.wdlg-h button').click()`);
    await until(`!document.querySelector('.wdlg')`, 'the window to close');
  };
  await open('#/add-machine');
  await until(`/^Pairing code /.test(document.querySelector('.code-box')?.getAttribute('aria-label') ?? '')`, 'the code');
  assert.equal(await pairing(), 'waiting');
  await close();
  await waitFor(async () => (await pairing()) !== 'waiting', undefined, 'the code to be dropped');

  /** @type {() => void} */ let release = () => {};
  const held = new Promise((resolve) => { release = () => resolve(null); });
  srv.answer(async (/** @type {*} */ o) => { if (o.method === 'POST' && o.path === '/devices/pairing') await held; return null; });
  try {
    await open('#/add-machine');
    await waitFor(async () => (await pairing()) === 'waiting', undefined, 'the code made on the hub');
    await close();
  } finally { release(); }
  await waitFor(async () => (await pairing()) !== 'waiting', undefined, 'the late code to be dropped');
});

test('a page whose code is slow to arrive keeps loading and then opens by itself: no error while the gateway answers', { skip: NO_CHROME }, async () => {
  srv.setUpstream(live); srv.setMode('up');
  const at = (/** @type {string} */ file) => fs.readFileSync(new URL(`../dashboard/${file}`, import.meta.url), 'utf8');
  const r = { hash: '#/projects', file: 'views/projects.js' };
  srv.override('app.js', at('app.js').replace(/const VIEW_LOAD_TIMEOUT_MS = \d+;/, 'const VIEW_LOAD_TIMEOUT_MS = 100;'));
  srv.override(r.file, `${at(r.file)}\nawait new Promise((ok) => setTimeout(ok, 1500));`);
  try {
    await open(r.hash);
    await until(`(${LOOK}).viewState === 'loading'`, 'Loading while it waits');
    await until(`(() => { const l = ${LOOK}; if (l.viewState === 'error') throw new Error('it gave up'); return l.view > 0 && !l.viewState; })()`, 'the page opens by itself');
  } finally { srv.override('app.js', null); srv.override(r.file, null); }
});
