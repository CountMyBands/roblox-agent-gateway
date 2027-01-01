// The Projects page (dashboard/views/projects.js), re-laid out for Alex on
// 2026-12-05 ("I need to be able to start/stop projects like before"; a click
// opens a project in place, never Devices): its model from /api/rojo/projects
// and /api/devices-map, the buttons each state has, and, in a real browser on
// a real gateway with a mock Rojo, Start / Stop / Restart / Remove done from
// the page, plus #/projects/<id> opening that project.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mockMachine, startGateway, tmpDir, waitFor } from './helpers.mjs';
import { openBrowser, chromePath } from './browser.mjs';
import { startDashboardServer } from './dashboard-server.mjs';

globalThis.location = /** @type {*} */ ({ hash: '', pathname: '/', search: '', origin: 'http://127.0.0.1:1', port: '1' });
globalThis.sessionStorage = /** @type {*} */ ({ getItem: () => null, setItem: () => {} });
globalThis.history = /** @type {*} */ ({ replaceState: () => {}, pushState: () => {} });
const P = await import('../dashboard/views/projects.js');
const NO_CHROME = chromePath() ? false : 'Chrome is not installed (set RAG_TEST_CHROME)';

// ------------------------------------------------------------ in a browser, on a real gateway

/** @type {*} */ let g; /** @type {*} */ let srv; /** @type {*} */ let b;
/** @type {string} */ let projectId;
const ROW = (id) => `document.querySelector('[data-project="${id}"]')`;

before(async () => {
  if (NO_CHROME) return;
  g = await startGateway([mockMachine('win', { MOCK_STUDIOS: JSON.stringify([{ id: 'alex', name: 'Game' }]), MOCK_ROJO: '1' }, { label: 'Windows PC' })], { mode: 'full' });
  const root = fs.mkdtempSync(path.join(tmpDir(), 'proj-'));
  const file = path.join(root, 'default.project.json');
  fs.writeFileSync(file, JSON.stringify({ name: 'Game', servePlaceIds: [555], tree: { $className: 'DataModel' } }));
  const added = await g.api('POST', '/rojo/projects', { projectPath: file, start: true });
  assert.equal(added.status, 201, added.text);
  projectId = added.body.project.id;
  await waitFor(async () => (await g.api('GET', '/rojo/projects')).body.projects[0]?.state === 'running', 15000, 'the project to run');
  srv = await startDashboardServer({ upstream: { base: g.base, token: g.gw.adminToken() } });
  b = await openBrowser();
});
after(async () => { await b?.close(); await srv?.close(); await g?.close(); });

const stateOf = async () => (await g.api('GET', '/rojo/projects')).body.projects.find((p) => p.id === projectId)?.state;

test('#/projects/<id> opens that project in the inspector (Split inspector, Alex 2026-12-07); Stop, Start and Restart work from it; Remove asks first', { skip: NO_CHROME }, async () => {
  await b.goto(`${srv.base}/?n=1#/projects/${encodeURIComponent(projectId)}&admin=test`);
  await b.waitFor(`${ROW(projectId)}?.classList.contains('open') && !!document.querySelector('.pj-ins[data-project="${projectId}"]')`, 15000, 'the project picked, with the inspector open');
  assert.equal(await b.eval('document.querySelector("#title").textContent'), 'Projects', 'never Devices');
  assert.equal(await b.eval(`location.hash`), `#/projects/${encodeURIComponent(projectId)}`);
  const click = (label) => b.eval(`(() => { const x = [...document.querySelectorAll('.pj-ins button')].find((y) => y.textContent.trim() === ${JSON.stringify(label)}); if (!x) return 'missing'; x.click(); return 'clicked'; })()`);

  assert.notEqual(await click('Stop'), 'missing');
  await waitFor(async () => (await stateOf()) === 'stopped', 15000, 'Stop to stop the server');
  await b.waitFor(`${ROW(projectId)}.querySelector('.pj-row .pj-row-st')?.textContent?.trim() === 'Stopped'`, 10000, 'the title bar to say Stopped while open');
  assert.equal(await b.eval(`/not syncing/i.test((${ROW(projectId)}.textContent ?? '') + (document.querySelector('.pj-ins')?.textContent ?? ''))`), false, 'never says not syncing');

  assert.notEqual(await click('Start'), 'missing');
  await waitFor(async () => (await stateOf()) === 'running', 15000, 'Start to start it again');
  await b.waitFor(`${ROW(projectId)}.querySelector('.pj-row .pj-row-st')?.textContent?.trim() === 'Running' && [...document.querySelectorAll('.pj-ins button')].some((y) => y.textContent.trim() === 'Restart')`, 10000, 'running idle turns Stopped into Running on the title bar (every row says its state, Alex 2026-12-06)');

  assert.notEqual(await click('Restart'), 'missing');
  await waitFor(async () => (await stateOf()) === 'running', 15000, 'Restart to leave it running');

  await b.waitFor(`[...document.querySelectorAll('.pj-ins button')].some((y) => y.textContent.trim() === 'Remove' && !y.disabled)`, 15000, 'the Restart to finish');

  // Remove asks inline in the inspector; Cancel keeps it.
  assert.notEqual(await click('Remove'), 'missing');
  await b.waitFor(`/files on disk are not touched/.test(document.querySelector('.pj-ins .inline-ask')?.textContent ?? '')`, 5000, 'the Remove confirm');
  assert.notEqual(await click('Cancel'), 'missing');
  assert.ok(await stateOf(), 'Cancel removed nothing');

  // Clicking the picked row again closes the inspector and resets the hash to #/projects.
  await b.eval(`${ROW(projectId)}.querySelector('.pj-row').click()`);
  await b.waitFor(`!${ROW(projectId)}.classList.contains('open') && location.hash === '#/projects'`, 5000, 'the inspector to close');
  assert.deepEqual(b.errors, []);
});

test('Restart from a panel asks first: it throws away unsaved edits', () => {
  const panel = fs.readFileSync(new URL('../dashboard/views/projectPanel.js', import.meta.url), 'utf8');
  const devices = fs.readFileSync(new URL('../dashboard/views/devices.js', import.meta.url), 'utf8');
  const calls = panel.split('\n').filter((line) => /onclick: .*restartWindow\(/.test(line));
  assert.equal(calls.length, 2, 'only the question\'s own two buttons restart');
  assert.ok(calls.every((line) => line.includes('(ask).studioId')));
  assert.match(panel, /Unsaved changes in Studio will be lost\./);
  assert.doesNotMatch(devices, /\blastSig\b/, 'the banner\'s Restart and Try again redraw through a variable that exists');
});
