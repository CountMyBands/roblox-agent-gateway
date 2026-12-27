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

const proj = (id, machine, state, extra = {}) => ({
  id, name: id, machine, port: 34000 + id.length, state, detail: null, pid: state === 'running' ? 4000 : null,
  folderPath: `C:\\Users\\user\\Games\\${id}`, projectPath: `C:\\Users\\user\\Games\\${id}\\default.project.json`, host: 'localhost',
  server: state === 'running' ? { serverVersion: '7.7.0' } : null, ...extra,
});
const MAP = {
  hub: 'win',
  machines: [
    { id: 'agent', label: "Alex's MacBook", state: 'connected', roles: ['playtests', 'rojoHost'], reach: { kind: 'ssh', via: 'tailscale' } },
    { id: 'win', label: 'Windows PC', state: 'connected', roles: ['hub', 'rojoHost'], reach: { kind: 'thisPC' } },
    { id: 'igloo', label: "Kim's PC", state: 'connected', roles: [], reach: { kind: 'ssh' } },
  ],
  studios: [
    { id: 'win:harbor', machine: 'win', name: 'Hollow Game', place: { name: 'Hollow Game' } },
    { id: 'agent:84261289-fca0-4c1e', machine: 'agent', name: 'agent:84261289-fca0-4c1e', place: null },
  ],
  rojo: [
    { project: 'hollow-game', host: 'win', syncing: { target_studio_id: 'win:harbor', name: 'Hollow Game' } },
    { project: 'mac-ui', host: 'agent', syncing: { target_studio_id: 'agent:84261289-fca0-4c1e' } },
  ],
};

test('the model: hub first; syncing, running, starting, failed, then stopped; the window each syncs into, named for a person', () => {
  const list = [
    proj('zed-stopped', 'win', 'stopped'), proj('box-fight', 'win', 'error', { detail: 'Port 34909 is already in use' }),
    proj('dig', 'win', 'running'), proj('hollow-game', 'win', 'running'), proj('lobby', 'win', 'starting'),
    proj('mac-ui', 'agent', 'running'), proj('anvil', 'agent', 'stopped'),
  ];
  const m = P.projectsModel({ list, map: MAP, hub: true });
  assert.deepEqual(m.machines.map((x) => x.id), ['win', 'agent'], "the hub first; Kim's PC hosts none and may not host, so it is left off");
  const win = m.machines[0];
  assert.deepEqual(win.projects.map((p) => [p.id, p.state]), [['hollow-game', 'syncing'], ['dig', 'running'], ['lobby', 'starting'], ['box-fight', 'error'], ['zed-stopped', 'stopped']]);
  assert.equal(win.projects[0].holder.name, 'Hollow Game');
  assert.equal(win.projects[0].folder, '~\\Games\\hollow-game', 'the home folder shortened');
  assert.equal(win.projects[0].file, 'default.project.json');
  assert.equal(P.machineSummary(win.counts), '1 syncing · 1 running · 1 starting');
  assert.equal(win.counts.error, 1);
  assert.equal(m.machines[1].projects[0].holder.name, 'Unidentified Studio', 'never a raw id');
  assert.deepEqual(m.stats, { total: 7, syncing: 2, running: 3, failed: 1, version: '7.7.0' });
  assert.equal(win.host.href, '#/host-rojo/win');
  assert.equal(P.projectsModel({ list, map: MAP, hub: false }).machines[0].host, null, 'a paired device never gets Host');
  assert.equal(P.machineSummary({ syncing: 0, running: 0, starting: 0, error: 0, stopped: 3 }), '3 stopped');
  // A machine that may host but has none still shows (with Add project).
  assert.deepEqual(P.projectsModel({ list: [], map: MAP, hub: true }).machines.map((x) => [x.id, x.projects.length]), [['win', 0], ['agent', 0]]);
});

test('a project whose folder is gone is one grey "Folder missing" row at the bottom, with no Start or Sync (QA 2026-12-06: ui-lab-sync kept Sync)', () => {
  const list = [proj('ui-lab-sync', 'win', 'stopped', { missing: true }), proj('dig', 'win', 'stopped'), proj('gone-but-running', 'win', 'running', { missing: true })];
  const win = P.projectsModel({ list, map: MAP, hub: true }).machines[0];
  assert.deepEqual(win.projects.map((p) => [p.id, p.state]), [['gone-but-running', 'running'], ['dig', 'stopped'], ['ui-lab-sync', 'missing']], 'a server still running keeps its Stop');
  assert.deepEqual(P.lifecycle(win.projects[2]), { main: [], stopAsks: false, sync: false });
});

test('each state\'s buttons: Start when stopped, Retry when failed, Stop while starting, Restart + Stop when live; Stop asks first only while it syncs', () => {
  assert.deepEqual(P.lifecycle({ state: 'stopped' }), { main: ['start'], stopAsks: false, sync: true });
  assert.deepEqual(P.lifecycle({ state: 'error' }), { main: ['retry'], stopAsks: false, sync: true });
  assert.deepEqual(P.lifecycle({ state: 'starting' }), { main: ['stop'], stopAsks: false, sync: true });
  assert.deepEqual(P.lifecycle({ state: 'running' }), { main: ['restart', 'stop'], stopAsks: false, sync: true });
  assert.deepEqual(P.lifecycle({ state: 'syncing' }), { main: ['restart', 'stop'], stopAsks: true, sync: true });
  assert.deepEqual(P.lifecycle({ state: 'missing' }), { main: [], stopAsks: false, sync: false }, 'a project whose folder is gone: only Remove');
  // The Recent log's time is the viewer's own (the user 2026-12-08: it showed the UTC clock), with seconds.
  const local = new Date('2026-12-05T03:10:04.511Z').toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
  assert.deepEqual(P.logLine('[2026-12-05T03:10:04.511Z] [gateway] Started Rojo'), { time: local, text: '[gateway] Started Rojo', bad: false });
  assert.equal(P.logLine('[2026-12-05T03:10:04.511Z] error: port in use').bad, true);
  assert.equal(P.shortPath('/Users/alex/Games/x'), '~/Games/x');
});

test('groupProjects: multi-place games group under one game heading alphabetically; single-place games stay plain rows', () => {
  const rows = [
    proj('dart-game', 'win', 'stopped', { name: "[Game] Dart Fishin'", folderPath: "C:\\Users\\user\\GitHub\\Dart Fishin'", file: 'game.project.json' }),
    proj('orchard-lobby', 'win', 'running', { name: '[Lobby] Prairie Fort', folderPath: 'C:\\Users\\user\\GitHub\\Prairie-Fort', file: 'lobby.project.json' }),
    proj('anvil', 'win', 'running', { name: 'Anvil Game' }),
    proj('dart-lobby', 'win', 'stopped', { name: "[Lobby] Dart Fishin'", folderPath: "C:\\Users\\user\\GitHub\\Dart Fishin'", file: 'lobby.project.json' }),
    proj('orchard-game', 'win', 'running', { name: '[Game] Prairie Fort', folderPath: 'C:\\Users\\user\\GitHub\\Prairie-Fort', file: 'game.project.json' }),
    proj('hobby', 'win', 'running', { name: 'Hobby Game' }),
  ];
  const grouped = P.groupProjects(rows);
  assert.deepEqual(grouped.map((g) => (g.kind === 'group' ? [g.game, g.items.map((x) => x.label)] : g.label)), [
    'Anvil Game',
    ["Dart Fishin'", ['Game', 'Lobby']],
    'Hobby Game',
    ['Prairie Fort', ['Game', 'Lobby']],
  ]);
  assert.equal(grouped[0].kind, 'single');
  assert.equal(grouped[1].kind, 'group');
  assert.equal(grouped[2].kind, 'single');
  assert.equal(grouped[3].kind, 'group');
});

test('Split inspector words: how long a window has synced, a place of a game as its title, and the grey state word', () => {
  const now = Date.parse('2026-12-07T06:00:00.000Z');
  assert.equal(P.syncedFor('2026-12-07T04:25:00.000Z', now), '1 h 35 min');
  assert.equal(P.syncedFor(now - 30_000, now), '1 min', 'never "0 min"');
  assert.equal(P.syncedFor(now - 2 * 3600e3, now), '2 h');
  assert.equal(P.syncedFor(null, now), '');
  assert.deepEqual(P.placeTitle("[Game] Dart Fishin'"), { title: "Dart Fishin'", place: 'Game' });
  assert.deepEqual(P.placeTitle('Jungle Base'), { title: 'Jungle Base', place: null });
  assert.deepEqual(P.stateWord({ state: 'syncing' }), { word: 'Syncing', state: 'syncing', tone: '', key: null, level: 'fine', tip: null });
  assert.deepEqual(P.stateWord({ state: 'stopped' }), { word: 'Stopped', state: 'stopped', tone: '', key: null, level: 'fine', tip: null });
  // The same four levels as Devices (Alex 2026-12-07): amber Needs you, never red.
  assert.deepEqual([P.stateWord({ state: 'error', detail: 'Port in use' }).level, P.stateWord({ state: 'error' }).key], ['critical', 'rojoFailed'], 'a failed start: red, its own icon');
  assert.deepEqual([P.stateWord({ state: 'missing' }).word, P.stateWord({ state: 'missing' }).level, P.stateWord({ state: 'missing' }).key], ['Folder missing', 'critical', 'folderMissing']);
  assert.equal(P.stateWord({ state: 'running', connecting: true }).word, 'Connecting…');
  assert.deepEqual([P.stateWord({ state: 'running', syncDown: { retrying: false, label: 'Hollow Game' } }).tone, P.stateWord({ state: 'running', syncDown: { retrying: false, label: 'Hollow Game' } }).level], ['', 'fine'], 'a dropped sync stays grey');
  assert.equal(P.stateWord({ state: 'running', syncDown: { retrying: true, waitingPlay: true, tries: 1, label: 'Hollow Game' } }).level, 'fixing', 'paused for Play: grey Fixing itself');
  assert.equal(P.stateWord({ state: 'running', syncDown: { retrying: false, needed: true, label: 'Hollow Game' } }).level, 'needs', 'a sync a test copy needs: amber');
  // The model keeps when the window started syncing, for "1 h 35 min" in Syncing to.
  const map = { ...MAP, rojo: [{ project: 'hollow-game', host: 'win', syncing: { target_studio_id: 'win:harbor', name: 'Hollow Game', since: '2026-12-07T04:25:00.000Z' } }] };
  const harbor = P.projectsModel({ list: [proj('hollow-game', 'win', 'running')], map, hub: true }).machines[0].projects[0];
  assert.equal(harbor.since, '2026-12-07T04:25:00.000Z');
});

test('Split inspector layout: a table per machine (Project, Syncing to, Branch, State) and a docked inspector with the drawer extras folded in', () => {
  const js = fs.readFileSync(new URL('../dashboard/views/projects.js', import.meta.url), 'utf8');
  const panel = fs.readFileSync(new URL('../dashboard/views/projectPanel.js', import.meta.url), 'utf8');
  const css = fs.readFileSync(new URL('../dashboard/views/projects.css', import.meta.url), 'utf8');
  for (const col of ['Project', 'Syncing to', 'Branch', 'State']) assert.ok(js.includes(`'${col}')`), col);
  assert.match(panel, /h\('div', \{ class: 'pj-ins', 'data-project': p\.id, role: 'complementary'/, 'the inspector');
  for (const word of ["'Open folder'", "'Log'", "'Remove'", "'Synced window'", "'Move here'", "'Disconnect'", "'Places'", "'Recent log'", "'Full log ›'", "'Open')"]) assert.ok(panel.includes(word), word);
  // Alex 2026-12-07: "remove th embed thing at the top and make remove a button".
  assert.doesNotMatch(panel, /class: 'pj-sb'|pj-sb-top|'Server stopped'|'No window yet'/, 'no card at the top of the panel; only a problem banner');
  assert.match(panel, /class: 'btn small danger pj-rm'/, 'Remove is a red button in the row');
  assert.doesNotMatch(css, /\.pj-rm \{ margin-left: auto/, 'beside Log, not pushed to its own line');
  assert.doesNotMatch(panel, /'Not syncing'|'Sync ›'/,'an idle project never says Not syncing; the windows are in the inspector, no jump to Devices');
  assert.match(css, /\.pj-item\.open \.pj-row \{ background: var\(--raised\); box-shadow: inset 3px 0 0 var\(--accent\); \}/, 'the picked row: raised, a green edge');
  assert.match(css, /@container pj \(max-width: 1080px\)/, 'a narrow window: the inspector lies over the list');
});

test('one project inspector for Projects and Devices (Alex 2026-12-07: "make it so the side bar is the same")', () => {
  const js = fs.readFileSync(new URL('../dashboard/views/projects.js', import.meta.url), 'utf8');
  const dv = fs.readFileSync(new URL('../dashboard/views/devices.js', import.meta.url), 'utf8');
  const css = fs.readFileSync(new URL('../dashboard/views/projects.css', import.meta.url), 'utf8');
  for (const src of [js, dv]) assert.match(src, /import \{ projectPanel[^}]*\} from '\.\/projectPanel\.js';/);
  assert.match(js, /const ins = panel\.view\(now\);/, 'Projects docks it beside the table');
  assert.match(dv, /render\(panelEl, projPanel\.view\(Date\.now\(\)\)\);/, "Devices shows it in its 384 px panel");
  assert.doesNotMatch(dv, /View in Projects|runRojoSync|runRojoServer|loadPicker/, "Devices' own project panel is gone");
  assert.match(css, /\.dv-panel \.pj-ins \{/);
});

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

test('nothing is picked on #/projects: no inspector, no inline buttons, each row with its grey state word; a click opens the inspector', { skip: NO_CHROME }, async () => {
  await b.goto(`${srv.base}/?n=2#/projects&admin=test`);
  await b.waitFor(`!!${ROW(projectId)}?.querySelector('.pj-row')`, 15000, 'the row');
  assert.equal(await b.eval(`${ROW(projectId)}.classList.contains('open')`), false, 'nothing picked');
  assert.equal(await b.eval(`!!document.querySelector('.pj-ins[data-project="${projectId}"]')`), false, 'no inspector while nothing is picked');
  assert.equal(await b.eval(`${ROW(projectId)}.querySelector('.pj-name').textContent.trim()`), 'Game', 'the row shows the project name');
  await b.waitFor(`${ROW(projectId)}.querySelector('.pj-row-st')?.textContent.trim() === 'Running'`, 10000, 'and its state, even when it only runs (Alex, 2026-12-06)');
  await b.eval(`${ROW(projectId)}.querySelector('.pj-row').click()`);
  await b.waitFor(`${ROW(projectId)}.classList.contains('open') && !!document.querySelector('.pj-ins[data-project="${projectId}"]')`, 5000, 'a click opens the inspector');
  await b.eval(`[...document.querySelectorAll('.pj-ins button')].find((x) => x.textContent.trim() === 'Stop').click()`);
  await waitFor(async () => (await stateOf()) === 'stopped', 15000, 'Stop from the inspector');
  await b.waitFor(`[...document.querySelectorAll('.pj-ins button')].some((x) => x.textContent.trim() === 'Start')`, 10000, 'the inspector offers Start');
  await b.eval(`[...document.querySelectorAll('.pj-ins button')].find((x) => x.textContent.trim() === 'Start').click()`);
  await waitFor(async () => (await stateOf()) === 'running', 15000, 'Start from the inspector');
  assert.deepEqual(b.errors, []);
});

test('Add project opens: its window takes a path, and says no error', { skip: NO_CHROME }, async () => {
  await b.goto(`${srv.base}/?n=3#/host-rojo/win&admin=test`);
  await b.waitFor(`document.querySelector('.hr-title')?.textContent.includes('Add project') && document.querySelector('.wdlg input')?.disabled === false`, 15000, 'the Add project window, ready to type in');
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

test("QA 2026-12-06: a project row's refusal is one plain line; the gateway's own words are never shown (the user 2026-12-15: \"remove technical stuff\")", () => {
  const raw = "Could not restart Rojo for 'diamond-dig' on 'win': port 34873 is taken by pid 4412 (rojo.exe). (fixed in code: rojo.ROJO_PORT_IN_USE)";
  const err = Object.assign(new Error(raw), { status: 409, body: { error: raw } });
  const out = P.rowError(err);
  assert.equal(out.text, "Could not restart Rojo for 'diamond-dig' on 'win': port 34873 is taken by pid 4412 (rojo.exe).");
  assert.deepEqual(Object.keys(out), ['text']);
  assert.deepEqual(P.rowError(new Error(''), 'Could not open in Studio.'), { text: 'Could not open in Studio.' });
});

test('groupProjects: recently synced first: syncing now, then newest lastSyncedAt, then never synced alphabetically; a group sits by its newest place', () => {
  const at = (m) => `2026-12-06T${m}:00.000Z`;
  const rows = [
    proj('zeta', 'win', 'stopped', { name: 'Zeta', lastSyncedAt: at('09:00') }),
    proj('alpha', 'win', 'stopped', { name: 'Alpha' }),
    proj('beta', 'win', 'stopped', { name: 'Beta' }),
    proj('harbor', 'win', 'syncing', { name: 'Hollow Game', lastSyncedAt: at('01:00') }),
    proj('orchard-game', 'win', 'stopped', { name: '[Game] Prairie Fort', lastSyncedAt: at('05:00') }),
    proj('orchard-lobby', 'win', 'stopped', { name: '[Lobby] Prairie Fort', lastSyncedAt: at('10:00') }),
    proj('mid', 'win', 'running', { name: 'Mid', lastSyncedAt: at('07:00') }),
  ];
  const grouped = P.groupProjects(rows);
  assert.deepEqual(grouped.map((g) => (g.kind === 'group' ? [g.game, g.items.map((x) => x.label)] : g.label)), [
    'Hollow Game',
    ['Prairie Fort', ['Lobby', 'Game']],
    'Zeta',
    'Mid',
    'Alpha',
    'Beta',
  ]);
  assert.equal(P.syncTime({ state: 'syncing' }), Infinity);
  assert.equal(P.syncTime({ state: 'stopped', lastSyncedAt: null }), 0);
  assert.equal(P.syncTime({ state: 'stopped', lastSyncedAt: 'not a date' }), 0);
});

test('Syncing only while a window really is connected: a gone holder or a down sync reads as a quiet drop', () => {
  const list = [proj('hollow-game', 'win', 'running'), proj('dig', 'win', 'running'), proj('box', 'win', 'running')];
  const map = {
    ...MAP,
    rojo: [
      { project: 'hollow-game', host: 'win', holder: { studioId: 'igloo:late', goneAt: 1 }, syncing: { target_studio_id: 'igloo:late', name: 'its too soon for that', gone: true } },
      { project: 'dig', host: 'win', syncing: { target_studio_id: 'win:harbor', name: 'Hollow Game' }, syncDown: { studioId: 'win:harbor', label: 'Hollow Game', retrying: false, tries: 0, needed: false } },
      { project: 'box', host: 'win', syncing: { target_studio_id: 'win:harbor', name: 'Hollow Game', gone: false } },
    ],
  };
  const by = Object.fromEntries(P.projectsModel({ list, map, hub: true }).machines[0].projects.map((p) => [p.id, p]));
  assert.equal(by['hollow-game'].state, 'running', 'its window is gone: not syncing');
  assert.equal(by['hollow-game'].holder, null);
  assert.equal(by['hollow-game'].syncDown.gone, true, 'a quiet drop with no Reconnect (nothing to reconnect into)');
  assert.equal(by['hollow-game'].syncDown.label, 'its too soon for that');
  assert.equal(by.dig.state, 'running', 'marked down: not syncing');
  assert.equal(by.box.state, 'syncing', 'a live window is');
});

test('Projects: a lease its plugin is not confirming reads Not syncing with Reconnect; one just picked reads Connecting', () => {
  const list = [proj('hollow-game', 'win', 'running'), proj('dig', 'win', 'running')];
  const map = {
    ...MAP,
    rojo: [
      { project: 'hollow-game', host: 'win', syncing: { target_studio_id: 'igloo:late', name: 'its too soon for that', connected: false, since: new Date(Date.now() - 600000).toISOString() } },
      { project: 'dig', host: 'win', syncing: { target_studio_id: 'win:harbor', name: 'Hollow Game', connected: false, since: new Date().toISOString() } },
    ],
  };
  const by = Object.fromEntries(P.projectsModel({ list, map, hub: true }).machines[0].projects.map((p) => [p.id, p]));
  assert.equal(by['hollow-game'].state, 'running');
  assert.equal(by['hollow-game'].syncDown.gone, false, 'its window is still there: Reconnect offered');
  assert.equal(by['hollow-game'].syncDown.label, 'its too soon for that');
  assert.equal(by.dig.state, 'running');
  assert.equal(by.dig.connecting, true);
  assert.equal(by.dig.syncDown, null);
});

test('Reconnect stays on offer while the gateway keeps retrying a sync, and goes only while Play holds it', { skip: NO_CHROME }, async () => {
  let down = { studioId: 'win:alex', label: 'Game', retrying: true, tries: 1, needed: false, waitingPlay: false };
  srv.answer(({ path: at, json }) => (at === '/devices-map' ? { json: { ...json, rojo: [{ project: projectId, host: 'win', state: 'running', syncDown: down }] } } : null));
  const banner = `(document.querySelector('.pj-ins .pj-banner')?.textContent ?? '')`;
  try {
    await b.goto(`${srv.base}/?n=4#/projects/${encodeURIComponent(projectId)}&admin=test`);
    await b.waitFor(`/^Reconnecting to Game….*Reconnect$/.test(${banner})`, 15000, 'the quiet line, with Reconnect');
    down = { ...down, tries: 9 };
    await b.waitFor(`/^Sync retrying.*Reconnect$/.test(${banner})`, 15000, 'the amber line, with Reconnect');
    down = { ...down, waitingPlay: true };
    await b.waitFor(`/^Resumes after Play in Game$/.test(${banner})`, 15000, 'the line for Play, with nothing to press');
    assert.deepEqual(b.errors, []);
  } finally { srv.answer(null); }
});

test('Projects has the "Install Studio plugin" button the messages point to, on each connected machine', { skip: NO_CHROME }, async () => {
  await b.goto(`${srv.base}/?n=5#/projects&admin=test`);
  const button = `[...document.querySelectorAll('.pj-machine .m-acts button')].find((x) => /^Install/.test(x.textContent))`;
  await b.waitFor(`${button}?.textContent === 'Install Studio plugin'`, 15000, 'the button');
  // Answered in the page: the real route would write into this PC's own Plugins folder.
  await b.eval(`(() => { const real = window.fetch; window.__sent = []; window.__ok = false;
    window.fetch = (u, o) => (/plugin\\/install/.test(String(u?.url ?? u)) ? (window.__sent.push(o?.body), Promise.resolve(new Response(JSON.stringify(window.__ok ? { installed: 'x', machine: 'win' } : { error: 'The Plugins folder is read-only.' }), { status: window.__ok ? 200 : 500, headers: { 'content-type': 'application/json' } }))) : real(u, o)); })()`);
  await b.eval(`${button}.click()`);
  await b.waitFor(`/not installed: The Plugins folder is read-only/.test(document.querySelector('.pj-merr')?.textContent ?? '')`, 5000, 'why it failed, on the machine');
  await b.eval(`window.__ok = true; ${button}.click()`);
  await b.waitFor(`/Studio plugin installed on Windows PC/.test(document.body.textContent) && !document.querySelector('.pj-merr')`, 5000, 'what to do next');
  assert.deepEqual(await b.eval('window.__sent.map((x) => JSON.parse(x))'), [{ machine: 'win' }, { machine: 'win' }]);
  assert.deepEqual(b.errors, []);
});
