// The Devices view (dashboard/views/devices.js): its model turns
// /api/devices-map into columns, project groups, rows, status words and Rojo
// syncs; and the map's API fields it reads (reach.via, testCopiesMax,
// downSince, lastAgentCallAt, closesAt, rojo placeIds) come from a real
// gateway on mock machines. The view's DOM is checked by screenshots
// (bin/demo.mjs + scripts/shoot.mjs).
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { appMachine, mockMachine, startGateway, tmpDir, waitFor } from './helpers.mjs';
import { FakeRojoProcesses } from '../src/features/rojo/fakes.js';
import { createRojoHost } from '../src/devices/rojoHost.js';
import { FakeClock, FakePlaceHost } from '../src/machines/placeHostFake.js';

// The dashboard modules read location/sessionStorage when imported (api.js takes the token from the fragment).
globalThis.location = /** @type {*} */ ({ hash: '', pathname: '/', search: '', origin: 'http://127.0.0.1:1', port: '1' });
globalThis.sessionStorage = /** @type {*} */ ({ getItem: () => null, setItem: () => {} });
globalThis.history = /** @type {*} */ ({ replaceState: () => {}, pushState: () => {} });
const D = await import('../dashboard/views/devices.js');
const P = await import('../dashboard/views/devicesPhone.js');
const H = await import('../dashboard/views/hostRojo.js');

const NOW = Date.parse('2026-12-04T12:00:00Z');
const HARBOR = { id: 4417301, universeId: 1, name: 'Hollow Game' };
const ORCHARD = { id: 6630003, universeId: 2, name: 'Prairie Fort' };

/** A /api/devices-map answer shaped like the real one (src/core/API.md). */
function sampleMap() {
  const studio = (id, machine, place, extra = {}) => ({ id, machine, name: place?.name ?? id, place, project: place ? String(place.id) : null, kind: 'user', status: 'idle', inUse: false, heldBy: null, rojo: [], openedAt: null, lastCallAt: null, lastAgentCallAt: '2026-12-04T11:00:00Z', ...extra });
  return {
    gateway: { host: '127.0.0.1', port: 5999, version: 'x', mode: 'full' },
    hub: 'win',
    machines: [
      { id: 'agent', label: "Alex's MacBook", formFactor: 'laptop', enabled: true, state: 'connected', remote: true, roles: ['playtests'], signIn: 'signed_in', reach: { kind: 'device', via: 'tailscale' }, downSince: null, testCopiesMax: 3,
        projects: [
          { key: '4417301', name: 'Hollow Game', rojo: [], studios: ['agent:harbor'], testCopies: [{ target: 'agent:alley', purpose: 'Alley combat loop', state: 'open' }] },
          { key: '6630003', name: null, rojo: [], studios: [], testCopies: [{ target: 'agent:wave3', purpose: 'Wave 3 check', state: 'open' }] },
        ] },
      { id: 'win', label: 'Windows PC', enabled: true, state: 'connected', remote: false, roles: ['hub', 'rojoHost'], signIn: 'signed_in', reach: { kind: 'thisPC' }, downSince: null, testCopiesMax: null,
        projects: [
          { key: '4417301', name: 'Hollow Game', rojo: ['hollow-game'], studios: ['win:harbor'], testCopies: [] },
          { key: '5523002', name: 'Diamond Dig', rojo: [], studios: ['win:dig'], testCopies: [] },
        ] },
      { id: 'igloo', label: "Kim's PC", enabled: true, state: 'connected', remote: true, roles: [], signIn: 'signed_out', problems: [{ key: 'signedOut', since: null, text: 'Studio there is signed out.', cause: null, fix: 'recheckSignIn' }], reach: { kind: 'device', via: 'tailscale' }, downSince: null, testCopiesMax: null,
        projects: [{ key: '6630003', name: 'Prairie Fort', rojo: [], studios: ['igloo:orchard'], testCopies: [] }] },
      { id: 'mini', label: 'Mac mini', enabled: true, state: 'down', remote: true, roles: [], signIn: 'unknown', reach: { kind: 'device' }, downSince: new Date(NOW - 4 * 60000).toISOString(), testCopiesMax: null, projects: [] },
    ],
    links: [{ machineId: 'win', transport: 'thisPC', state: 'inUse' }, { machineId: 'agent', transport: 'device', state: 'inUse' }, { machineId: 'igloo', transport: 'device', state: 'standby' }, { machineId: 'mini', transport: 'device', state: 'offline' }],
    studios: [
      studio('win:harbor', 'win', HARBOR, { inUse: true, status: 'busy', rojo: ['hollow-game'] }),
      studio('win:dig', 'win', { id: 5523002, universeId: 3, name: 'Diamond Dig' }),
      studio('agent:harbor', 'agent', HARBOR, { lastAgentCallAt: null }),
      studio('agent:alley', 'agent', HARBOR, { kind: 'testCopy', purpose: 'Alley combat loop', inUse: true, status: 'busy' }),
      studio('agent:wave3', 'agent', ORCHARD, { kind: 'testCopy', purpose: 'Wave 3 check' }),
      studio('igloo:orchard', 'igloo', ORCHARD),
    ],
    testCopies: [
      { target: 'agent:wave3', machine: 'agent', purpose: 'Wave 3 check', state: 'open', placeId: '6630003', closesAt: new Date(NOW + 5.5 * 60000).toISOString() },
      { target: 'agent:alley', machine: 'agent', purpose: 'Alley combat loop', state: 'open', placeId: '4417301', closesAt: new Date(NOW + 9 * 60000).toISOString() },
    ],
    rojo: [
      { project: 'diamond-dig', name: 'diamond-dig', host: 'win', port: 34873, state: 'running', holder: null, also: [], syncing: null, placeIds: [5523002] },
      { project: 'hollow-game', name: 'hollow-game', host: 'win', port: 34872, state: 'running', holder: { studioId: 'win:harbor' }, also: [], syncing: { target_studio_id: 'win:harbor', machine: 'win', name: 'Hollow Game', userStudio: true }, placeIds: [4417301] },
    ],
  };
}

test('link pills (the user 2026-12-09): only the route, This PC, LAN, Tailscale or an address, never App or SSH', () => {
  assert.equal(D.linkText({ kind: 'thisPC' }), 'This PC');
  assert.equal(D.linkText({ kind: 'device', via: 'tailscale' }), 'Tailscale');
  assert.equal(D.linkText({ kind: 'device', via: 'lan' }), 'LAN');
  assert.equal(D.linkText({ kind: 'device' }), '', 'no word when the link says no route, never a guess');
  // The route list's 'inUse' entry wins over the route the app last dialled.
  const routes = [{ id: 'lan', kind: 'lan', state: 'offline' }, { id: 'tailscale', kind: 'tailscale', state: 'inUse' }];
  assert.equal(D.linkText({ kind: 'device', via: 'lan', routes }), 'Tailscale');
  assert.equal(D.linkText({ kind: 'device', routes: [{ id: 'hub.example.com:4760', kind: 'manual', state: 'inUse' }] }), 'hub.example.com:4760');
  assert.equal(D.linkText({ kind: 'device', routes: [{ id: 'lan', kind: 'lan', state: 'standby' }] }), '');
});

test('line labels (Alex 2026-12-07): how each machine is reached on its Gateway → machine line, never the port (it is in the tooltip); the gateway\'s address under its name', () => {
  assert.equal(D.linkText({ kind: 'device', via: 'tailscale', port: 4760 }), 'Tailscale');
  const js = fs.readFileSync(new URL('../dashboard/views/devices.js', import.meta.url), 'utf8');
  assert.match(js, /top: `\$\{my\}px` \} \}, word\)\);/, 'the label sits on the line');
  assert.match(js, /h\('span', \{ class: 'addr' \}, `localhost:\$\{gwPort\}`\)/, 'localhost:<port> under Gateway');
});

test('a window in Play shows a still grey play mark (Alex 2026-12-07: "add a play icon to show what studios are playing")', () => {
  assert.equal(D.playInfo({ status: 'ok' }), null, 'not playing: no mark');
  assert.equal(D.playInfo(null), null);
  assert.deepEqual(D.playInfo({ heldBy: { state: 'playing' } }), { tip: 'In Play' }, "an agent's playtest turn");
  assert.equal(D.playInfo({ heldBy: { state: 'waiting' } }), null, 'only while it plays');
  assert.deepEqual(D.playInfo({ playSessions: [{ role: 'server' }, { role: 'client', playerNumber: 1 }] }), { tip: 'In Play (Server + 1 player)' });
  assert.deepEqual(D.playInfo({ playMode: 'Play' }), { tip: 'In Play' }, 'the mode the gateway last saw');
  const js = fs.readFileSync(new URL('../dashboard/views/devices.js', import.meta.url), 'utf8');
  assert.match(js, /const playMark = play \? h\('span', \{ class: 'st ic play'/, 'a status symbol on the right (Alex 2026-12-07: "as a status symbol on the right")');
  assert.equal((js.match(/rightMarks\(r\.studio, r\.status\)/g) ?? []).length, 3, "the same marks on the map row, the machine panel's list and a copy panel's Same run list");
  assert.doesNotMatch(js, /\? h\('span', \{ class: 'ic play'/, 'the row keeps its own icon on the left');
  assert.doesNotMatch(js, /ic play[^\n]*animation/, 'no animation');
});

test('status words: In use beats everything calm; copies count down; every other window is Idle, whoever opened it; broken ones are red', () => {
  assert.equal(D.windowStatus({ inUse: true, status: 'busy' }, { now: NOW }).word, 'In use');
  assert.equal(D.windowStatus({ inUse: false, status: 'idle', lastAgentCallAt: null, owner: 'user' }, { now: NOW }).word, 'Idle', 'no "Yours": nothing tells apart who opened a window (Alex 2026-12-07)');
  assert.equal(D.windowStatus({ inUse: false, status: 'idle', lastAgentCallAt: 'x' }, { now: NOW }).word, 'Idle');
  const closing = D.windowStatus({ inUse: false, status: 'idle' }, { copy: { state: 'open', closesAt: new Date(NOW + 5.2 * 60000).toISOString() }, now: NOW });
  assert.deepEqual([closing.word, closing.tone], ['Closes in 6 min', 'idle']);
  assert.match(closing.tip, /closes by itself in 6 min/);
  assert.equal(D.windowStatus({ inUse: true }, { copy: { state: 'open', closesAt: null }, now: NOW }).word, 'In use');
  const broken = D.windowStatus({ inUse: false, status: 'quarantined' }, { now: NOW });
  assert.deepEqual([broken.word, broken.tone], ['Not answering', 'crit']);
  assert.equal(D.minutesLeft(new Date(NOW - 60000).toISOString(), NOW), 1, 'never "Closes in 0 min"');
  for (const s of [D.windowStatus({ inUse: true }, { now: NOW }), closing, broken]) assert.ok(s.tip, 'every status word has a tooltip');
});

test('machine levels (Alex 2026-12-07: "many of them overlap"; "for signed out thats a critical error so it should be red"): Fine, Fixing itself, Needs you, Critical or Offline; one top problem per machine with a short line and one button, the rest once it clears (list_devices has them all); when fine no counts', () => {
  const base = { enabled: true, state: 'connected', signIn: 'signed_in', roles: [] };
  const c0 = { studios: 0, copies: 0, rojo: 0, hub: false, now: NOW };
  const levelOf = (/** @type {*} */ m) => D.machineState(m, c0).level;
  const out = D.machineState({ ...base, signIn: 'signed_out', problems: [{ key: 'signedOut', since: null, text: 'Studio there is signed out.', cause: null, fix: 'recheckSignIn' }] }, { ...c0, studios: 1 });
  assert.equal(out.level, 'critical', 'signed out stops the machine working: red');
  assert.deepEqual(out.problems.map((p) => [p.key, p.line, p.button]), [['signedOut', 'Sign in to Studio there', 'recheckSignIn']]);
  const down = D.machineState({ ...base, state: 'down', downSince: new Date(Date.now() - 4 * 60000).toISOString() }, c0);
  assert.equal(down.level, 'offline');
  assert.equal(down.error.word, 'Not connected · 4 min');
  const timedOut = D.machineState({ ...base, state: 'down', downReason: 'Timed out', downSince: new Date(Date.now() - 4 * 60000).toISOString() }, c0);
  assert.deepEqual(timedOut.problems.map((p) => [p.level, p.line, 'tech' in p]), [['offline', 'Offline', false]], 'one problem while down; its short reason is list_devices\' (MACHINES_LINK_DOWN_WORDS)');
  // SIGN_IN_SIGNED_OUT_NEEDS_OPEN_STUDIO: a sign-out read from a Studio that has closed is a panel fact, never a level.
  const quiet = D.machineState({ ...base, signIn: 'notSignedIn' }, c0);
  assert.deepEqual([quiet.level, quiet.error, quiet.problems.length], ['fine', null, 0]);
  // machines.staleLinkRestart and a sleeping display: the gateway handles them, so grey Fixing itself.
  const updating = D.machineState({ ...base, linkRefresh: { card: 'Restarts after runs', word: 'Studio updated', rest: 'x', since: null, waitingFor: [] } }, { ...c0, studios: 1 });
  assert.deepEqual([updating.level, updating.error, updating.sub, updating.offline], ['fixing', null, 'Restarts after runs', false]);
  // DEVICES_UPDATES_WAIT_FOR_TESTS: its app updates by itself, so the same grey.
  const waits = D.machineState({ ...base, appUpdate: { card: 'Updates after playtests', version: '3.2.0', since: null, waitingFor: ['agent one in w:a'] } }, c0);
  assert.deepEqual([waits.level, waits.error, waits.sub, waits.problems.map((p) => [p.key, p.button])], ['fixing', null, 'Updates after playtests', [['appUpdate', null]]]);
  const asleep = D.machineState({ ...base, displayAsleep: { card: 'Display asleep', word: 'Display asleep', rest: 'Test copies go to other machines until it wakes.', since: null } }, c0);
  assert.deepEqual([asleep.level, asleep.problems.length, asleep.sub], ['fine', 0, ''], 'a sleeping display is never shown (Alex 2026-12-07: "remove the display sleep warning")');
  assert.equal(levelOf({ ...base, state: 'connecting' }), 'fixing', 'a first connect fixes itself');
  // Two problems: the panel's banner shows the first; the other shows once it clears.
  const two = D.machineState({ ...base, signIn: 'signed_out', problems: [{ key: 'signedOut', since: null, text: 'Studio there is signed out.', cause: null, fix: 'recheckSignIn' }], linkRefresh: { card: 'Restarts after runs', since: null, waitingFor: [] } }, c0);
  assert.deepEqual(two.problems.map((p) => p.level), ['critical', 'fixing']);
  // Worst first: an old plugin (amber) after Studio MCP off (red), whatever order the gateway sends them in.
  const mixed = D.machineProblems({ ...base, problems: [{ key: 'pluginOld', text: 'old', fix: null }, { key: 'mcpOff', text: 'off', fix: 'turnOnMcp' }] });
  assert.deepEqual(mixed.map((p) => [p.key, p.level]), [['mcpOff', 'critical'], ['pluginOld', 'needs']]);
  for (const p of [...two.problems, ...timedOut.problems, ...asleep.problems]) assert.ok(p.line.split(' ').length <= 6, `"${p.line}": six words at most`);
  // Map rows: red when the window doesn't work, amber when Alex must do something, grey when it fixes itself, nothing
  // extra when fine; each problem by its own key (ui.js PROBLEMS).
  assert.deepEqual(D.rowProblem(D.windowStatus({ pluginProblem: { text: 'old' } }, { now: NOW })), { key: 'pluginOld', level: 'needs' });
  assert.deepEqual(D.rowProblem(D.windowStatus({ status: 'quarantined' }, { now: NOW })), { key: 'notAnswering', level: 'critical' });
  assert.deepEqual(D.rowProblem(D.windowStatus({ status: 'quarantined', testCopy: true }, { now: NOW })), { key: 'copyNotAnswering', level: 'fixing' }, "a copy the gateway closes: grey");
  assert.deepEqual(D.rowProblem(D.windowStatus({ health: { reason: 'mcpDisconnected', text: 'x' } }, { now: NOW })), { key: 'mcpDisconnected', level: 'critical' });
  assert.deepEqual(D.rowProblem(D.restartingRow({ id: 'w:1', machine: 'w', name: 'A', error: 'gone' }).status), { key: 'didntReopen', level: 'critical' });
  assert.equal(D.rowLevel({ word: 'Sync needed', key: 'syncNeeded', tone: 'warn' }), 'needs');
  assert.equal(D.rowLevel({ word: 'Resumes after Play', key: 'resumesAfterPlay', tone: 'idle' }), 'fixing', 'a sync paused for Play comes back by itself');
  assert.equal(D.rowLevel({ word: 'Reconnecting', key: 'reconnecting', tone: 'idle' }), 'fixing');
  assert.equal(D.rowLevel({ word: 'Not syncing', tone: 'idle' }), 'fine');
  assert.equal(D.rowLevel({ word: 'In use', tone: 'use' }), 'fine');
  assert.equal(down.offline, true);
  assert.ok(!down.pairAgain);
  const rejected = D.machineState({ ...base, state: 'down', reach: { kind: 'device' }, reason: 'pairingRejected', reasonSince: new Date(Date.now() - 3 * 60000).toISOString() }, { studios: 0, copies: 0, rojo: 0, hub: false, now: NOW });
  assert.equal(rejected.error.word, 'Pair again');
  assert.deepEqual([rejected.level, rejected.problems[0].button], ['critical', 'pair'], 'a refused pairing stops the machine working, its button Pair again');
  assert.match(rejected.error.tip, /refused/i);
  assert.equal(rejected.offline, true);
  assert.equal(rejected.pairAgain, true);
  const missing = D.machineState({ ...base, state: 'down', reach: { kind: 'device' }, reason: 'pairingMissing', reasonSince: null }, { studios: 0, copies: 0, rojo: 0, hub: false, now: NOW });
  assert.equal(missing.error.word, 'Pair again');
  assert.match(missing.error.tip, /not paired/i);
  assert.equal(missing.offline, true);
  assert.equal(missing.pairAgain, true);
  const pairedOff = D.machineState({ ...base, state: 'down', reach: { kind: 'device' }, downSince: new Date(Date.now() - 5 * 60000).toISOString() }, { studios: 0, copies: 0, rojo: 0, hub: false, now: NOW });
  assert.equal(pairedOff.error.word, 'Not connected · 5 min', 'a code-paired machine without reason still reads Not connected');
  assert.ok(!pairedOff.pairAgain);
  assert.equal(D.machineState({ ...base, state: 'connecting' }, { studios: 0, copies: 0, rojo: 0, hub: false, now: NOW }).error, null, 'a first connect is not an error');
  // Alex 2026-12-06: no counts the card's own lists already show.
  assert.equal(D.machineState(base, { studios: 2, copies: 0, rojo: 2, hub: true, now: NOW }).sub, '');
  assert.equal(D.machineState({ ...base, roles: ['playtests'], testCopiesMax: 3 }, { studios: 1, copies: 2, rojo: 0, hub: false, now: NOW }).sub, '');
  // The Tasks box says "3 of 3" in its own header (Alex 2026-12-06), so the card's line never repeats it.
  assert.equal(D.machineState({ ...base, roles: ['playtests'], testCopiesMax: 3 }, { studios: 1, copies: 3, rojo: 0, hub: false, now: NOW }).sub, '');
  assert.equal(D.machineState({ ...base, roles: ['playtests'], testCopiesMax: null }, { studios: 1, copies: 2, rojo: 0, hub: false, now: NOW }).sub, '');
  assert.equal(D.machineState({ ...base, enabled: false }, { studios: 0, copies: 0, rojo: 0, hub: false, now: NOW }).sub, 'Off');
});

test('a prewarmed Studio sits under Tasks with its own name, not under Studio windows (Alex 2026-12-30: "label them so i know")', () => {
  const map = sampleMap();
  const home = { machine: 'win', name: null, place: null, project: null, kind: 'startPage', owner: 'startPage', noPlaceOpen: true, status: 'idle', inUse: false, rojo: [] };
  map.studios.push({ ...home, id: 'win:warm', prewarmed: true }, { ...home, id: 'win:own' });
  // The gateway groups windows with no place under no project.
  map.machines.find((m) => m.id === 'win').projects.push({ key: null, name: null, rojo: [], studios: ['win:warm', 'win:own'], testCopies: [] });
  const win = D.buildModel(map, NOW).columns[0];
  const rows = (/** @type {string} */ name) => win.groups.find((g) => g.name === name)?.rows ?? [];
  assert.deepEqual(rows('Tasks').map((r) => [r.id, r.name, r.from]), [['win:warm', 'Prewarmed Studio', 'Ready for the next test']]);
  assert.deepEqual(rows('Studio windows').map((r) => r.id).sort(), ['win:dig', 'win:harbor', 'win:own']);
  assert.equal(rows('Studio windows').find((r) => r.id === 'win:own').name, 'Studio Start Page', 'one a person opened is still a window');
  assert.match(win.groups.find((g) => g.name === 'Tasks').count, /^0 /, 'no test yet: not counted');
  assert.deepEqual(P.phoneRowLine(rows('Tasks')[0], 'Windows PC', D.rowLevel), { text: 'Ready for the next test' }, 'the same on a phone');
});

test('the model: hub first; each machine\'s Rojo projects, Studio windows and test copies as separate lists; a syncing project\'s wire runs to its window', () => {
  const m = D.buildModel(sampleMap(), NOW);
  assert.deepEqual(m.columns.map((c) => c.id), ['win', 'agent', 'igloo', 'mini'], 'the hub first, then the API order');
  const win = m.columns[0];
  assert.equal(win.hub, true);
  assert.equal(m.columns.filter((c) => c.hub).length, 1, 'the Hub badge only on the hub');
  // Separate lists (Alex, 2026-12-05): projects, then windows.
  assert.deepEqual(win.groups.map((g) => g.name), ['Rojo projects', 'Studio windows']);
  const [projects, windows] = win.groups.map((g) => g.rows);
  assert.deepEqual(projects.map((r) => [r.kind, r.id, r.status.word]), [['rojo', 'hollow-game', ''], ['rojo', 'diamond-dig', 'Idle']], 'a syncing one has its wire, no word; an idle project with its place open still shows, no wire');
  assert.deepEqual(windows.map((r) => [r.kind, r.id, r.status.word]), [['studio', 'win:harbor', 'In use'], ['studio', 'win:dig', 'Idle']]);
  assert.equal(projects[0].inlineHolder, false, 'the wire to its window is the curved one with the Syncing pill');
  assert.equal(projects[0].holder, 'win:harbor');
  assert.equal(projects[0].holderLabel, 'Windows PC · Hollow Game');
  assert.equal(win.state.sub, '');

  const mac = m.columns[1];
  assert.equal(mac.laptop, true);
  assert.equal(mac.state.sub, '', '2 of 3 copies: not full, nothing to say');
  // Every copy sits in the machine's one "Tasks" group, last, never
  // nested under its place, its second line just the game it was copied
  // from (Alex, 2026-12-04, 2026-12-05).
  assert.deepEqual(mac.groups.map((g) => g.name), ['Studio windows', 'Tasks'], 'no projects list where none is active');
  const [harborGroup, copiesGroup] = mac.groups;
  assert.deepEqual(harborGroup.rows.map((r) => [r.kind, r.name, r.status.word]), [['studio', 'Hollow Game', 'Idle']]);
  assert.deepEqual(copiesGroup.rows.map((r) => [r.kind, r.name, r.status.word, Boolean(r.nested), r.from]), [
    ['copy', 'Alley combat loop', 'In use', false, 'Hollow Game'],
    ['copy', 'Wave 3 check', 'Closes in 6 min', false, 'Prairie Fort'],
  ]);
  assert.ok(!JSON.stringify(m).includes('"Test copy"'), 'a copy is named by its purpose, never "Test copy"');

  assert.equal(m.columns[2].state.error.word, 'Signed out');
  assert.match(m.columns[3].state.error.word, /^Not connected · /);
  assert.deepEqual(m.syncs, [{ project: 'hollow-game', from: 'hollow-game', to: 'win:harbor', host: 'win', link: 'connected' }], 'one exclusive wire, none for the idle project');
});

test('the model: every project running Rojo shows on the map (Alex); stopped ones are left off Devices, no count (the user 2026-12-15: "remove 12 more projects")', () => {
  const map = sampleMap();
  map.rojo.push({ project: 'lobby-ui', name: 'lobby-ui', host: 'win', port: 34874, state: 'stopped', holder: null, also: [], syncing: null, placeIds: [999] });
  map.rojo.push({ project: 'shop-ui', name: 'shop-ui', host: 'win', port: 34875, state: 'running', holder: null, also: [], syncing: null, placeIds: [998] });
  const win = D.buildModel(map, NOW).columns[0];
  assert.deepEqual(win.groups[0].rows.map((r) => r.id), ['hollow-game', 'diamond-dig', 'shop-ui'], 'every running Rojo project shows on the map, syncing first');
  assert.ok(!JSON.stringify(win).includes('lobby-ui'), 'the stopped one is nowhere in its column (the Projects page starts it)');
  assert.equal(win.state.sub, '', 'no "N more projects" line');
  assert.equal('hidden' in win, false);
  const src = fs.readFileSync(new URL('../dashboard/views/devices.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /more \$\{hidden|stopped \$\{c\.hidden/, 'no header count, no side-panel fold');

  // A Rojo server that failed needs Alex: drawn even when not running.
  map.rojo.find((r) => r.project === 'lobby-ui').state = 'error';
  assert.ok(D.buildModel(map, NOW).columns[0].groups[0].rows.some((r) => r.id === 'lobby-ui'), 'a failed one shows');
});

test('the model: a Rojo project hosted on the Mac sits in the Mac\'s column with the same row, wire and status; clicking it opens its picker', () => {
  const map = sampleMap();
  map.machines[0].roles = ['playtests', 'rojoHost'];
  map.rojo.push({ project: 'harbor-mac-1a2b', name: 'hollow-game', host: 'agent', port: 34880, state: 'running', holder: { studioId: 'agent:harbor' }, also: [], syncing: { target_studio_id: 'agent:harbor', machine: 'agent', name: 'Hollow Game', userStudio: true }, placeIds: [4417301] });
  const m = D.buildModel(map, NOW);
  const mac = m.columns.find((c) => c.id === 'agent');
  assert.deepEqual(mac.groups.map((g) => [g.name, g.rows.map((r) => r.id)]), [['Rojo projects', ['harbor-mac-1a2b']], ['Studio windows', ['agent:harbor']], ['Tasks', ['agent:alley', 'agent:wave3']]], 'in its host\'s column, its own list');
  const row = mac.groups[0].rows[0];
  const harbor = mac.groups[1];
  assert.equal(row.port, 34880);
  assert.equal(row.holder, 'agent:harbor');
  assert.equal(row.holderLabel, "Alex's MacBook · Hollow Game");
  assert.deepEqual(D.rowTarget(row), { kind: 'project', id: 'harbor-mac-1a2b' }, 'a click opens that project\'s picker');
  assert.deepEqual(D.rowTarget(harbor.rows[0]), { kind: 'studio', id: 'agent:harbor' }, 'a window row opens its basics');
  assert.ok(m.syncs.some((s) => s.host === 'agent' && s.from === 'harbor-mac-1a2b' && s.to === 'agent:harbor'), 'the Syncing wire');
  assert.ok(!m.columns[0].groups.flatMap((g) => g.rows).some((r) => r.id === 'harbor-mac-1a2b'), 'never in the hub\'s column');
  // A stopped one on the Mac is left off Devices, as on the hub.
  map.rojo.at(-1).state = 'stopped'; map.rojo.at(-1).holder = null; map.rojo.at(-1).syncing = null;
  const rowsOf = (mm) => mm.columns.find((c) => c.id === 'agent').groups.flatMap((g) => g.rows);
  assert.ok(!rowsOf(D.buildModel(map, NOW)).some((r) => r.kind === 'rojo' && r.id === 'harbor-mac-1a2b'));
  // Its folder gone (QA 2026-12-06: ui-lab-sync): off the map, nothing to sync.
  map.rojo.at(-1).missing = true;
  assert.ok(!rowsOf(D.buildModel(map, NOW)).some((r) => r.kind === 'rojo' && r.id === 'harbor-mac-1a2b'));
});

test('the side panel: "Host a Rojo project here" only on the hub\'s dashboard; a button where the machine may host, else a quiet disabled row saying where to allow it', () => {
  const map = sampleMap();
  map.machines[0].roles = ['playtests', 'rojoHost'];
  const m = D.buildModel(map, NOW);
  const col = (/** @type {string} */ id) => m.columns.find((c) => c.id === id);
  assert.deepEqual(D.hostAction(col('agent'), { hub: true }), { enabled: true, href: '#/host-rojo/agent' });
  assert.deepEqual(D.hostAction(col('win'), { hub: true }), { enabled: true, href: '#/host-rojo/win' });
  const igloo = D.hostAction(col('igloo'), { hub: true });
  assert.equal(igloo.enabled, false);
  assert.match(igloo.tip, /^Allow it in Settings › Kim's PC › /);
  for (const id of ['agent', 'win', 'igloo']) assert.equal(D.hostAction(col(id), { hub: false }), null, 'a paired device never sees it');
});

test('the Host dialog posts {machine, projectPath, start} and shows one line: Added, a refusal to fix, or a plain Not available (the gateway\'s mode never shows)', async () => {
  /** @type {*[]} */
  const sent = [];
  const ok = await H.addProject({ machine: 'agent', projectPath: '  /Users/alex/Games/harbor/default.project.json ', post: async (path, body) => { sent.push([path, body]); return { project: { name: 'hollow-game', projectPath: body.projectPath } }; } });
  assert.deepEqual(sent, [['/rojo/projects', { machine: 'agent', projectPath: '/Users/alex/Games/harbor/default.project.json', start: true }]]);
  assert.deepEqual(H.resultLine(ok), { text: 'Added', name: 'hollow-game', tip: '/Users/alex/Games/harbor/default.project.json', tone: 'done' });
  const fail = (status, error) => async () => { throw Object.assign(new Error(error), { status, body: { error } }); };
  const bad = H.resultLine(await H.addProject({ machine: 'agent', projectPath: '/x/none.project.json', post: fail(400, "There is no project file at /x/none.project.json on 'agent'.") }));
  assert.deepEqual([bad.tone, bad.text], ['bad', "There is no project file at /x/none.project.json on 'agent'."]);
  const watching = H.resultLine(await H.addProject({ machine: 'agent', projectPath: '/x/a.project.json', post: fail(409, 'Refused ... (tools.GATEWAY_MODE)') }));
  assert.deepEqual([watching.tone, watching.text, watching.tip], ['calm', 'Not available', null], 'no red, and the mode is never shown');
});

test("a Studio window's panel (Alex): state, PID, uptime, machine, place and its id, the Rojo project it syncs; a copy adds where it came from and its file", () => {
  const map = sampleMap();
  map.testCopies[0] = { ...map.testCopies[0], pid: 1001, file: '/Users/tester/.rag/places/orchard-copy.rbxl', openedAt: new Date(NOW - 12 * 60000).toISOString() };
  const model = D.buildModel(map, NOW);
  for (const r of model.columns.flatMap((c) => c.groups.flatMap((g) => g.rows)).filter((x) => x.kind !== 'rojo')) {
    assert.deepEqual(D.rowTarget(r), { kind: 'studio', id: r.id }, `${r.id}: every window and copy row opens its panel`);
  }
  const kv = (/** @type {*} */ f) => Object.fromEntries(f.facts.map((/** @type {*} */ x) => [x.k, x.sub ? `${x.v} ${x.sub}` : x.v]));

  const harbor = D.studioFacts(map, 'win:harbor', { now: NOW, proc: { pid: 18244, age: 2 * 3600 + 14 * 60, at: NOW } });
  assert.equal(harbor?.copy, false);
  assert.equal(harbor?.title, 'Hollow Game');
  assert.deepEqual(kv(harbor), { State: 'In use', PID: '18244', Up: '2 h 14 min', Machine: 'Windows PC', Place: 'Hollow Game 4417301', Rojo: 'Syncing hollow-game' });
  assert.equal(kv(D.studioFacts(map, 'win:harbor', { now: NOW + 3 * 60000, proc: { pid: 18244, age: 60, at: NOW } })).Up, '4 min', 'the uptime ticks on from when it was read');

  const copyRow = model.columns.find((c) => c.id === 'agent')?.groups.flatMap((g) => g.rows).find((r) => r.id === 'agent:wave3');
  assert.equal(copyRow?.from, 'Prairie Fort', 'the row says just the game (Alex)');
  const wave = D.studioFacts(map, 'agent:wave3', { now: NOW, proc: null, from: copyRow?.fromWhere });
  assert.equal(wave?.copy, true);
  assert.equal(wave?.title, 'Wave 3 check', "a copy's title is its purpose");
  assert.deepEqual(kv(wave), { State: 'Closes in 6 min', From: "Prairie Fort · Kim's PC", PID: '1001', Up: '12 min', Machine: "Alex's MacBook", Place: 'Prairie Fort 6630003', File: '/Users/tester/.rag/places/orchard-copy.rbxl' },
    "while the process loads, the copy's own record gives its PID and when it opened");

  const lost = D.studioFacts(map, 'agent:harbor', { now: NOW, proc: { problem: "no Studio process on 'agent' matches it", at: NOW } });
  const pid = lost?.facts.find((x) => x.k === 'PID');
  assert.deepEqual([pid?.v, pid?.tip], ['Not found', "no Studio process on 'agent' matches it"], 'a process it cannot find says so, the reason on hover');
  assert.equal(kv(lost).State, 'Idle');
  assert.equal(D.studioFacts(map, 'win:gone', { now: NOW }), null, 'a closed window has no panel');

  assert.deepEqual([40, 12 * 60, 2 * 3600, 2 * 3600 + 14 * 60, 3 * 86400 + 4 * 3600, null].map(D.uptimeText), ['40 s', '12 min', '2 h', '2 h 14 min', '3 d 4 h', null]);
});

test('one run over two copies on two machines (the user 2026-12-08: "why is this duped"): each row says "Part N of 2" after its game, the panel lists the other', () => {
  const map = sampleMap();
  const alley = map.testCopies.find((c) => c.target === 'agent:alley');
  Object.assign(alley, { run: 'run_1', runPart: { index: 1, of: 2 } });
  map.studios.push({ id: 'win:alley2', machine: 'win', name: 'Alley combat loop', status: 'connected', inUse: false, testCopy: true });
  map.testCopies.push({ target: 'win:alley2', machine: 'win', purpose: 'Alley combat loop', state: 'open', placeId: '4417301', run: 'run_1', runPart: { index: 2, of: 2 } });
  map.machines.find((m) => m.id === 'win').projects[0].testCopies.push({ target: 'win:alley2', purpose: 'Alley combat loop', state: 'open' });
  const rows = D.buildModel(map, NOW).columns.flatMap((c) => c.groups.flatMap((g) => g.rows)).filter((r) => r.kind === 'copy');
  const one = rows.find((r) => r.target === 'agent:alley');
  const two = rows.find((r) => r.target === 'win:alley2');
  assert.equal(one.from, 'Hollow Game · Part 1 of 2');
  assert.equal(two.from, 'Hollow Game · Part 2 of 2');
  assert.equal(rows.find((r) => r.target === 'agent:wave3').from.includes('Part'), false, 'a copy alone in no run: its game only');
  assert.equal(D.runPartText({ runPart: { index: 1, of: 1 } }), null, 'a run with one copy left says nothing');
  const src = fs.readFileSync(new URL('../dashboard/views/devices.js', import.meta.url), 'utf-8');
  assert.match(src, /runPart \? \{ kind: 'run', text: runPart, label: 'Run' \}/, 'the panel says which part');
  assert.match(src, /h\('h3', null, 'Same run'\)/, "and lists the run's other copies");
});

test("the dashboard has no /api/studio-process: a window's PID is list_roblox_studios' (studios-identification) and close_studio's own (the user 2026-12-15: \"remove technical stuff\")", async (t) => {
  const clock = new FakeClock(NOW);
  const host = new FakePlaceHost({ machine: 'win', clock });
  host.addProcess({ pid: 18244, placeId: HARBOR.id, title: 'Hollow Game - Roblox Studio' }, 8000);
  const place = { placeId: HARBOR.id, universeId: 7, creatorId: 9, creatorType: 'Group', name: 'Hollow Game' };
  const m = await startGateway([mockMachine('win', { MOCK_STUDIOS: '[{"id":"harbor","name":"Hollow Game"}]', MOCK_PLACES: JSON.stringify({ harbor: place }) })], { deps: { placeHost: () => host } });
  t.after(() => m.close());
  await m.call('list_roblox_studios', {});
  assert.notEqual((await m.api('GET', '/studio-process?id=win:harbor')).status, 200, 'the route is gone');
});

// ------------------------------------------------------------ the API fields, from a real gateway

/** @type {Awaited<ReturnType<typeof startGateway>>} */
let g;
before(async () => {
  const root = fs.mkdtempSync(path.join(tmpDir(), 'repo-'));
  const file = path.join(root, 'default.project.json');
  fs.writeFileSync(file, JSON.stringify({ name: 'hollow-game', servePlaceIds: [HARBOR.id], tree: { $className: 'DataModel' } }));
  const place = { placeId: HARBOR.id, universeId: 7, creatorId: 9, creatorType: 'Group', name: 'Hollow Game' };
  g = await startGateway([
    mockMachine('win', { MOCK_STUDIOS: '[{"id":"harbor","name":"Hollow Game"}]', MOCK_PLACES: JSON.stringify({ harbor: place }), MOCK_ROJO: '1' }, { label: 'Windows PC' }),
    appMachine('agent', { MOCK_STUDIOS: '[{"id":"harbor","name":"Hollow Game"}]', MOCK_PLACES: JSON.stringify({ harbor: place }) }, { label: "Alex's MacBook" }),
    appMachine('build', { MOCK_STUDIOS: '[]' }, { label: 'Build PC', os: 'windows' }),
  ], {
    mode: 'full',
    values: [{ rule: 'machines.mode', scope: 'machine', target: 'agent', value: 'both' }, { rule: 'testCopies.maxPerMachine', scope: 'machine', target: 'agent', value: 3 }],
  });
  const added = await g.api('POST', '/rojo/projects', { projectPath: file, start: true });
  assert.equal(added.status, 201, added.text);
  await g.call('list_roblox_studios', {});
});
after(async () => { await g?.close(); });

test('/api/devices-map gives the Devices view what it reads: how machines are reached (through their app), copy limits, agent calls and the projects\' places', async () => {
  await g.call('execute_luau', { target_studio_id: 'win:harbor', datamodel_type: 'Edit', code: 'return 1', intent: 'Check the spawn' });
  const { status, body } = await g.api('GET', '/devices-map');
  assert.equal(status, 200);
  const by = Object.fromEntries(body.machines.map((m) => [m.id, m]));
  assert.deepEqual(by.win.reach, { kind: 'thisPC' });
  for (const id of ['agent', 'build']) {
    assert.equal(by[id].reach.kind, 'device', `${id} is reached through its app`);
    assert.equal(by[id].reach.port, g.gw.devices.listening.port, "the line label's port: the hub's device port its app connects to");
  }
  assert.ok(!JSON.stringify(body).includes(g.gw.adminToken()), 'never a token');
  assert.equal(by.agent.testCopiesMax, 3);
  assert.equal(by.build.testCopiesMax, 3, 'every machine has a limit: Test copies at once, 3 unless set (one cap since 2026-12-07)');
  assert.equal('scriptedCopies' in by.agent, false, 'no second cap');
  assert.equal(by.win.downSince, null);
  const harbor = body.studios.find((s) => s.id === 'win:harbor');
  assert.ok(harbor.lastAgentCallAt, 'an agent\'s call is recorded');
  assert.equal(body.studios.find((s) => s.id === 'agent:harbor').lastAgentCallAt, null, 'the gateway\'s own place probe is not an agent');
  const rojo = body.rojo.find((r) => r.name === 'hollow-game');
  assert.deepEqual(rojo.placeIds, [HARBOR.id]);

  // The view's model over the real answer: the project groups with the hub's Hollow Game.
  const model = D.buildModel(body);
  const win = model.columns.find((c) => c.id === 'win');
  assert.deepEqual(win.groups.map((x) => [x.name, x.rows.map((r) => r.kind)]), [['Rojo projects', ['rojo']], ['Studio windows', ['studio']]]);
  assert.equal(model.columns.find((c) => c.id === 'agent').testCopiesMax ?? model.columns.find((c) => c.id === 'agent').machine.testCopiesMax, 3, 'the copy limit reaches the view (its header speaks only when full)');
});

test('the project picker: a move through the API puts the one wire on the new window; a refused move answers a message the panel shows', async () => {
  const id = (await g.api('GET', '/rojo/projects')).body.projects[0].id;
  const moved = await g.api('POST', `/rojo/projects/${id}/sync`, { action: 'move', target_studio_id: 'win:harbor' });
  assert.equal(moved.status, 200, moved.text);
  const model = D.buildModel((await g.api('GET', '/devices-map')).body);
  assert.deepEqual(model.syncs.map((s) => s.to), ['win:harbor']);
  const row = model.columns[0].groups.flatMap((x) => x.rows).find((r) => r.kind === 'rojo');
  assert.equal(row.holder, 'win:harbor');

  const refused = await g.api('POST', `/rojo/projects/${id}/sync`, { action: 'move', target_studio_id: 'agent:harbor' });
  // The tunnel through its app reaches it, but its mock Studio has no gateway plugin: the move fails with a line.
  assert.equal(refused.status, 400, refused.text);
  assert.ok(typeof refused.body.error === 'string' && refused.body.error.length > 0, 'the message the panel shows');
  const none = await g.api('POST', `/rojo/projects/${id}/sync`, { action: 'none' });
  assert.equal(none.status, 200, none.text);
  assert.deepEqual(D.buildModel((await g.api('GET', '/devices-map')).body).syncs, [], 'no wire when idle');
});

test('watching only (observe mode): the dashboard may not move a Rojo sync or send uploads to Roblox either', async () => {
  const router = g.gw.router;
  assert.ok(router, 'the gateway exposes its router');
  const was = router.mode;
  router.mode = 'observe';
  try {
    const id = (await g.api('GET', '/rojo/projects')).body.projects[0].id;
    const move = await g.api('POST', `/rojo/projects/${id}/sync`, { action: 'move', target_studio_id: 'win:harbor' });
    assert.equal(move.status, 409, move.text);
    assert.match(move.body.error, /GATEWAY_MODE/);
    const approve = await g.api('POST', '/uploads/requests/nope/approve', {});
    assert.equal(approve.status, 409, approve.text);
    const start = await g.api('POST', `/rojo/projects/${id}/start`, {});
    assert.equal(start.status, 409, start.text);
  } finally {
    router.mode = was;
  }
});

test('a project hosted on another machine, end to end: added through the API, served there by its app, drawn in its column, its picker lists every machine\'s windows; observe mode refuses the add (409) and the dialog says only Not available', async (t) => {
  // The app hosting it runs here, so its machine is this PC's OS and its project file a real one in a temp folder.
  const hereOs = process.platform === 'win32' ? 'windows' : 'mac';
  const appDir = tmpDir();
  const HARBOR_FILE = path.join(appDir, 'Games', 'hollow-game', 'default.project.json');
  fs.mkdirSync(path.dirname(HARBOR_FILE), { recursive: true });
  fs.writeFileSync(HARBOR_FILE, JSON.stringify({ name: 'hollow-game', servePlaceIds: [HARBOR.id], tree: { $className: 'DataModel' } }));
  const served = new FakeRojoProcesses({ firstPid: 7000 });
  const rojoHost = createRojoHost({ dataDir: appDir, processes: served.adapter(), rojoCommand: 'rojo-fake', home: appDir, reveal: async () => {} });
  const place = { placeId: HARBOR.id, universeId: 7, creatorId: 9, creatorType: 'Group', name: 'Hollow Game' };
  const m = await startGateway([
    mockMachine('win', { MOCK_STUDIOS: '[{"id":"harbor","name":"Hollow Game"}]', MOCK_PLACES: JSON.stringify({ harbor: place }), MOCK_ROJO: '1' }, { label: 'Windows PC' }),
    appMachine('agent', { MOCK_STUDIOS: '[{"id":"harbor","name":"Hollow Game"}]', MOCK_PLACES: JSON.stringify({ harbor: place }), MOCK_ROJO: '1' }, { label: "Alex's MacBook", os: hereOs, rojoHost }),
    appMachine('igloo', { MOCK_STUDIOS: '[{"id":"pc","name":"Hollow Game"}]', MOCK_PLACES: JSON.stringify({ pc: place }) }, { label: "Kim's PC", os: 'windows' }),
  ], {
    mode: 'full',
    values: [{ rule: 'rojo.mayHost', scope: 'machine', target: 'agent', value: 'yes' }],
  });
  t.after(() => m.close());
  await m.call('list_roblox_studios', {});

  const added = await m.api('POST', '/rojo/projects', H.hostBody('agent', HARBOR_FILE));
  assert.equal(added.status, 201, added.text);
  const id = added.body.project.id;
  assert.equal(added.body.project.machine, 'agent');
  await waitFor(() => [...served.procs.values()].some((p) => p.alive && p.port === added.body.project.port), 10000, 'its app to serve it');

  const moved = await m.api('POST', `/rojo/projects/${id}/sync`, { action: 'move', target_studio_id: 'agent:harbor' });
  assert.equal(moved.status, 200, moved.text);
  const map = (await m.api('GET', '/devices-map')).body;
  const roles = Object.fromEntries(map.machines.map((x) => [x.id, x.roles]));
  assert.ok(roles.agent.includes('rojoHost') && roles.win.includes('rojoHost') && !roles.igloo.includes('rojoHost'));
  const model = D.buildModel(map);
  const row = model.columns.find((c) => c.id === 'agent').groups.flatMap((g) => g.rows).find((r) => r.kind === 'rojo');
  assert.equal(row?.id, id, "the project in its host's column");
  assert.deepEqual(D.rowTarget(row), { kind: 'project', id });
  assert.deepEqual(model.syncs.map((s) => [s.host, s.to]), [['agent', 'agent:harbor']]);
  assert.equal(D.hostAction(model.columns.find((c) => c.id === 'agent'), { hub: true })?.enabled, true);
  assert.equal(D.hostAction(model.columns.find((c) => c.id === 'igloo'), { hub: true })?.enabled, false);

  // The picker: windows on every machine; the one that can't reach it says why.
  const picker = (await m.api('GET', `/rojo/projects/${id}/windows`)).body;
  assert.equal(picker.project.machine, 'agent', 'the picker names the host');
  const w = Object.fromEntries(picker.windows.map((x) => [x.target_studio_id, x]));
  assert.equal(w['agent:harbor'].holds, true);
  assert.equal(w['igloo:pc'].allowed, false);
  assert.ok(w['igloo:pc'].why, 'a refused window says why (on hover)');

  // Observe mode: the add is refused, here and on the hub when it would start a server.
  m.gw.router.mode = 'observe';
  const viaApi = async (/** @type {string} */ path, /** @type {*} */ body) => {
    const r = await m.api('POST', path, body);
    if (r.status >= 400) throw Object.assign(new Error(r.body?.error ?? r.text), { status: r.status, body: r.body });
    return r.body;
  };
  const out = await H.addProject({ machine: 'agent', projectPath: path.join(appDir, 'Games', 'other', 'default.project.json'), post: viaApi });
  assert.deepEqual([out.ok, /** @type {*} */ (out).status], [false, 409]);
  assert.equal(H.resultLine(out).text, 'Not available');
  const hub = await m.api('POST', '/rojo/projects', H.hostBody('win', 'C:/nowhere/default.project.json'));
  assert.equal(hub.status, 409, 'starting a server on the hub is refused too');
  assert.equal((await m.api('POST', '/rojo/projects', { projectPath: 'C:/nowhere/x.txt' })).status, 400, 'adding without starting still answers for itself');
});

test('Close (POST /api/studios/close): a playtest says so plainly; a failure shows the route\'s error without its "(fixed in code" tail', () => {
  const err = (/** @type {number} */ status, /** @type {*} */ body) => Object.assign(new Error(body.error ?? 'x'), { status, body });
  assert.equal(D.closeErrorText(err(409, { ok: false, reason: 'playtest_running', error: 'refused: a playtest is running (fixed in code: STUDIO_CLOSE_NOT_DURING_PLAYTEST)' })), 'A playtest is running in this window');
  assert.equal(D.closeErrorText(err(500, { ok: false, status: 'failed', error: "No Studio process on 'agent' matches it (fixed in code: closer.js)" })), "No Studio process on 'agent' matches it");
  assert.equal(D.closeErrorText(err(400, { error: 'bad target' })), 'bad target');
  assert.equal(D.closeErrorText({}), 'It could not be closed');
  // The confirm names the exact window from the 409's window (rebuild worker, cef8ac0).
  assert.equal(D.closeAskText('Jungle Base', { target_studio_id: 'agent:6553', name: 'Jungle Base', machine: 'agent', machineLabel: "Alex's MacBook", place: { id: 100000000000002, name: 'Jungle Base' }, pid: 6553, age: 60, openedAt: null }), "Close 'Jungle Base' on Alex's MacBook?", 'never its pid (the user 2026-12-15: "remove technical stuff")');
  assert.equal(D.closeAskText('Hollow Game', { name: null, machineLabel: 'Windows PC' }), "Close 'Hollow Game' on Windows PC?");
  assert.equal(D.closeAskText('Hollow Game', null), "Close 'Hollow Game'?");
});

test("a window panel's buttons (Alex): Save, Publish, Restart, Close; Alex's own windows confirm first, copies do not; each says why it can't run", () => {
  const map = sampleMap();
  const by = (a) => Object.fromEntries(a.actions.map((x) => [x.key, [x.off, x.confirm]]));
  const harbor = D.windowActions(map, 'win:harbor', { control: true, mayPublish: true, now: NOW, publish: { off: null } });
  assert.equal(harbor?.name, 'Hollow Game');
  assert.deepEqual(by(harbor), { save: [null, false], publish: [null, true], restart: [null, true], stop: [null, true] }, 'his own window: Publish, Close and Restart confirm');
  assert.deepEqual(harbor.actions.map((x) => x.label), ['Save', 'Publish', 'Restart', 'Close'], 'Close is the rebuild\'s close route (POST /api/studios/close)');
  assert.equal(by(D.windowActions(map, 'win:harbor', { control: true, mayPublish: true, now: NOW })).publish[0], 'Checking the upload key…', 'while the server is asked');
  const noScope = 'The key needs universe-places Write: add it at create.roblox.com › Open Cloud › API Keys';
  assert.equal(by(D.windowActions(map, 'win:harbor', { control: true, mayPublish: true, now: NOW, publish: { off: noScope } })).publish[0], noScope, "the server's reason, as is");
  // e6c694b: Restart off only when the gateway can't tell which place to reopen; null when it works.
  const unknown = "The gateway doesn't know which place this window has open: close it in Studio and open it again there";
  assert.equal(by(D.windowActions(map, 'win:harbor', { control: true, mayPublish: true, now: NOW, publish: { off: null }, restart: { off: unknown } })).restart[0], unknown);
  assert.equal(by(D.windowActions(map, 'win:harbor', { control: true, mayPublish: true, now: NOW, publish: { off: null }, restart: { off: null } })).restart[0], null);
  // QA 2026-12-06: Restart shows once. The header drops it when the issue banner offers it as the fix, or when it can't run.
  const keys = (a) => a.map((x) => x.key);
  assert.deepEqual(keys(D.headerActions(harbor.actions, {})), ['save', 'publish', 'restart', 'stop']);
  assert.deepEqual(keys(D.headerActions(harbor.actions, { issueFix: 'restart' })), ['save', 'publish', 'stop'], 'an old plugin: Restart only in the banner');
  assert.deepEqual(keys(D.headerActions(harbor.actions, { issueFix: null, restartOff: unknown })), ['save', 'publish', 'stop']);
  assert.deepEqual(keys(D.headerActions(harbor.actions, { issueFix: 'turnOnMcp' })), ['save', 'publish', 'restart', 'stop'], 'another fix keeps the row whole');
  const copy = D.windowActions(map, 'agent:wave3', { control: true, mayPublish: true, now: NOW });
  assert.equal(copy?.copy, true);
  assert.equal(copy?.name, 'Wave 3 check');
  assert.deepEqual(by(copy), { save: [null, false], restart: [null, false], stop: [null, false] }, 'a copy the gateway opened goes at once, and is never published');

  const refused = D.windowActions(map, 'win:harbor', { control: false, mayPublish: false, now: NOW });
  assert.match(String(refused?.off), /^This device can’t control Studio windows on other machines\. The hub can allow it in Settings\.$/);
  assert.ok(refused?.actions.every((x) => x.off), 'every button is off, and the panel says why');
  const own = D.windowActions({ ...map, you: { device: 'win' } }, 'win:harbor', { control: false, mayPublish: false, now: NOW, publish: { off: null } });
  assert.deepEqual([own?.off, own?.actions.find((x) => x.key === 'stop')?.off], [null, null], 'a device always closes windows on its own machine');
  assert.equal(own?.actions.find((x) => x.key === 'publish')?.off, 'This device can’t publish games');
  const down = sampleMap();
  down.machines.find((m) => m.id === 'win').state = 'down';
  assert.equal(D.windowActions(down, 'win:harbor', { control: true, mayPublish: true, now: NOW })?.actions[0].off, 'Windows PC is not connected');
  const stuck = sampleMap();
  stuck.studios.find((s) => s.id === 'win:harbor').status = 'unresponsive';
  assert.deepEqual(by(D.windowActions(stuck, 'win:harbor', { control: true, mayPublish: true, now: NOW, publish: { off: null } })), { save: ['Studio is not answering', false], publish: ['Studio is not answering', true], restart: [null, true], stop: [null, true] }, 'a stuck Studio can still be stopped or restarted, not saved or published');
  const playing = sampleMap();
  playing.studios.find((s) => s.id === 'win:harbor').heldBy = { label: 'tester', state: 'playing' };
  assert.equal(D.windowActions(playing, 'win:harbor', { control: true, mayPublish: true, now: NOW })?.actions[2].off, 'A playtest is running: stop it first');
  assert.equal(D.windowActions(playing, 'win:harbor', { control: true, mayPublish: true, now: NOW, publish: { off: null } })?.actions[1].off, 'A playtest is running: stop it first', 'Publish too');
  const opening = sampleMap();
  opening.testCopies[0].state = 'starting';
  assert.deepEqual(D.windowActions(opening, 'agent:wave3', { control: true, mayPublish: true, now: NOW })?.actions, [], 'a copy still opening has no buttons yet');
  const watching = sampleMap();
  watching.gateway.mode = 'observe';
  assert.equal(D.windowActions(watching, 'win:harbor', { control: true, mayPublish: true, now: NOW })?.actions[0].off, 'The gateway is only watching for now');
  assert.equal(D.windowActions(map, 'win:gone', { control: true, mayPublish: true, now: NOW }), null);
});

test("a run_playtest copy: titled with the agent's words, its second line the game, never the copy's file name (Alex, 2026-12-05)", () => {
  const map = sampleMap();
  const FILE = 'jungle-base-20261205-102028.v3.rbxl';
  const place = { id: 7700001, universeId: 9, name: FILE };
  const agent = map.machines.find((m) => m.id === 'agent');
  agent.projects.push({ key: '7700001', name: null, rojo: [], studios: [], testCopies: [{ target: 'agent:jb', purpose: 'Check the branch round flow', state: 'open' }] });
  map.studios.push({ id: 'agent:jb', machine: 'agent', name: FILE, place, project: '7700001', kind: 'testCopy', purpose: 'Check the branch round flow', status: 'idle', inUse: false, heldBy: null, rojo: [], openedAt: null, lastCallAt: null, lastAgentCallAt: null });
  map.testCopies.push({ target: 'agent:jb', machine: 'agent', purpose: 'Check the branch round flow', state: 'open', placeId: '7700001', project: 'Jungle Base', closesAt: new Date(NOW + 5 * 60000).toISOString() });
  const row = D.buildModel(map, NOW).columns.find((c) => c.id === 'agent')?.groups.flatMap((g) => g.rows).find((r) => r.id === 'agent:jb');
  assert.equal(row?.name, 'Check the branch round flow');
  assert.equal(row?.from, 'Jungle Base');
  assert.ok(!String(row?.fromWhere).includes('.rbxl'), row?.fromWhere);
  // Without a project name on its record, the game still never reads as the copy's own file.
  map.testCopies.at(-1).project = null;
  const bare = D.buildModel(map, NOW).columns.find((c) => c.id === 'agent')?.groups.flatMap((g) => g.rows).find((r) => r.id === 'agent:jb');
  assert.ok(!String(bare?.from).includes('.rbxl'), bare?.from);
});

test('a connected copy with no purpose never reads "Unidentified Studio (test copy)": "Test copy" + its game, from 99b7977\'s per-copy placeId/project (Alex, 2026-12-06)', () => {
  const map = sampleMap();
  const FILE = 'jungle-base-20261206-010203.v3.rbxl';
  const agent = map.machines.find((m) => m.id === 'agent');
  // Three copies on the Mac: the agents' name for each is "Unidentified Studio (test copy)", their place the copy's file.
  for (const n of [1, 2, 3]) {
    const id = `agent:jb${n}`;
    agent.projects.push({ key: '7700001', name: null, rojo: [], studios: [], testCopies: [{ target: id, purpose: null, state: 'open', file: `/x/${FILE}`, placeId: '7700001', project: '7700001' }] });
    map.studios.push({ id, machine: 'agent', name: 'Unidentified Studio (test copy)', place: { id: 7700001, universeId: 9, name: FILE }, project: '7700001', kind: 'testCopy', purpose: null, status: 'idle', inUse: false, heldBy: null, rojo: [], openedAt: null, lastCallAt: null, lastAgentCallAt: null });
    map.testCopies.push({ target: id, machine: 'agent', purpose: null, state: 'open', file: `/x/${FILE}`, placeId: '7700001', project: '7700001', closesAt: null });
  }
  // Alex's own Jungle Base window on the hub names the game.
  map.studios.push({ id: 'win:jb', machine: 'win', name: 'Jungle Base', place: { id: 7700001, universeId: 9, name: 'Jungle Base' }, project: '7700001', kind: 'user', status: 'idle', inUse: false, heldBy: null, rojo: [], openedAt: null, lastCallAt: null, lastAgentCallAt: null });
  const rows = D.buildModel(map, NOW).columns.find((c) => c.id === 'agent')?.groups.flatMap((g) => g.rows).filter((r) => r.kind === 'copy' && /^agent:jb/.test(r.id)) ?? [];
  assert.equal(rows.length, 3);
  for (const r of rows) {
    assert.equal(r.name, 'Test copy');
    assert.equal(r.from, 'Jungle Base');
  }
  const facts = D.studioFacts(map, 'agent:jb1', { now: NOW });
  assert.equal(facts?.title, 'Jungle Base test copy');
  assert.equal(D.windowActions(map, 'agent:jb1', { control: true, mayPublish: true, now: NOW })?.name, 'Jungle Base test copy');
  assert.equal(D.studioName({ target_studio_id: 'agent:jb2', name: 'Unidentified Studio (test copy)', kind: 'testCopy' }, map.studios.find((s) => s.id === 'agent:jb2'), map), 'Jungle Base test copy');
  // With no window of the game anywhere: still never "Unidentified".
  map.studios = map.studios.filter((s) => s.id !== 'win:jb');
  assert.equal(D.studioFacts(map, 'agent:jb1', { now: NOW })?.title, 'Test copy');
  assert.equal(D.studioName({ target_studio_id: 'agent:zz', name: 'Unidentified Studio (test copy)' }, null), 'Test copy');
  assert.equal(D.studioName({ target_studio_id: 'agent:zz', name: 'Hollow Game (test copy): Alley combat loop' }, null), 'Alley combat loop');
  assert.equal(D.studioName({ target_studio_id: 'agent:zz', name: 'Hollow Game (test copy)' }, null), 'Hollow Game test copy');
});

test('Studio names are for people: never a raw id, "Unidentified Studio" when the id is all there is (Alex, 2026-12-05)', () => {
  assert.equal(D.studioName({ target_studio_id: 'agent:84261289-fca0-4c1e-9d2b-1f0e3a7b6c55' }, null), 'Unidentified Studio');
  assert.equal(D.studioName({ target_studio_id: 'agent:84261289-fca0', name: 'agent:84261289-fca0' }, { id: 'agent:84261289-fca0', name: 'agent:84261289-fca0' }), 'Unidentified Studio');
  assert.equal(D.studioName({ target_studio_id: 'win:harbor', name: 'harbor.rbxl' }, { place: { name: 'Hollow Game' } }), 'Hollow Game');
  assert.equal(D.studioName({ target_studio_id: 'agent:a1', kind: 'testCopy' }, { purpose: 'Alley combat loop', place: { name: 'Hollow Game' } }), 'Alley combat loop');
  // A name the gateway gave (e.g. its best guess by process) is kept.
  assert.equal(D.studioName({ target_studio_id: 'agent:84261289-fca0', name: 'Unidentified Studio (one of: pid 6553, 98316)' }, null), 'Unidentified Studio (one of: pid 6553, 98316)');
});

test('the Synced window picker: only holder and compatible windows (same game or unpublished copy); different games are hidden', () => {
  const map = sampleMap();
  const labelOf = (id) => map.machines.find((m) => m.id === id)?.label ?? id;
  const picker = {
    holder: { target_studio_id: 'win:harbor' },
    windows: [
      { target_studio_id: 'win:dig', machine: 'win', name: 'Diamond Dig', kind: 'user', allowed: true, placeMatches: false },
      { target_studio_id: 'agent:alley', machine: 'agent', name: 'hollow-game-copy.rbxl', kind: 'testCopy', allowed: false, why: 'Test copies do not sync' },
      { target_studio_id: 'agent:harbor', machine: 'agent', name: 'Hollow Game', kind: 'user', allowed: true, placeMatches: true },
      { target_studio_id: 'win:harbor', machine: 'win', name: 'Hollow Game', kind: 'user', allowed: true, holds: true, placeMatches: true },
      { target_studio_id: 'igloo:84261289-fca0-4c1e', machine: 'igloo', name: 'igloo:84261289-fca0-4c1e', kind: 'user', allowed: false, why: 'Rojo serves the hub\'s files to the hub and the playtest Mac only' },
    ],
  };
  const { choices, refused } = D.syncChoices(picker, map, labelOf);
  assert.deepEqual(choices.map((c) => [c.title, c.holds]), [['Windows PC · Hollow Game', true], ["Alex's MacBook · Hollow Game", false]]);
  assert.deepEqual(refused.map((r) => [r.title, r.why]), [
    ['Windows PC · Diamond Dig', 'Different game'],
    ["Kim's PC · Unidentified Studio", 'Rojo serves the hub\'s files to the hub and the playtest Mac only'],
  ], 'a test copy is not even a refused row');
  // Explicit server compatibility field: unpublished copies with compatible: true stay; incompatible stays hidden; holder always kept
  const withCompat = D.syncChoices({
    holder: { target_studio_id: 'win:harbor' },
    windows: [
      { target_studio_id: 'win:harbor', machine: 'win', name: 'Hollow Game', kind: 'user', allowed: true, holds: true, placeMatches: true },
      { target_studio_id: 'win:local', machine: 'win', name: 'local-copy.rbxl', kind: 'user', allowed: true, placeMatches: false, compatible: true, unpublished: true },
      { target_studio_id: 'win:other', machine: 'win', name: 'its too soon for that', kind: 'user', allowed: true, placeMatches: false, compatible: false },
    ],
  }, map, labelOf);
  assert.deepEqual(withCompat.choices.map((c) => [c.title, c.holds, c.unpublished]), [
    ['Windows PC · Hollow Game', true, false],
    ['Windows PC · local-copy.rbxl', false, true],
  ]);
  // When no other compatible window exists, choices drops down to just the synced window (UI adds None)
  const solo = D.syncChoices({
    holder: { target_studio_id: 'win:harbor' },
    windows: [
      { target_studio_id: 'win:harbor', machine: 'win', name: 'Hollow Game', kind: 'user', allowed: true, holds: true, placeMatches: true },
      { target_studio_id: 'win:other', machine: 'win', name: 'its too soon for that', kind: 'user', allowed: true, placeMatches: false },
    ],
  }, map, labelOf);
  assert.deepEqual(solo.choices.map((c) => c.title), ['Windows PC · Hollow Game']);
  assert.deepEqual(D.syncChoices(null, map, labelOf), { choices: [], refused: [] });

  // The user 2026-12-15 ("also why am i able to sync test copies"): no test copy or reference copy at all, whatever the
  // back end says; a copy that holds the sync now stays, so it can be disconnected. Nothing an agent works in.
  const grouped = D.syncChoices({
    project: { id: 'hollow-game', placeIds: [4417301] },
    holder: { target_studio_id: 'win:harbor' },
    windows: [
      { target_studio_id: 'agent:hc', machine: 'agent', name: 'Hollow copy', kind: 'testCopy', allowed: true, compatible: true },
      { target_studio_id: 'agent:jb', machine: 'agent', name: 'Jungle Base copy', kind: 'testCopy', allowed: true, compatible: true },
      { target_studio_id: 'win:upd', machine: 'win', name: 'UPD Dune City Demo.rbxlx', kind: 'testCopy', allowed: true, compatible: true },
      { target_studio_id: 'agent:busy', machine: 'agent', name: 'Busy Hollow copy', kind: 'testCopy', allowed: true, compatible: true },
      { target_studio_id: 'win:harbor', machine: 'win', name: 'Hollow Game', kind: 'user', allowed: true, holds: true, placeMatches: true },
      { target_studio_id: 'igloo:late', machine: 'igloo', name: 'Hollow Game', kind: 'user', allowed: true, placeMatches: true },
      { target_studio_id: 'igloo:busy', machine: 'igloo', name: 'Hollow Game', kind: 'user', allowed: true, placeMatches: true },
    ],
  }, { machines: map.machines, studios: [
    { id: 'igloo:busy', machine: 'igloo', name: 'Hollow Game', owner: 'user', kind: 'user', project: '4417301', status: 'busy', inUse: true },
    { id: 'agent:hc', machine: 'agent', name: 'Hollow copy', owner: 'testCopy', kind: 'testCopy', project: '4417301', status: 'idle' },
    { id: 'agent:jb', machine: 'agent', name: 'Jungle Base copy', owner: 'testCopy', kind: 'testCopy', project: '7100001', status: 'idle' },
    { id: 'win:upd', machine: 'win', name: 'UPD Dune City Demo.rbxlx', owner: 'testCopy', kind: 'reference', project: null, status: 'idle' },
    { id: 'agent:busy', machine: 'agent', name: 'Busy Hollow copy', owner: 'testCopy', kind: 'testCopy', project: '4417301', status: 'busy', inUse: true },
  ] }, labelOf);
  assert.deepEqual(grouped.choices.map((c) => c.title), ['Windows PC · Hollow Game', "Kim's PC · Hollow Game"]);
  assert.deepEqual(grouped.refused.map((r) => r.why), ['In use']);
  const held = D.syncChoices({ holder: { target_studio_id: 'agent:hc' }, windows: [{ target_studio_id: 'agent:hc', machine: 'agent', name: 'Hollow copy', kind: 'testCopy', allowed: true, holds: true }] }, { machines: map.machines, studios: [] }, labelOf);
  assert.deepEqual(held.choices.map((c) => [c.id, c.holds]), [['agent:hc', true]], 'a copy holding the sync stays, to disconnect');
  assert.doesNotMatch(fs.readFileSync(new URL('../dashboard/views/projectPanel.js', import.meta.url), 'utf-8'), /'Test copies'/, 'no Test copies heading in the picker');
});

test('two copies of the same game (open or still opening with empty target) each get a distinct row id so clicking one selects only that copy', () => {
  const map = {
    hub: 'win',
    machines: [
      {
        id: 'agent', label: "Alex's MacBook", enabled: true, state: 'connected', remote: true, roles: ['playtests'],
        reach: { kind: 'device', via: 'tailscale' }, testCopiesMax: 4,
        projects: [
          {
            key: '1001', name: 'Jungle Base', rojo: [], studios: [],
            testCopies: [
              { target: '', purpose: 'JB download check', state: 'built' },
              { target: '', purpose: 'Retry GunEffects for the blood Build', state: 'starting' },
              { target: 'agent:jb-open-1', purpose: 'Combat pass 1', state: 'open' },
              { target: 'agent:jb-open-2', purpose: 'Combat pass 2', state: 'open' },
            ],
          },
          {
            key: '2002', name: 'its too soon for that', rojo: [], studios: [],
            testCopies: [
              { target: '', purpose: 'Retry GunStore on iPhone 13', state: 'starting' },
            ],
          },
        ],
      },
    ],
    links: [{ machineId: 'agent', transport: 'device', state: 'standby' }],
    studios: [
      { id: 'agent:jb-open-1', machine: 'agent', kind: 'testCopy', project: '1001', name: 'jb-1.rbxl', status: 'idle', inUse: false },
      { id: 'agent:jb-open-2', machine: 'agent', kind: 'testCopy', project: '1001', name: 'jb-2.rbxl', status: 'idle', inUse: false },
    ],
    testCopies: [
      { target: '', machine: 'agent', file: '/tmp/jb-check.rbxl', placeId: '1001', project: 'jungle-base', purpose: 'JB download check', state: 'built', openedAt: '2026-12-05T18:00:00Z' },
      { target: '', machine: 'agent', file: '/tmp/jb-gun.rbxl', placeId: '1001', project: 'jungle-base', purpose: 'Retry GunEffects for the blood Build', state: 'starting', openedAt: '2026-12-05T18:05:00Z' },
      { target: 'agent:jb-open-1', machine: 'agent', file: '/tmp/jb-1.rbxl', placeId: '1001', project: 'jungle-base', purpose: 'Combat pass 1', state: 'open', openedAt: '2026-12-05T18:06:00Z' },
      { target: 'agent:jb-open-2', machine: 'agent', file: '/tmp/jb-2.rbxl', placeId: '1001', project: 'jungle-base', purpose: 'Combat pass 2', state: 'open', openedAt: '2026-12-05T18:07:00Z' },
      { target: '', machine: 'agent', file: '/tmp/late-gunstore.rbxl', placeId: '2002', project: 'its-too-late', purpose: 'Retry GunStore on iPhone 13', state: 'starting', openedAt: '2026-12-05T18:08:00Z' },
    ],
    rojo: [],
  };
  const model = D.buildModel(map, Date.parse('2026-12-05T18:10:00Z'));
  const copyRows = model.columns[0].groups.find((g) => g.key === '__copies')?.rows ?? [];
  assert.equal(copyRows.length, 5);
  // Every row has a non-empty, unique id; open copies keep their real Studio target
  const ids = copyRows.map((r) => r.id);
  assert.ok(ids.every((id) => typeof id === 'string' && id.length > 0), `expected non-empty ids, got ${JSON.stringify(ids)}`);
  assert.equal(new Set(ids).size, 5, `expected 5 distinct ids, got ${JSON.stringify(ids)}`);
  assert.equal(copyRows.find((r) => r.name === 'Combat pass 1')?.id, 'agent:jb-open-1');
  assert.equal(copyRows.find((r) => r.name === 'Combat pass 2')?.id, 'agent:jb-open-2');
  // Each unlinked copy resolves back to its own distinct record in studioFacts / windowActions
  const checkRow = copyRows.find((r) => r.name === 'JB download check');
  const gunRow = copyRows.find((r) => r.name === 'Retry GunEffects for the blood Build');
  assert.equal(D.studioFacts(map, checkRow.id, { now: Date.parse('2026-12-05T18:10:00Z') })?.title, 'JB download check');
  assert.equal(D.studioFacts(map, gunRow.id, { now: Date.parse('2026-12-05T18:10:00Z') })?.title, 'Retry GunEffects for the blood Build');
  const checkActions = D.windowActions(map, checkRow.id, { control: true, mayPublish: true, now: Date.parse('2026-12-05T18:10:00Z') });
  assert.equal(checkActions?.name, 'JB download check');
  assert.equal(checkActions?.actions[0].off, 'Not opened yet');
});

test("two copies of different games starting on one machine at once never borrow each other's record (by file, purpose+project, or no fallback)", () => {
  // Case 1: entry carries file/placeId/project (identical purpose across two games)
  const mapWithFiles = {
    hub: 'win',
    machines: [
      {
        id: 'agent', label: "Alex's MacBook", enabled: true, state: 'connected', remote: true, roles: ['playtests'],
        reach: { kind: 'device', via: 'tailscale' }, testCopiesMax: 4,
        projects: [
          { key: '1001', name: null, rojo: [], studios: [], testCopies: [{ target: '', purpose: 'Retry GunStore on iPhone 13', state: 'starting', file: '/tmp/jb-gun.rbxl', placeId: '1001', project: 'Jungle Base' }] },
          { key: '2002', name: null, rojo: [], studios: [], testCopies: [{ target: '', purpose: 'Retry GunStore on iPhone 13', state: 'starting', file: '/tmp/late.rbxl', placeId: '2002', project: 'its too soon for that' }] },
        ],
      },
    ],
    links: [{ machineId: 'agent', transport: 'device', state: 'standby' }],
    studios: [],
    testCopies: [
      { target: '', machine: 'agent', file: '/tmp/late.rbxl', placeId: '2002', project: 'its too soon for that', purpose: 'Retry GunStore on iPhone 13', state: 'starting', openedAt: '2026-12-05T18:08:00Z' },
      { target: '', machine: 'agent', file: '/tmp/jb-gun.rbxl', placeId: '1001', project: 'Jungle Base', purpose: 'Retry GunStore on iPhone 13', state: 'starting', openedAt: '2026-12-05T18:09:00Z' },
    ],
    rojo: [],
  };
  const rows1 = D.buildModel(mapWithFiles, Date.parse('2026-12-05T18:10:00Z')).columns[0].groups.find((g) => g.key === '__copies')?.rows ?? [];
  assert.equal(rows1.length, 2);
  const jb1 = rows1.find((r) => r.copy.file === '/tmp/jb-gun.rbxl');
  const late1 = rows1.find((r) => r.copy.file === '/tmp/late.rbxl');
  assert.equal(jb1?.game, 'Jungle Base');
  assert.equal(jb1?.from, 'Starting · Jungle Base', 'the Jungle Base copy is not labelled with the other game');
  assert.equal(late1?.from, 'Starting · its too soon for that');

  // Case 2: old API shape without entry.file, AND one copy has no matching full record while another game is starting
  const mapOldShape = {
    hub: 'win',
    machines: [
      {
        id: 'agent', label: "Alex's MacBook", enabled: true, state: 'connected', remote: true, roles: ['playtests'],
        reach: { kind: 'device', via: 'tailscale' }, testCopiesMax: 4,
        projects: [
          { key: '1001', name: 'Jungle Base', rojo: [], studios: [], testCopies: [{ target: '', purpose: 'Retry GunStore', state: 'starting' }] },
          { key: '2002', name: 'Hollow Game', rojo: [], studios: [], testCopies: [{ target: '', purpose: 'Alley check', state: 'starting' }] },
        ],
      },
    ],
    links: [{ machineId: 'agent', transport: 'device', state: 'standby' }],
    studios: [],
    // Only Hollow Game's full record is present (simulating a transient mismatch); Jungle Base must NOT borrow Hollow's record!
    testCopies: [
      { target: '', machine: 'agent', file: '/tmp/harbor.rbxl', placeId: '2002', project: 'Hollow Game', purpose: 'Alley check', state: 'starting', openedAt: '2026-12-05T18:08:00Z' },
    ],
    rojo: [],
  };
  const rows2 = D.buildModel(mapOldShape, Date.parse('2026-12-05T18:10:00Z')).columns[0].groups.find((g) => g.key === '__copies')?.rows ?? [];
  assert.equal(rows2.length, 2);
  const jb2 = rows2.find((r) => r.name === 'Retry GunStore');
  const harbor2 = rows2.find((r) => r.name === 'Alley check');
  assert.equal(jb2?.from, 'Starting · Jungle Base');
  assert.equal(jb2?.copy.file, undefined, 'never borrows another game\'s targetless record');
  assert.equal(harbor2?.from, 'Starting · Hollow Game');
  assert.equal(harbor2?.copy.file, '/tmp/harbor.rbxl');
});

test('describeError and humanError: strip studio ids, RAG request failed, HTTP codes and JSON; old plugin offers Restart and keeps raw text under Technical', async () => {
  const { describeError, humanError } = await import('../dashboard/ui.js');
  const rawOldPlugin = 'win:581aa022-293d-47d6-a425-72093385383b: RAG (Roblox Agent Gateway) request failed: Unknown HTTP error: 401: {"error":"This plugin is not one the gateway installed on this machine. Install the gateway\'s plugin from its Projects page, then restart Studio."}';
  const oldErr = describeError({ status: 502, body: { error: rawOldPlugin } });
  assert.equal(oldErr.text, 'This window runs an old plugin. Restart it to sync.');
  assert.equal(oldErr.action, 'restart');
  assert.equal(oldErr.technical, rawOldPlugin);

  // Server sends structured reason + clean message + technical
  const reasonErr = describeError({ status: 409, body: { error: 'This window runs an old plugin. Restart it to sync.', reason: 'old_plugin', technical: rawOldPlugin } });
  assert.equal(reasonErr.text, 'This window runs an old plugin. Restart it to sync.');
  assert.equal(reasonErr.action, 'restart');
  assert.equal(reasonErr.technical, rawOldPlugin);

  // Any other wrapped studio/HTTP/JSON error unwraps to clean message + technical
  const wrapped = describeError({ status: 500, body: { error: 'win:581aa022-293d-47d6-a425-72093385383b: RAG (Roblox Agent Gateway) request failed: Unknown HTTP error: 500: {"error":"Rojo could not reach port 34913."}' } });
  assert.equal(wrapped.text, 'Rojo could not reach port 34913.');
  assert.equal(wrapped.action, null);
  assert.ok(wrapped.technical?.includes('Unknown HTTP error: 500'));

  // Plain server error stays plain with no redundant technical fold
  const plain = describeError({ status: 409, body: { error: 'This machine is not connected.' } });
  assert.equal(plain.text, 'This machine is not connected.');
  assert.equal(plain.technical, null);
  assert.equal(humanError({ status: 502, body: { error: rawOldPlugin } }), 'This window runs an old plugin. Restart it to sync.');
});

test('device health statuses: pluginProblem (Old plugin), machine alerts (MCP off, Can’t playtest), and pickOnly in syncChoices', () => {
  const base = { id: 'agent', label: "Alex's MacBook", enabled: true, state: 'connected', roles: ['playtests'], testCopiesMax: 3 };
  // Calm when alerts is empty
  assert.equal(D.machineState({ ...base, problems: [] }, { studios: 1, copies: 0, rojo: 0, hub: false, now: NOW }).error, null);
  // studioMcpOff -> MCP off
  const mcpOff = D.machineState({
    ...base,
    problems: [{ key: 'mcpOff', text: "Alex's MacBook: Studio's MCP server is off.", cause: 'left to owner', since: new Date(NOW - 120000).toISOString(), fix: 'turnOnMcp' }],
  }, { studios: 1, copies: 0, rojo: 0, hub: false, now: NOW });
  assert.equal(mcpOff.error?.word, 'MCP off');
  // copiesNotConnecting -> what it means for the user (2026-12-29, of "Test copies don't connect": "i literally dont know what this means")
  const noConn = D.machineState({
    ...base,
    problems: [{ key: 'copiesNotConnecting', text: "Alex's MacBook: test copies aren't connecting", cause: 'Start Page', since: null, fix: 'activity' }],
  }, { studios: 1, copies: 0, rojo: 0, hub: false, now: NOW });
  assert.equal(noConn.error?.word, 'Can’t playtest');
  // studios[].pluginProblem -> Old plugin (crit flag)
  const oldPlug = D.windowStatus({ id: 'win:harbor', status: 'idle', pluginProblem: { reason: 'oldPlugin', text: 'This window runs an old plugin. Restart it to sync.' } }, { now: NOW });
  assert.equal(oldPlug.word, 'Old plugin');
  assert.equal(oldPlug.flag, 'Old plugin');
  assert.equal(oldPlug.tone, 'crit');
  // pluginRestart (an update waits for a restart) is the same one tag, not "Restart to update" (Alex 2026-12-06)
  const waits = D.windowStatus({ id: 'win:harbor', status: 'idle', pluginRestart: true }, { now: NOW });
  assert.deepEqual([waits.word, waits.flag, waits.tone], ['Old plugin', 'Old plugin', 'crit']);
  assert.equal('updateTag' in D, false);
  // pickOnly propagates in syncChoices
  const map = sampleMap();
  const labelOf = (id) => map.machines.find((m) => m.id === id)?.label ?? id;
  const picked = D.syncChoices({
    holder: null,
    windows: [{ target_studio_id: 'igloo:1', machine: 'igloo', name: 'Hollow Game', kind: 'user', allowed: true, compatible: true, pickOnly: true }],
  }, map, labelOf);
  assert.equal(picked.choices.length, 1);
  assert.equal(picked.choices[0].pickOnly, true);
});

test('device health (Alex: "status for not having the right plugin / mcp disconnected / relay protocol misconfigured"): one red word on the row or card, one plain line + its fix in the panel', () => {
  const base = { id: 'agent', label: "Alex's MacBook", enabled: true, state: 'connected', roles: ['playtests'], testCopiesMax: 3, alerts: [] };
  const since = new Date(NOW - 5 * 60000).toISOString();
  // Windows: health beats the older pluginProblem, one word each, red.
  const words = Object.fromEntries(['mcpDisconnected', 'pluginOld'].map((reason) => [reason, D.windowStatus({ id: 'agent:a', status: 'idle', inUse: true, health: { reason, text: 'x', fix: null, since, also: [] } }, { now: NOW })]));
  assert.equal(words.mcpDisconnected.word, 'MCP disconnected');
  assert.equal(words.pluginOld.word, 'Old plugin');
  for (const w of Object.values(words)) assert.equal(w.tone, 'crit', 'red even while an agent works there');
  // Machines: the gateway's one list (/devices-map machines[].problems, worst first); the card says the first, "+N" for the rest.
  const mcp = { ...base, problems: [
    { key: 'mcpOff', text: "Studio's MCP server is off for @altaccount.", cause: 'keeps turning off', since, fix: 'turnOnMcp' },
    { key: 'copiesNotConnecting', text: "copies aren't connecting", cause: "Studio's MCP server is off", since, fix: 'activity' },
  ] };
  assert.equal(D.machineState(mcp, { studios: 1, copies: 0, rojo: 0, hub: false, now: NOW }).error?.word, 'MCP off +1');
  // A down machine says so once (its Unreachable block), never again as "MCP disconnected" (QA 2026-12-06).
  assert.deepEqual(D.machineIssues({ id: 'imac', enabled: true, state: 'disconnected', problems: [{ key: 'mcpDisconnected', text: "Studio-iMac isn't connected to the gateway.", fix: null }] }), []);
  const issues = D.machineIssues(mcp);
  assert.deepEqual(issues.map((i) => i.key), ['mcpOff', 'copiesNotConnecting'], 'in the gateway\'s order');
  assert.equal(issues[0].line, 'Agents can’t use Studio there until it’s on.', 'one short line beside Turn on MCP (Alex 2026-12-07)');
  assert.ok(!('tech' in issues[0]), 'the gateway\'s sentence and the cause are list_devices\', never shown (the user 2026-12-15)');
  assert.deepEqual([issues[0].fix, issues[1].fix], ['turnOnMcp', 'activity'], 'each with its own fix');
  // A down machine shows none of what it said before the link dropped (Alex 2026-12-07, edu).
  assert.deepEqual(D.machineIssues({ ...mcp, state: 'down' }), []);
  // A machine whose app speaks another protocol: "Update app", not "Unreachable".
  const old = { ...base, state: 'disconnected', problems: [{ key: 'appTooOld', text: 'This app speaks device protocol 2; the hub speaks 3. Update the app.', fix: 'updateApp', since }, { key: 'mcpDisconnected', text: 'x', fix: null }] };
  assert.equal(D.machineState(old, { studios: 0, copies: 0, rojo: 0, hub: false, now: NOW }).error?.word, 'Update app');
  assert.deepEqual(D.machineProblems(old).map((p) => [p.key, p.button]), [['appTooOld', 'updateApp']]);
});

test('a window whose copy relay fell back (the user 2026-12-12: "wtf is this error mean?" on "Update the app · 41 min"): one grey note with the setting, no red, no needs-you, no button', async () => {
  const { windowProblemKey, problemTodo } = await import('../dashboard/ui.js');
  const fix = 'In this Studio, add 127.0.0.1:4750 under Assistant Settings > MCP Permissions > Connect to the internet.';
  const s = { id: 'igloo:a', machine: 'igloo', status: 'idle', inUse: false, health: null, note: { key: 'relaySlow', text: fix, cause: 'allowlist' } };
  assert.notEqual(D.windowStatus(s, { now: NOW }).tone, 'crit');
  assert.equal(windowProblemKey(s), null, 'no icon on the map and nothing in "needs you"');
  assert.equal(D.windowNoteLine(s), `Copies are slower here. ${fix}`);
  assert.equal(D.windowNoteLine({ ...s, note: undefined }), null);
  assert.equal(problemTodo('appTooOld'), 'Update the app', 'only an app the hub refused says Update the app');
});

test('QA 2026-12-06: Alex\'s own window asks before Restart and Close (also while an agent works there, never calling it a test copy); a copy restarts and closes at once', () => {
  const map = sampleMap();
  const mine = D.windowActions(map, 'win:dig', { control: true, mayPublish: true, now: NOW, publish: { off: null } });
  const act = (/** @type {*} */ wa, /** @type {string} */ key) => wa.actions.find((/** @type {*} */ a) => a.key === key);
  assert.deepEqual(D.actionAsk(act(mine, 'restart'), { agentWorking: false, copy: false }), { kind: 'restart' }, 'Restart throws unsaved edits away: it asks');
  assert.deepEqual(D.actionAsk(act(mine, 'stop'), { agentWorking: false, copy: false }), { kind: 'stop', win: null, agentWorking: false });
  assert.deepEqual(D.actionAsk(act(mine, 'stop'), { agentWorking: true, copy: false }), { kind: 'stop', win: null, agentWorking: true }, 'an agent at work in Alex\'s window: the window confirm (Save first), not "Close this test copy"');
  assert.deepEqual(D.actionAsk(act(mine, 'publish'), { agentWorking: false, copy: false }), { kind: 'publish' });
  assert.equal(D.actionAsk(act(mine, 'save'), { agentWorking: false, copy: false }), null);
  const copy = D.windowActions(map, 'agent:wave3', { control: true, mayPublish: true, now: NOW });
  assert.equal(D.actionAsk(act(copy, 'restart'), { agentWorking: false, copy: true }), null);
  assert.equal(D.actionAsk(act(copy, 'stop'), { agentWorking: false, copy: true }), null);
  assert.deepEqual(D.actionAsk(act(copy, 'stop'), { agentWorking: true, copy: true }), { kind: 'close-active' });
});

test('QA 2026-12-06: a Rojo sync change asks first when it pulls the sync from a window an agent works in (Move elsewhere, Disconnect, None) or lands on one; otherwise it runs at once', () => {
  const busy = { title: 'Windows PC · Hollow Game', working: true };
  const calm = { title: "Alex's MacBook · Hollow Game", working: false };
  assert.equal(D.syncAsk(calm, { title: 'x', working: false }), null, 'no agent either side: no question');
  assert.equal(D.syncAsk(null, calm), null, 'Disconnect from an idle window: at once');
  assert.deepEqual(D.syncAsk(null, busy), { kind: 'unsync', target: null, from: busy, why: 'Windows PC · Hollow Game is in use; its sync stops.' }, 'Disconnect or None under a working agent asks');
  assert.equal(D.syncAsk(calm, busy)?.kind, 'move', 'moving away from a working agent asks');
  assert.deepEqual(D.syncAsk(busy, null), { kind: 'move', target: busy, from: null, why: 'This window is in use.' }, 'moving into a working window asks, as before');
});

test('no redundant words: machine names exactly as typed (2026-12-07); the picker never says who opened a window; a missing plugin is one line plus Install', async () => {
  const { machineName, describeError } = await import('../dashboard/ui.js');
  assert.equal(machineName('Desk PC (old)', 'desk'), 'Desk PC (old)', 'nothing cut from what the user typed');
  assert.equal(machineName('  Studio (Office) ', 'x'), 'Studio (Office)');
  assert.equal(machineName('', 'desk'), 'desk');

  const picker = { windows: [
    { target_studio_id: 'win:harbor', machine: 'win', name: 'Hollow Game', holds: true, allowed: true },
    { target_studio_id: 'win:late', machine: 'win', name: 'its too soon for that', kind: 'opened', holds: false, allowed: true, compatible: true },
    { target_studio_id: 'igloo:late', machine: 'igloo', name: 'its too soon for that', kind: 'user', holds: false, allowed: true, compatible: true, pickOnly: true },
  ] };
  const { choices } = D.syncChoices(picker, { studios: [], machines: [] }, (id) => machineName(id === 'win' ? 'Windows PC' : "Kim's PC", id));
  assert.deepEqual(choices.map((ch) => [ch.title, D.choiceSub(ch)]), [
    ['Windows PC · Hollow Game', ''],
    ['Windows PC · its too soon for that', ''],
    ["Kim's PC · its too soon for that", ''], // never "you pick" (Alex 2026-12-06)
  ]);
  assert.ok(!JSON.stringify(choices).includes('Opened by'), 'who opened a window stays in the back end');

  const err = describeError({ body: { error: "The gateway's Rojo plugin is not running in this Studio. Install it from the gateway's Projects page (Install Studio plugin), then restart this Studio." } });
  assert.equal(err.text, 'Plugin not installed');
  assert.equal(err.action, 'install');
  assert.match(String(err.technical), /Install Studio plugin/, 'describeError keeps the gateway\'s sentence aside (never shown)');
});

test('a window action that fails: the gateway\'s plain line (userError or error) shows; its technical detail is kept aside, never shown (c9efe92; the user 2026-12-15)', async () => {
  const { describeError } = await import('../dashboard/ui.js');
  const close = { body: { ok: false, reason: 'no_process', error: "Could not find the Studio process for 'igloo:abc' on 'igloo'; ask the user to close it.", userError: "Could not close its too soon for that: the gateway can't tell which Studio on that machine is this window", technical: 'pids 4120 (Hollow Game), 5532 (its too soon for that)' } };
  assert.deepEqual([D.closeErrorText(close), describeError(close).technical], ["Could not close its too soon for that: the gateway can't tell which Studio on that machine is this window", 'pids 4120 (Hollow Game), 5532 (its too soon for that)']);
  const restart = describeError({ body: { error: "Could not restart its too soon for that: the gateway can't tell which Studio on that machine is this window", technical: 'pid 5532 shows Place1' } });
  assert.equal(restart.text, "Could not restart its too soon for that: the gateway can't tell which Studio on that machine is this window");
  assert.equal(restart.technical, 'pid 5532 shows Place1');
});

test('a copy from a place file with no place id ("Pyramid reference captures" labelled "Chrono Game"): never "Place Chrono Game", no game line it can\'t back up, and a test copy unless the gateway says reference (never guessed)', () => {
  const map = sampleMap();
  map.testCopies.push({ machine: 'agent', target: 'agent:pyr', purpose: 'Pyramid reference captures', state: 'open', file: '/Users/j/.rag/places/chrono-game-20261206-022923.v3.rbxl', placeId: null, project: 'Chrono Game' });
  map.studios.push({ id: 'agent:pyr', machine: 'agent', name: 'chrono-game-20261206-022923.v3.rbxl', place: null, project: 'Chrono Game', kind: 'testCopy', owner: 'testCopy', purpose: 'Pyramid reference captures', status: 'idle', inUse: false });
  map.machines.find((m) => m.id === 'agent').projects.push({ key: 'Chrono Game', name: null, rojo: [], studios: [], testCopies: [{ target: 'agent:pyr', purpose: 'Pyramid reference captures', state: 'open', file: null, placeId: null, project: 'Chrono Game' }] });
  // An open_place window with no place name yet: a Studio window, never a copy.
  map.studios.push({ id: 'agent:ref', machine: 'agent', name: 'Build the Pyramid', place: null, project: null, kind: 'opened', owner: 'opened', status: 'idle', inUse: false });
  map.machines.find((m) => m.id === 'agent').projects.push({ key: null, name: null, rojo: [], studios: ['agent:ref'], testCopies: [] });
  const mac = D.buildModel(map, NOW).columns.find((c) => c.id === 'agent');
  // A place_file copy of the project's own place ("Saved 20261205.rbxl") has no place id too: only kind says reference.
  const copy = mac.groups.find((g) => g.name === 'Tasks').rows.find((r) => r.target === 'agent:pyr');
  assert.deepEqual([copy.name, copy.from, Boolean(copy.reference)], ['Pyramid reference captures', null, false], 'no place id, no kind: a test copy, no game line');
  assert.equal(D.isReferenceCopy({ kind: 'test', file: 'x.rbxl', placeId: null }), false);
  assert.equal(D.isReferenceCopy({ file: 'x.rbxl', placeId: null }), false, 'never guessed');
  assert.equal(D.isReferenceCopy({ kind: 'reference', placeId: '1' }), true);
  assert.equal(D.referenceName({ reference: 'Pt 2 Build the Pyramid', purpose: 'Pyramid reference captures' }), 'Pt 2 Build the Pyramid');
  assert.ok(!JSON.stringify(mac).includes('Place Christmas'), 'no "Place " glued onto a name');
  // The same copy made from the game's own place (a place id): its game line is the project.
  map.testCopies.at(-1).placeId = '10000000000004';
  map.machines.find((m) => m.id === 'agent').projects.find((p) => p.key === 'Chrono Game').testCopies[0].placeId = '10000000000004';
  const withPlaceCol = D.buildModel(map, NOW).columns.find((c) => c.id === 'agent');
  const box = withPlaceCol.groups.find((g) => g.name === 'Tasks');
  const withPlace = box.rows.find((r) => r.target === 'agent:pyr');
  assert.equal(withPlace.from, 'Chrono Game', 'a copy of the game\'s own place is a test copy with its game line');
  assert.equal(box.count, `${box.rows.length} of ${map.machines.find((m) => m.id === 'agent').testCopiesMax}`, 'the box header says N of max');
  // A hub that sends no limit (every machine has one since 2026-12-07): "N open", grey, nothing about a second cap.
  const agentM = map.machines.find((m) => m.id === 'agent');
  agentM.testCopiesMax = null;
  const open = D.buildModel(map, NOW).columns.find((c) => c.id === 'agent').groups.find((g) => g.name === 'Tasks');
  assert.equal(open.count, `${open.rows.length} open`);
  assert.equal(open.full, false, 'never amber without a limit');
  assert.equal(open.countTip, null);
  const win = mac.groups.find((g) => g.name === 'Studio windows').rows.find((r) => r.id === 'agent:ref');
  assert.equal(win.kind, 'studio', 'an open_place window stays a Studio window');
  assert.ok(!mac.groups.find((g) => g.name === 'Tasks').rows.some((r) => r.id === 'agent:ref'));
});

test('a refused Move here reads as one short line naming machines as Alex knows them; the whole sentence is never shown (QA 2026-12-06; the user 2026-12-15: "remove technical stuff")', () => {
  const err = (body) => Object.assign(new Error(body.error), { status: 409, body });
  const names = { win: 'Windows PC', agent: "Alex's MacBook" };
  const nameOf = (id) => names[id] ?? null;
  const host = D.syncRefusal(err({ ok: false, refused: true, reason: 'rojo.ROJO_REMOTE_HOST_LINKS', error: "Rojo project 'hollow-game' is hosted on 'agent', and a project hosted there reaches only Studios on 'agent' itself or on the hub 'win' (through a tunnel over its app). Use a Studio on 'agent' or 'win'. (fixed in code: rojo.ROJO_REMOTE_HOST_LINKS)" }), nameOf);
  assert.equal(host.text, "Syncs only into Alex's MacBook or Windows PC");
  assert.ok(!('technical' in host), 'no raw sentence kept for a fold');
  const lan = D.syncRefusal(err({ ok: false, refused: true, reason: 'rojo.ROJO_LINKS_LAN_ENCRYPTED', error: "Rojo project 'hollow-game' reaches 'agent' over the LAN only encrypted, through the gateway app on a machine paired by code, and 'agent' has none. Ask the user to pair it (Add a machine), or use a Studio on 'win'. (fixed in code: rojo.ROJO_LINKS_LAN_ENCRYPTED)" }), nameOf);
  assert.equal(lan.text, "Alex's MacBook needs its app paired");
  const other = D.syncRefusal(err({ ok: false, error: "Studios on 'agent' may not sync. Ask the user to change it in Settings." }), nameOf);
  assert.equal(other.text, "Studios on Alex's MacBook may not sync");
  assert.ok(!/'(agent|win)'/.test([host.text, lan.text, other.text].join(' ')), 'no raw machine ids in the line');
  const plugin = D.syncRefusal(err({ ok: false, error: "The gateway's Rojo plugin is not running in this Studio. Install it from the gateway's Projects page (Install Studio plugin), then restart this Studio." }), nameOf);
  assert.deepEqual([plugin.text, plugin.action], ['Plugin not installed', 'install'], 'a fix-it error keeps its own line and button');
});

test('reference copies from the gateway (295b834): a studios row of kind reference is a Studio window named after its file; one still starting comes from referenceCopies; the box says testCopiesOpen of max, amber when the limit (which counts references) is reached', () => {
  const map = sampleMap();
  const mac = map.machines.find((m) => m.id === 'agent');
  Object.assign(mac, { testCopiesMax: 3, testCopiesOpen: 2, referenceCopiesOpen: 1 });
  map.referenceCopies = [
    { machine: 'agent', target: 'agent:pyr2', kind: 'reference', reference: 'Pt 2 Build the Pyramid', purpose: 'Pyramid reference captures', state: 'open', file: '/Users/j/.rag/places/chrono-game-20261206-031000.v3.rbxl', placeId: null, project: 'Chrono Game' },
    { machine: 'agent', target: null, kind: 'reference', reference: 'Castle sketch', purpose: 'look at the castle', state: 'opening', file: '/Users/j/.rag/places/castle-20261206-031100.v3.rbxl', placeId: null, project: 'Castle' },
  ];
  map.studios.push({ id: 'agent:pyr2', machine: 'agent', name: 'Pt 2 Build the Pyramid', place: null, project: null, kind: 'reference', owner: 'testCopy', purpose: 'Pyramid reference captures', status: 'idle', inUse: false });
  mac.projects.push({ key: null, name: null, rojo: [], studios: ['agent:pyr2'], testCopies: [] });
  const col = D.buildModel(map, NOW).columns.find((c) => c.id === 'agent');
  const windows = col.groups.find((g) => g.name === 'Studio windows').rows;
  const open = windows.find((r) => r.id === 'agent:pyr2');
  assert.deepEqual([open.kind, open.name, open.reference], ['studio', 'Pt 2 Build the Pyramid', true]);
  const starting = windows.find((r) => r.reference && r.kind === 'copy');
  assert.equal(starting.name, 'Castle sketch', 'a reference copy with no window yet still shows, named after its file');
  const box = col.groups.find((g) => g.name === 'Tasks');
  assert.ok(!box.rows.some((r) => r.reference), 'never in the Tasks box');
  assert.deepEqual([box.count, box.full], ['2 of 3', true], "the gateway's testCopiesOpen; full once references fill the limit");
  assert.match(box.countTip, /1 reference copy open too/);
  // With referenceCopies listed, a test copy with no place id is still a test copy (no guessing).
  assert.equal(D.isReferenceCopy({ file: '/x/jungle-base.v3.rbxl', placeId: null }, map), false);
  assert.equal(D.isReferenceCopy({ target: 'agent:pyr2' }, map), true);
});

test('a restarted window (map.restarting): its row says Restarting… until the new window connects, a failed reopen says why in one line, and the sync picker no longer offers it (Alex 2026-12-06 20:37Z)', () => {
  const map = sampleMap();
  // Kim's window was closed by Restart; the new one is still opening.
  map.studios = map.studios.filter((s) => s.id !== 'igloo:orchard');
  map.restarting = [{ id: 'igloo:orchard', machine: 'igloo', name: 'Prairie Fort', since: new Date(NOW - 5000).toISOString(), error: null }];
  const igloo = D.buildModel(map, NOW).columns.find((c) => c.id === 'igloo');
  const row = igloo.groups.flatMap((g) => g.rows).find((r) => r.id === 'igloo:orchard');
  assert.deepEqual([row.kind, row.name, row.status.word, row.status.tone, row.restarting], ['studio', 'Prairie Fort', 'Restarting…', 'idle', true]);
  assert.deepEqual(D.rowTarget(row), { kind: 'studio', id: 'igloo:orchard' }, "never a dead row (the user 2026-12-08): a click opens the restart's panel");
  assert.deepEqual(D.restartIssue(map.restarting[0]), { key: 'restarting', title: 'Restarting', line: '', fix: null, since: map.restarting[0].since });
  assert.equal(D.rowProblem(row.status).key, 'restarting', 'a grey Restarting icon');
  // The old row, if the map still lists it, is replaced rather than shown twice.
  const both = sampleMap();
  both.restarting = map.restarting;
  const rows = D.buildModel(both, NOW).columns.find((c) => c.id === 'igloo').groups.flatMap((g) => g.rows).filter((r) => r.id === 'igloo:orchard');
  assert.deepEqual(rows.map((r) => r.status.word), ['Restarting…']);
  // A reopen that failed: red, one line saying why.
  const failed = D.restartingRow({ id: 'igloo:orchard', machine: 'igloo', name: 'Prairie Fort', since: null, error: "Stopped Prairie Fort but could not open it again: Kim's PC is signed out of Roblox" });
  assert.deepEqual([failed.status.word, failed.status.tone, failed.status.flag], ["Didn't reopen", 'crit', "Didn't reopen"]);
  assert.match(failed.status.tip, /^Stopped Prairie Fort but could not open it again: /);
  assert.equal(D.restartingRow({ id: 'win:x', machine: 'win', name: '', since: null, error: null }).name, 'win:x');
  // The picker skips the closed window.
  const picker = { holder: null, windows: [
    { target_studio_id: 'agent:harbor', machine: 'agent', name: 'Hollow Game', kind: 'user', allowed: true, placeMatches: true },
    { target_studio_id: 'win:harbor', machine: 'win', name: 'Hollow Game', kind: 'user', allowed: true, placeMatches: true },
  ] };
  const restartingHollow = { ...sampleMap(), restarting: [{ id: 'win:harbor', machine: 'win', name: 'Hollow Game', since: null, error: null }] };
  assert.deepEqual(D.syncChoices(picker, restartingHollow, (m) => m).choices.map((c) => c.id), ['agent:harbor']);
});

test('syncRoute: next-door cards get a short curve; a card in between makes the arrow go under it, never over', () => {
  const card = (x, h) => ({ x, y: 200, w: 300, h });
  const cards = [card(0, 300), card(352, 420), card(704, 160)];
  const row = (cx, y) => ({ x: cx + 20, y, w: 248, h: 36 });
  // Windows PC to the MacBook next door: one curve through the gap, no detour.
  const near = D.syncRoute(row(0, 260), row(352, 300), cards);
  assert.equal(near.detour, false);
  assert.match(near.d, /^M [\d.]+ [\d.]+ C /);
  // Windows PC to Kim's PC, across the MacBook: a detour under the tallest card it passes.
  const far = D.syncRoute(row(0, 260), row(704, 240), cards);
  assert.equal(far.detour, true);
  const tallest = 200 + 420;
  assert.ok(far.chip.y > tallest, 'the bottom run (and its chip) sit under every card');
  assert.ok(far.chip.x > 300 && far.chip.x < 704, 'the chip is between the source and target cards');
  const xs = [...far.d.matchAll(/[VH] ([\d.]+)/g)];
  assert.ok(xs.length >= 4);
  // Its uprights stay in the gaps: never inside the MacBook card (352 to 652).
  for (const m of far.d.matchAll(/Q ([\d.]+) [\d.]+ ([\d.]+) [\d.]+/g)) {
    const x = Number(m[1]);
    assert.ok(x < 352 || x > 652, `upright at ${x} is clear of the middle card`);
  }
  // A second detour runs one lane lower, its uprights one step further from the cards it passes.
  const far2 = D.syncRoute(row(0, 300), row(704, 280), cards, 1);
  assert.ok(far2.chip.y > far.chip.y);
  // Leftward (Kim's PC back to the hub) mirrors it.
  const back = D.syncRoute(row(704, 240), row(0, 260), cards);
  assert.equal(back.detour, true);
  assert.equal(back.right, false);
});

test('syncing.connected (13ee61e): Syncing only when the plugin confirms it; Connecting right after a pick; else Not syncing', () => {
  const NOW = Date.parse('2026-12-07T01:00:00Z');
  const iso = (msAgo) => new Date(NOW - msAgo).toISOString();
  const entry = (syncing) => ({ project: 'hollow-game', host: 'win', syncing: { target_studio_id: 'win:harbor', name: 'Hollow Game', ...syncing } });
  assert.equal(D.syncLink(null, NOW), null);
  assert.equal(D.syncLink({ project: 'x' }, NOW), null);
  assert.equal(D.syncLink(entry({ connected: true, since: iso(600000) }), NOW), 'connected');
  assert.equal(D.syncLink(entry({ since: iso(600000) }), NOW), 'connected', 'a gateway without the field is trusted');
  assert.equal(D.syncLink(entry({ connected: false, since: iso(3000) }), NOW), 'connecting');
  assert.equal(D.syncLink(entry({ connected: false, since: iso(D.SYNC_CONNECT_GRACE_MS + 1000) }), NOW), 'unconfirmed');
  assert.equal(D.syncLink(entry({ connected: true, gone: true }), NOW), 'gone');
});

test("a copy still starting is its own Studio window: shown under Tasks with its purpose, never as a bare \"Test copy\" window; a full machine's count stays grey (edu, Alex 2026-12-07: \"why does this say 2/2\")", () => {
  const map = sampleMap();
  const file = String.raw`C:\Users\tester\AppData\Local\RAG\places\jungle-base-20261207-143254.v3.rbxl`;
  map.studios.push({ id: 'agent:w1a', machine: 'agent', name: 'jungle-base-20261207-143254.v3.rbxl', place: null, project: null, kind: 'testCopy', testCopy: true, status: 'idle', inUse: false, heldBy: null, rojo: [], openedAt: null, lastCallAt: null, lastAgentCallAt: null });
  const agent = map.machines.find((m) => m.id === 'agent');
  agent.projects.push({ key: null, name: null, rojo: [], studios: ['agent:w1a'], testCopies: [{ target: '', file, purpose: 'W1a checkers A12-A14', state: 'starting' }] });
  map.testCopies.push({ machine: 'agent', target: '', file, purpose: 'W1a checkers A12-A14', project: 'Jungle Base', state: 'starting', openedAt: '2026-12-04T11:59:00Z' });
  const col = D.buildModel(map, NOW).columns.find((c) => c.id === 'agent');
  const rows = col.groups.flatMap((g) => g.rows.map((r) => ({ group: g.name, ...r })));
  assert.equal(rows.filter((r) => r.kind === 'studio' && r.id === 'agent:w1a').length, 0, 'no bare window row for it');
  const copy = rows.find((r) => r.kind === 'copy' && r.name === 'W1a checkers A12-A14');
  assert.ok(copy, 'the copy row, with its purpose');
  assert.equal(copy.group, 'Tasks');
  assert.equal(copy.target, 'agent:w1a', 'it is that window');
  const box = col.groups.find((g) => g.name === 'Tasks');
  assert.equal(box.full, true, `${box.count}: at its limit`);
  assert.equal(box.countTip, null, 'the tooltip is the view\'s ("the next copy waits its turn"); the count is drawn grey');
});

test("a machine's card never says it can't load a game's assets (Alex 2026-12-07: \"Remove A game's assets won't load there\"); a card that needs Alex has an amber stroke", () => {
  assert.equal(D.ASSET_FAULT_FIX, undefined);
  const st = D.machineState({ enabled: true, state: 'connected', signIn: 'signed_in', roles: [], assetFaults: [{ project: 'Jungle Base', example: 'Failed to load animation', since: null }] }, { studios: 0, copies: 0, rojo: 0, hub: false, now: NOW });
  assert.deepEqual(st.problems, []);
  const css = fs.readFileSync(new URL('../dashboard/views/devices.css', import.meta.url), 'utf8');
  assert.match(css, /\.dv-col\.lv-needs \{[^}]*--warn\b/, "the card's stroke is amber, not red");
});

test('no hover-only buttons anywhere (Alex 2026-12-07: "remove all buttons on hover"): hover may only lighten a row; the side panel holds the actions', () => {
  const dir = new URL('../dashboard/views/', import.meta.url);
  const sheets = [new URL('../dashboard/theme.css', import.meta.url), ...fs.readdirSync(dir).filter((f) => f.endsWith('.css')).map((f) => new URL(f, dir))];
  for (const u of sheets) {
    const css = fs.readFileSync(u, 'utf8');
    // A rule whose selector hovers a parent and styles a child's opacity, display or visibility reveals something on hover.
    for (const m of css.matchAll(/([^{}]*:(?:hover|focus-within)[^{}]*\s[^{}]*)\{([^}]*)\}/g)) {
      assert.doesNotMatch(m[2], /\b(opacity|visibility|display)\s*:/, `${u.pathname.split('/').pop()}: "${m[1].trim()}" reveals something on hover`);
    }
  }
  const js = fs.readFileSync(new URL('../dashboard/views/devices.js', import.meta.url), 'utf8');
  assert.doesNotMatch(js, /dv-qbtn/, 'no quick buttons beside map rows');
  assert.doesNotMatch(js, /class: 'from', title: fromText/, 'no tooltip repeating a row\'s own words');
});

test('each problem has its own icon (Alex 2026-12-07: "the error icons on everything should describe the error a bit and be unique to each error"), red only when it stops working', async () => {
  const U = await import('../dashboard/ui.js');
  // Same problem, different words: Studio MCP off (machine alert or health), a dropped sync (needed or retrying), and the
  // grey "the gateway is on it" spinner share; everything else is unique.
  const shared = new Set(['studioMcpOff', 'syncRetrying', 'copyNotAnswering', 'connecting', 'linkRefresh', 'appUpdate', 'restarting']);
  const icons = Object.entries(U.PROBLEMS).filter(([k]) => !shared.has(k)).map(([, p]) => p.icon);
  assert.equal(new Set(icons).size, icons.length, `one icon per problem: ${icons.join(', ')}`);
  assert.ok(!icons.includes('warn'), 'no generic warning sign');
  assert.equal(U.PROBLEMS.signedOut.level, 'critical');
  assert.equal(U.PROBLEMS.pluginOld.level, 'needs', 'an old plugin still works: amber');
  assert.equal(U.PROBLEMS.offline.level, 'offline', 'a machine that is away stays grey: the gateway keeps retrying');
  const css = fs.readFileSync(new URL('../dashboard/views/devices.css', import.meta.url), 'utf8');
  assert.match(css, /\.dv-col\.lv-critical \{[^}]*--critical\b/, "a critical card's stroke is red");
  assert.match(css, /\.dv-banner\.lv-critical \.dv-bic \{[^}]*--critical\b/);
});

test('"N need you" counts every red or amber icon (Alex 2026-12-07: "it says 1 needs you but theres 2 errors"): each window is its own item, never one per machine', async () => {
  const U = await import('../dashboard/ui.js');
  const old = { id: 'w:a', machine: 'w', pluginProblem: { text: 'old' } };
  assert.equal(U.windowProblemKey(old), 'pluginOld');
  assert.equal(U.windowProblemKey({ ...old, health: { reason: 'mcpDisconnected' } }), 'mcpDisconnected');
  assert.equal(U.windowProblemKey({ ...old, status: 'quarantined' }), 'notAnswering');
  assert.equal(U.windowProblemKey({ status: 'quarantined', testCopy: true }), 'copyNotAnswering', 'grey: not counted');
  assert.equal(U.windowProblemKey({ id: 'w:b' }), null);
  // The same rule as the map's rows: every key windowProblemKey gives is the one windowStatus gives.
  for (const s of [old, { ...old, health: { reason: 'mcpDisconnected', text: 'x' } }, { ...old, status: 'quarantined' }, { status: 'quarantined', testCopy: true }]) {
    assert.equal(U.windowProblemKey(s), D.windowStatus(s, { now: NOW }).key);
  }
  const app = fs.readFileSync(new URL('../dashboard/app.js', import.meta.url), 'utf8');
  assert.match(app, /windowProblemKey\(s\)/, 'the list asks each window');
  assert.doesNotMatch(app, /mine\.has\(/, 'no one-item-per-machine grouping');
});

test('one row per restart, cleared the moment its new window connects (the user 2026-12-08: "i just restarted this place and i cant click on it")', () => {
  const since = new Date(NOW - 20_000).toISOString();
  const later = new Date(NOW - 5_000).toISOString();
  const earlier = new Date(NOW - 3_600_000).toISOString();
  const rs = { id: 'igloo:old', machine: 'igloo', name: 'Its Too Late', since, error: null };
  const row = (id, name, openedAt, place = name) => ({ kind: 'studio', id, name, studio: { id, kind: 'user', openedAt, place: place ? { name: place } : null } });
  // The reopened window is there, named: done, even while the gateway still lists the restart.
  assert.deepEqual(D.restartPlacement(rs, [row('igloo:new', 'Its Too Late', later)]), { done: true, at: -1 });
  // A window of that place opened before the restart is not the reopened one.
  assert.deepEqual(D.restartPlacement(rs, [row('igloo:other', 'Its Too Late', earlier)]), { done: false, at: -1 });
  // The reopened window still loading ("Opening Studio"): the restart takes that row, so it is one row, and a click
  // opens the new window.
  assert.deepEqual(D.restartPlacement(rs, [row('igloo:a', 'Lobby', earlier), row('igloo:new', 'Opening Studio', later, null)]), { done: false, at: 1 });
  const map = sampleMap();
  map.studios = map.studios.filter((s) => s.id !== 'igloo:orchard');
  map.studios.push({ id: 'igloo:new', machine: 'igloo', name: 'Opening Studio', kind: 'user', owner: 'user', status: 'idle', openedAt: later, place: null });
  const im = map.machines.find((m) => m.id === 'igloo');
  im.projects = [...(im.projects ?? []).map((p) => ({ ...p, studios: (p.studios ?? []).filter((id) => id !== 'igloo:orchard') })), { key: 'opening', name: null, rojo: [], studios: ['igloo:new'], testCopies: [] }];
  map.restarting = [{ ...rs, id: 'igloo:orchard', name: 'Prairie Fort' }];
  const rows = D.buildModel(map, NOW).columns.find((c) => c.id === 'igloo').groups.flatMap((g) => g.rows).filter((r) => r.kind === 'studio');
  const mine = rows.filter((r) => r.id === 'igloo:new' || r.id === 'igloo:orchard');
  assert.deepEqual(mine.map((r) => [r.id, r.name, r.status.word]), [['igloo:new', 'Prairie Fort', 'Restarting…']], "one row, the new window's");
  // Named now: the restart row is gone, the window is its normal self.
  map.studios = map.studios.map((s) => (s.id === 'igloo:new' ? { ...s, name: 'Prairie Fort', place: { id: 6630003, name: 'Prairie Fort' } } : s));
  const after = D.buildModel(map, NOW).columns.find((c) => c.id === 'igloo').groups.flatMap((g) => g.rows).filter((r) => r.id === 'igloo:new' || r.id === 'igloo:orchard');
  assert.deepEqual(after.map((r) => [r.id, Boolean(r.restarting)]), [['igloo:new', false]]);
  // A failed reopen stays, red, and opens its panel.
  const failed = D.restartingRow({ ...rs, error: 'signed out' });
  assert.deepEqual(D.rowTarget(failed), { kind: 'studio', id: 'igloo:old' });
  assert.equal(D.restartIssue(failed.restart).key, 'didntReopen');
  const src = fs.readFileSync(new URL('../dashboard/views/devices.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /if \(!r\.restarting\) selectThing/, 'no row ignores a click');
  assert.match(src, /\(data\.restarting \?\? \[\]\)\.some\(\(\/\*\* @type \{\*\} \*\/ r\) => r\.id === sel\.id\)/, 'the next poll keeps a restart panel open');
  assert.match(src, /sel\?\.id === id && panelEl\.childElementCount\) \{ dismissSel\(\)/, 'a click on the selected row closes only a panel that shows');
});

test('plugin stopped (the user 2026-12-08 "this doesnt work": Move here said "Plugin not installed" for a window whose plugin died): red "Plugin stopped", Restart, never Install', async () => {
  const { PROBLEMS, describeError } = await import('../dashboard/ui.js');
  assert.deepEqual([PROBLEMS.pluginNotLoaded.level, PROBLEMS.pluginNotLoaded.label, PROBLEMS.pluginNotLoaded.todo], ['critical', 'Plugin stopped', 'Restart this window']);
  const text = 'The plugin stopped in this window. Restart it to sync.';
  const dead = { id: 'win:q4', status: 'idle', pluginProblem: { reason: 'pluginNotLoaded', text }, health: { reason: 'pluginNotLoaded', text, fix: 'restart' } };
  const st = D.windowStatus(dead, { now: NOW });
  assert.deepEqual([st.word, st.key, st.tone], ['Plugin stopped', 'pluginNotLoaded', 'crit']);
  assert.deepEqual(D.windowStatus({ ...dead, health: null }, { now: NOW }).key, 'pluginNotLoaded', 'from pluginProblem alone too');
  // The Synced window list says why before anyone presses; the row's button is Restart (projectPanel.js).
  const map = { machines: [{ id: 'win', label: 'MIA' }], studios: [{ ...dead, machine: 'win' }], rojo: [] };
  const picked = D.syncChoices({ holder: null, windows: [{ target_studio_id: 'win:q4', machine: 'win', name: 'q4 sprint', kind: 'user', allowed: true, compatible: true, placeMatches: true }] }, map, () => 'MIA');
  assert.equal(picked.choices[0].stopped, true);
  assert.equal(D.choiceSub(picked.choices[0]), 'plugin stopped');
  // The gateway's answer reads as its sentence and a Restart, never "Plugin not installed" / Install.
  const err = describeError({ status: 409, body: { ok: false, error: text, reason: 'pluginRestart', refused: true } });
  assert.notEqual(err.action, 'install');
  assert.doesNotMatch(err.text, /not installed/i);
});

test('route names (devices.routes): a hand-added route by its own name, else its address; entries as strings or objects', async () => {
  const U = await import('../dashboard/ui.js');
  assert.equal(U.routeName({ kind: 'manual', id: '10.8.0.4:4760', name: 'Office VPN' }), 'Office VPN');
  assert.equal(U.routeName({ kind: 'manual', id: '10.8.0.4:4760' }), '10.8.0.4:4760');
  assert.deepEqual(U.routeEntry('lan'), { id: 'lan', kind: 'lan' });
  assert.deepEqual(U.routeEntry('10.8.0.4:4760'), { id: '10.8.0.4:4760', kind: 'manual', address: '10.8.0.4:4760' });
  assert.deepEqual(U.routeEntry({ kind: 'tailscale' }), { id: 'tailscale', kind: 'tailscale' });
  assert.deepEqual(U.routeEntry({ kind: 'manual', name: 'Office VPN', address: '10.8.0.4:4760' }), { id: '10.8.0.4:4760', kind: 'manual', address: '10.8.0.4:4760', name: 'Office VPN' });
  assert.equal(D.linkText({ kind: 'device', via: 'manual', routes: [{ id: '10.8.0.4:4760', kind: 'manual', name: 'Office VPN', state: 'inUse' }] }), 'Office VPN');
});

test("run_playtest's held room shows on Devices (the user 2026-12-12: an agent heard MacBook was full while its card said 2 of 4): a share still starting and a multiplayer test's server and players are rows, counted in N of M", async () => {
  const { heldRows } = await import('../src/core/testCopy.js');
  const since = '2026-12-04T11:58:00Z';
  const hold = (id, extra) => ({ id, since, machine: 'agent', run: `run_${id}`, project: 'Hollow Game', purpose: `purpose ${id}`, target: null, weight: 1, ...extra });
  const listed = [{ target: 'agent:alley', machine: 'agent', run: 'run_a', kind: 'test' }, { target: '', machine: 'agent', run: 'run_c', kind: 'test', state: 'starting' }];
  const rows = heldRows([
    hold('a', { target: 'agent:alley', weight: 3 }), // open, with its server and 2 players
    hold('b', { claimed: true }), // the test copies' room took it, not listed yet
    hold('w'), // took a run_playtest slot but still waits for the test copies' room (EDU "3 of 2", the user 2026-12-12): no Studio, no row
    hold('w2', { weight: 3 }), // a waiting multiplayer share holds no room for its players either
    hold('c'), // being made: the test copies already list it
    hold('d', { machine: null }), // no machine yet: nothing to show
  ], listed);
  assert.deepEqual(rows.map((r) => [r.heldId, r.state, r.slots, r.players ?? null, r.copyOf ?? null]), [
    ['a:players', 'players', 2, 2, 'agent:alley'],
    ['b:copy', 'starting', 1, null, null],
  ]);
  assert.equal(rows[1].purpose, 'purpose b');
  assert.equal(rows[1].run, 'run_b', 'a starting share is part of its run');
  assert.equal(rows[0].run, undefined, 'room for players is no part of a run (Part N of M)');

  // On the card: 2 open + 1 starting + 2 reserved = 5 of 5, the test's clients right below its copy.
  const map = sampleMap();
  const agent = map.machines.find((m) => m.id === 'agent');
  Object.assign(agent, { testCopiesMax: 5, testCopiesOpen: 5 });
  agent.projects.push({ key: 'Hollow Game', name: null, rojo: [], studios: [], testCopies: rows.map((r) => ({ target: '', purpose: r.purpose, state: r.state, file: null, placeId: null, project: r.project })) });
  map.testCopies.push(...rows);
  const col = D.buildModel(map, NOW).columns.find((c) => c.id === 'agent');
  const box = col.groups.find((g) => g.name === 'Tasks');
  assert.equal(box.count, '5 of 5');
  assert.equal(box.full, true);
  const names = box.rows.map((r) => [r.name, r.status.word]);
  const at = names.findIndex(([n]) => n === 'Alley combat loop');
  assert.deepEqual(names.slice(at + 1, at + 3), [['Client 1', 'Reserved'], ['Client 2', 'Reserved']]);
  assert.deepEqual(box.rows.filter((r) => r.branch).map((r) => r.opens), Array(2).fill('agent:alley'), "only the clients, and a click opens the copy's panel");
  assert.equal(box.rows.length, 5, 'a row for every slot in 5 of 5');
  assert.ok(names.some(([n, w]) => n === 'purpose b' && w === 'Starting'), JSON.stringify(names));
  assert.equal(new Set(box.rows.map((r) => r.id)).size, box.rows.length, 'every row its own id');
});

test('a multiplayer test an agent or the user starts themselves takes one slot per Studio that plays, and has its clients under it (the user 2026-12-26: "a server and 2 clients would be 3 slots", "remove the server", "just make it come under the test slot row")', async () => {
  const { heldRows, playSessionsOf } = await import('../src/core/testCopy.js');
  const window = (parent, copy, role, playerNumber = null) => ({ machine: 'agent', playSession: { role, playerNumber, parentStudioId: parent, parentTestCopy: copy ? parent : null, parentName: 'Its name' } });
  const test3 = (parent, copy) => [window(parent, copy, 'client', 2), window(parent, copy, 'server'), window(parent, copy, 'client', 1)];
  const copies = [{ target: 'agent:alley', machine: 'agent', kind: 'test', project: 'Hollow Game', purpose: 'By hand', openedAt: 'x', lastUsedAt: 'x' }];
  const slots = (holds, rows) => heldRows(holds, copies, playSessionsOf(rows)).map((r) => [r.heldId, r.slots, r.players, r.copyOf]);
  assert.deepEqual(slots([], [{ machine: 'agent', playSession: null }]), [], 'no test: no rows');
  assert.deepEqual(slots([], test3('agent:alley', true)), [['agent:alley:players', 2, 2, 'agent:alley']], "3 with the copy's own slot");
  assert.deepEqual(slots([], test3('agent:own', false)), [['agent:own:players', 3, 2, 'agent:own']], 'from a Studio that is no copy: all 3');
  const hold = { id: 'h1', machine: 'agent', run: 'r', project: 'Hollow Game', purpose: 'p', target: 'agent:alley', weight: 3, clients: 2, since: 'x' };
  assert.deepEqual(slots([hold], test3('agent:alley', true)), [['h1:players', 2, 2, 'agent:alley']], 'the room run_playtest holds and the test in it are the same slots');
  assert.deepEqual(slots([{ ...hold, weight: 1, clients: 0 }], []), [], 'its test is done');

  // Its rows: no server; each client keeps its number; what is not open yet is Reserved.
  const parent = { kind: 'copy', id: 'agent:alley' };
  const tree = (...a) => D.testTree(parent, ...a).map((r) => [r.name, r.status.word]);
  assert.deepEqual(tree([]), []);
  assert.deepEqual(tree([{ role: 'server' }]), []);
  assert.deepEqual(tree([{ role: 'client', playerNumber: 2 }, { role: 'server' }, { role: 'client', playerNumber: 1 }]), [['Client 1', 'In Play'], ['Client 2', 'In Play']]);
  assert.deepEqual(tree([{ role: 'server' }, { role: 'client', playerNumber: 2 }], 2), [['Client 1', 'Reserved'], ['Client 2', 'In Play']]);
  assert.deepEqual(tree([{ role: 'client', playerNumber: null }], 2), [['Client 1', 'In Play'], ['Client 2', 'Reserved']]);

  // In the user's own Studio: under its Studio windows row.
  const map = sampleMap();
  const own = map.studios.find((s) => s.machine === 'win');
  own.playSessions = [{ id: 'win:s', role: 'server' }, { id: 'win:c', role: 'client', playerNumber: 1 }];
  const windows = D.buildModel(map, NOW).columns.find((c) => c.id === 'win').groups.find((g) => g.name === 'Studio windows').rows;
  const at = windows.findIndex((r) => r.id === own.id);
  assert.deepEqual(windows.filter((r) => r.branch).map((r) => [r.kind, r.name]), [['studio', 'Client 1']]);
  assert.equal(windows[at + 1].name, 'Client 1');
});

test("a run's copy still being made (no window) has its test's clients too, under its own row; with no row of its own, the test's row stands in", async () => {
  const { heldRows } = await import('../src/core/testCopy.js');
  const made = { target: '', machine: 'agent', file: '', run: 'run_x', kind: 'test', state: 'starting', project: 'Hollow Game', purpose: 'Duel', openedAt: 'x', lastUsedAt: 'x' };
  const rows = heldRows([{ id: 'x', machine: 'agent', run: 'run_x', project: 'Hollow Game', purpose: 'Duel', target: null, claimed: true, weight: 3, clients: 2, since: 'x' }], [made]);
  assert.equal(rows.length, 1);
  const map = sampleMap();
  const agent = map.machines.find((m) => m.id === 'agent');
  agent.projects.push({ key: 'Hollow Game', name: null, rojo: [], studios: [], testCopies: [made, ...rows].map((r) => ({ target: '', purpose: r.purpose, state: r.state, file: null, placeId: null, project: r.project })) });
  map.testCopies.push(made, ...rows);
  const box = D.buildModel(map, NOW).columns.find((c) => c.id === 'agent').groups.find((g) => g.name === 'Tasks');
  const at = box.rows.findIndex((r) => r.name === 'Duel');
  const drawn = (/** @type {*[]} */ list) => list.map((r) => [Boolean(r.branch), r.name]);
  assert.deepEqual(drawn(box.rows.slice(at, at + 3)), [[false, 'Duel'], [true, 'Client 1'], [true, 'Client 2']]);

  map.testCopies.splice(map.testCopies.indexOf(made), 1);
  agent.projects.at(-1).testCopies.shift();
  const alone = D.buildModel(map, NOW).columns.find((c) => c.id === 'agent').groups.find((g) => g.name === 'Tasks');
  assert.deepEqual(drawn(alone.rows.slice(-3)), [[false, 'Duel'], [true, 'Client 1'], [true, 'Client 2']]);
});

test('an asset warning is for agents only: Devices says nothing of it (the user 2026-12-30: "remove assets arent loading")', () => {
  const m = { enabled: true, state: 'connected', signIn: 'signed_in', roles: [], assetWarning: { game: 'Hollow Game', text: "Assets aren't loading on Mac (Studio signed in as @other): …", account: '@other', at: new Date(NOW).toISOString() } };
  const out = D.machineState(m, { studios: 1, copies: 0, rojo: 0, hub: false, now: NOW });
  assert.equal(out.level, 'fine');
  assert.equal(out.error, null);
  assert.deepEqual(out.problems, []);
  assert.equal(out.sub, '');
  assert.doesNotMatch(fs.readFileSync(new URL('../dashboard/views/devices.js', import.meta.url), 'utf8'), /assetWarning|Assets aren/, 'nor its panel');
});

test('a project synced into a window on a machine that is offline (the user 2026-12-12): one grey line naming it, no row to move into', () => {
  const labelOf = (/** @type {string} */ m) => (m === 'igloo' ? 'Second PC' : m);
  assert.equal(D.holderDownLine({ target_studio_id: 'igloo:pc', machine: 'igloo', name: 'Hollow Game', down: true }, labelOf), 'Synced to Hollow Game on Second PC, which is offline.');
  assert.equal(D.holderDownLine({ target_studio_id: 'igloo:pc', machine: 'igloo', name: null, down: true }, labelOf), 'Synced to a window on Second PC, which is offline.');
  assert.equal(D.holderDownLine({ target_studio_id: 'igloo:pc', machine: 'igloo', name: 'Hollow Game' }, labelOf), null, 'a reachable holder is its ticked row');
  assert.equal(D.holderDownLine(null, labelOf), null);
});

test('a machine\'s Studio account reads "<account> since <time>", never the account before it (the user 2026-12-12: "remove was not needed"; Activity keeps it)', () => {
  const js = fs.readFileSync(new URL('../dashboard/views/devices.js', import.meta.url), 'utf8');
  assert.match(js, /`\$\{acct\.account\} since \$\{localTime\(acct\.changedAt\)\}`/);
  assert.doesNotMatch(js, /acct\.previous|· was /);
});

test('a copy on another account than the one before it (PLAYTESTS_SCRIPTED_ACCOUNT_WARNING_TEXT) puts nothing on the card: agents read it, the card stays plain (the user 2026-12-19: "remove this subtitle thing")', () => {
  const m = { enabled: true, state: 'connected', signIn: 'signed_in', roles: [], accountWarning: { account: '@other', previous: '@usual', text: 'Studio on Mac ran this copy signed in as @other, not @usual as for its copies before: …', at: new Date(NOW).toISOString() } };
  const out = D.machineState(m, { studios: 1, copies: 0, rojo: 0, hub: false, now: NOW });
  assert.equal(out.level, 'fine');
  assert.equal(out.error, null);
  assert.deepEqual(out.problems, []);
  assert.equal(out.sub, '');
});

test('a picked row on the map shows picked whatever its look (the user 2026-12-13: "when i click the project it doesnt highlight")', () => {
  // The cascade for plain class selectors in devices.css: the most classes wins, then the later rule.
  const css = fs.readFileSync(new URL('../dashboard/views/devices.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  /** @type {{classes: string[], order: number, border: string}[]} */
  const rules = [];
  let order = 0;
  for (const m of css.matchAll(/([^{}]+)\{([^}]*)\}/g)) {
    const decl = m[2];
    const border = /(?:^|;)\s*border-color\s*:\s*([^;]+)/.exec(decl)?.[1] ?? /(?:^|;)\s*border\s*:\s*([^;]+)/.exec(decl)?.[1];
    order += 1;
    if (!border) continue;
    for (const sel of m[1].split(',').map((x) => x.trim())) {
      if (/^(\.[\w-]+)+$/.test(sel)) rules.push({ classes: sel.slice(1).split('.'), order, border: border.trim() });
    }
  }
  const winner = (/** @type {string[]} */ has) => rules.filter((r) => r.classes.every((c) => has.includes(c)))
    .sort((a, b) => b.classes.length - a.classes.length || b.order - a.order)[0];
  const looks = [['pj', 'idle'], ['pj', 'use'], ['pj', 'needs'], ['pj', 'critical'], ['idle'], ['use'], ['sync'], ['copy', 'use'], ['copy'], ['needs'], ['critical'], ['from']];
  for (const look of looks) {
    const w = winner(['dv-row', ...look, 'sel']);
    assert.ok(w && w.border.includes('var(--accent)'), `a picked .dv-row.${look.join('.')} has the accent border (got ${w?.border} from .${w?.classes.join('.')})`);
  }
});

test('a machine panel\'s Playtests section (the user 2026-12-15: "have a playtests thing here so you can enable / disable playtests and change the amounts for each device. should be above studio windows"): the Settings page\'s own two settings, written the same way; agents still may not', async (t) => {
  const src = fs.readFileSync(new URL('../dashboard/views/devices.js', import.meta.url), 'utf-8');
  assert.match(src, /playtestSection\(c, m, hub\),\s*panelSection\('Studio windows'/, 'above Studio windows');
  assert.match(src, /post\('\/settings', \{ rule, scope: 'machine', target: machineId, value \}\)/, 'the Settings page\'s write, nothing of its own');
  assert.deepEqual(D.PLAYTEST_RULES, { 'machines.mode': 'Mode', 'testCopies.maxPerMachine': 'Test copies at once', 'studio.launch.placesAgentsCantOpen': "Places agents can't open", 'blender.allowed': 'Can open Blender' });
  // The Mode section (the user 2026-12-19): Off, Developer, Playtest, Both; copies in Playtest/Both, places in Developer/Both.
  assert.deepEqual(D.MODES.map((x) => x.label), ['Off', 'Developer', 'Playtest', 'Both']);
  assert.deepEqual(['off', 'developer', 'playtest', 'both'].map((x) => D.modeRows(x)), [
    { copies: false, places: false, blender: false }, { copies: false, places: true, blender: true }, { copies: true, places: false, blender: true }, { copies: true, places: true, blender: true }]);
  assert.equal(D.panelPlaceId(' https://www.roblox.com/games/123456/Hollow-Game '), '123456');
  assert.equal(D.panelPlaceId('987'), '987');
  const m = await startGateway([mockMachine('win'), mockMachine('agent')], { mode: 'full' });
  t.after(() => m.close());
  const machineOf = async (id) => (await m.api('GET', '/devices-map')).body.machines.find((x) => x.id === id);
  assert.equal((await machineOf('agent')).roles.includes('playtests'), false, 'off by default off the hub');
  assert.equal((await m.api('POST', '/settings', { rule: 'machines.mode', scope: 'machine', target: 'agent', value: 'both' })).status, 200);
  assert.equal((await m.api('POST', '/settings', { rule: 'testCopies.maxPerMachine', scope: 'machine', target: 'agent', value: 4 })).status, 200);
  const agent = await machineOf('agent');
  assert.deepEqual([agent.roles.includes('playtests'), agent.mode, agent.testCopiesMax, agent.placesAgentsCantOpen], [true, 'both', 4, []], 'what the section reads back');
  const changes = (await m.api('GET', '/settings/history')).body.changes;
  assert.deepEqual(changes.slice(-2).map((c) => [c.rule, c.target]), [['machines.mode', 'agent'], ['testCopies.maxPerMachine', 'agent']], 'History has both (newest last), with Undo');
  const bad = await m.api('POST', '/settings', { rule: 'testCopies.maxPerMachine', scope: 'machine', target: 'agent', value: 0 });
  assert.equal(bad.status, 400, 'the setting\'s own range check; the panel shows its line');
  const agentTry = await m.call('settings_update', { rule: 'machines.mode', machine: 'agent', value: 'developer' });
  assert.match(JSON.stringify(agentTry), /safety rail: only the user changes it/, 'agents still may not');
  assert.equal((await machineOf('agent')).roles.includes('playtests'), true);
});

test("the open machine panel redraws when its Mode, Test copies at once or Places agents can't open change, and when a save finishes (QA 2026-12-20: a Mode click said Saved but the panel kept the old mode)", () => {
  const js = fs.readFileSync(new URL('../dashboard/views/devices.js', import.meta.url), 'utf8');
  const extra = js.match(/const panelExtra = sel\?\.kind === 'machine'\s*\?\s*\[([\s\S]*?)\]\s*:/)?.[1] ?? '';
  for (const field of ['mode', 'testCopiesMax', 'placesAgentsCantOpen']) assert.match(extra, new RegExp(`selMachine\\?\\.${field}\\b`), `panelExtra watches ${field}`);
  assert.match(extra, /playtestSaid\.entries\(\)/, 'panelExtra watches the Mode section\'s save state');
});
