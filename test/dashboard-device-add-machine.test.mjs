// A paired device's dashboard offers "Add machine" only once the hub gave it
// devices.canManageMachines (else it led to a window that refuses): the Devices
// top bar and the Settings nav both follow can(), which is always true on the hub.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { openBrowser, chromePath } from './browser.mjs';
import { startDashboardServer } from './dashboard-server.mjs';
import { mockMachine, startGateway, waitFor } from './helpers.mjs';

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');

test('Add machine shows only where this dashboard may pair: Devices top bar and Settings nav', () => {
  assert.match(read('../dashboard/views/devices.js'), /can\('devices\.canManageMachines'\) \? h\('button', \{ class: 'btn dv-add', onclick: \(\) => ctx\.navigate\('#\/add-machine'\) \}, '\+ Add machine'\) : null/);
  // Settings' nav: only where it may pair, and only once the machine list has loaded (machineNavShows, QA 2026-12-06).
  const settings = read('../dashboard/views/settings.js');
  assert.match(settings, /machineNavShows\(\{ loaded: Boolean\(cache\.settings\), hub: mayMachines \}\)/);
  assert.match(settings, /shows\.add \? item\('#\/add-machine', icon\('plus'\), 'Add a machine', false, null\) : null/);
  assert.match(read('../dashboard/api.js'), /export const can = \(permission\) => isHub\(\) \|\| permissions\.has\(permission\)/);
  assert.match(read('../dashboard/api.js'), /export const isHub = \(\) => session\(\)\?\.kind === 'admin'/);
});

// ------------------------------------------------------------ in a browser, on a real gateway

const NO_CHROME = chromePath() ? false : 'Chrome is not installed (set RAG_TEST_CHROME)';
/** @type {*} */ let g; /** @type {*} */ let srv; /** @type {*} */ let b;

before(async () => {
  if (NO_CHROME) return;
  g = await startGateway([mockMachine('win', {}, { label: 'Windows PC' })], { mode: 'full' });
  srv = await startDashboardServer({ upstream: { base: g.base, token: g.gw.adminToken() } });
  b = await openBrowser();
});
after(async () => { await b?.close(); await srv?.close(); await g?.close(); });

const pairing = async () => (await g.api('GET', '/devices/pairing')).body.state;
const SHOWN = `/^Pairing code /.test(document.querySelector('.code-box')?.getAttribute('aria-label') ?? '')`;
const CLOSE = {
  'the X': `document.querySelector('.wdlg-h button').click()`,
  'a click outside': `document.querySelector('#overlay .scrim').click()`,
  Escape: `document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`,
  Cancel: `[...document.querySelectorAll('.wdlg-f button')].find((x) => x.textContent === 'Cancel').click()`,
};

test('Add a machine: however the window closes, its waiting code pairs nothing any more', { skip: NO_CHROME }, async () => {
  let n = 0;
  for (const [how, js] of Object.entries(CLOSE)) {
    await b.goto(`${srv.base}/?n=${++n}#/add-machine&admin=test`);
    await b.waitFor(SHOWN, 15000, 'the code');
    assert.equal(await pairing(), 'waiting');
    await b.eval(js);
    await b.waitFor(`!document.querySelector('.wdlg')`, 5000, `${how} closes the window`);
    await waitFor(async () => (await pairing()) !== 'waiting', 5000, `${how} to drop the code`);
  }
  assert.deepEqual(b.errors, []);
});

test('Add a machine: closed before its code arrived, that code is dropped too', { skip: NO_CHROME }, async () => {
  /** @type {() => void} */ let release = () => {};
  const held = new Promise((resolve) => { release = () => resolve(null); });
  srv.answer(async ({ method, path }) => { if (method === 'POST' && path === '/devices/pairing') await held; return null; });
  try {
    await b.goto(`${srv.base}/?n=10#/add-machine&admin=test`);
    await waitFor(async () => (await pairing()) === 'waiting', 15000, 'the code made on the hub');
    await b.eval(CLOSE['the X']);
    await b.waitFor(`!document.querySelector('.wdlg')`, 5000, 'the window to close');
    release();
    await waitFor(async () => (await pairing()) !== 'waiting', 5000, 'the late code to be dropped');
  } finally { release(); srv.answer(null); }
});

test('Add a machine: a Copy that fails says so', { skip: NO_CHROME }, async () => {
  await b.goto(`${srv.base}/?n=11#/add-machine&admin=test`);
  await b.waitFor(SHOWN, 15000, 'the code');
  await b.eval(`Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new Error('no'); } } }); document.execCommand = () => false`);
  await b.eval(`document.querySelector('.code-box button').click()`);
  await b.waitFor(`/Could not copy/.test(document.body.textContent)`, 5000, 'the failure, said');
  assert.equal(await b.eval(`document.querySelector('.code-box button').textContent`), 'Copy');
  await b.eval(CLOSE.Cancel);
});
