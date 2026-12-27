// Devices on a phone (dashboard/views/devicesPhone.js): what each machine's card and rows say, and their order. The
// list itself is checked in a real browser in test/dashboard-devices-windows.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = /** @type {*} */ ({ hash: '', pathname: '/', search: '', origin: 'http://127.0.0.1:1', port: '1' });
globalThis.sessionStorage = /** @type {*} */ ({ getItem: () => null, setItem: () => {} });
globalThis.history = /** @type {*} */ ({ replaceState: () => {}, pushState: () => {} });
const D = await import('../dashboard/views/devices.js');
const P = await import('../dashboard/views/devicesPhone.js');

const lib = { rowProblem: D.rowProblem, emptyCardText: D.emptyCardText };
const card = (/** @type {*} */ c) => P.phoneCard(c, lib);
const row = (/** @type {*} */ o = {}) => ({ kind: 'studio', id: 'win:a', name: 'Hollow Game', status: { word: 'Idle', tone: 'idle' }, ...o });
const crit = { word: 'Not answering', key: 'notAnswering', tone: 'crit' };
const warn = { word: 'Sync needed', key: 'syncNeeded', tone: 'warn' };
const column = (/** @type {*} */ o = {}) => ({
  id: 'win', label: 'Windows PC', hub: true, machine: { enabled: true, state: 'connected', testCopiesMax: 3, ...o.machine },
  state: { level: 'fine', sub: '', offline: false, problems: [], ...o.state }, groups: o.groups ?? [],
});
const windows = (/** @type {*[]} */ ...rows) => ({ key: '__windows', name: 'Studio windows', rows });

test('a card says what is open, counting a multiplayer test as its one copy', () => {
  const c = column({ groups: [
    { key: '__projects', rows: [row({ kind: 'rojo' }), row({ kind: 'rojo' }), row({ kind: 'rojo' })] },
    windows(row()),
    { key: '__copies', count: '3 of 3', rows: [row({ kind: 'copy' }), row({ kind: 'copy', branch: true }), row({ kind: 'copy', branch: true })] },
  ] });
  assert.deepEqual(card(c), { level: 'fine', phrase: '', note: '', summary: '3 Rojo projects · 1 Studio window · 3 of 3 test copies', row: null });
  const noLimit = column({ machine: { testCopiesMax: null }, groups: [{ key: '__copies', count: '1 open', rows: [row({ kind: 'copy' })] }] });
  assert.equal(card(noLimit).summary, '1 test copy');
});

test('a card with nothing on it says why', () => {
  assert.equal(card(column()).note, 'No Studio open');
  assert.equal(card(column({ machine: { windowsListed: false } })).note, 'Looking for Studios…');
  assert.equal(card(column({ state: { sub: 'Assets aren’t loading' } })).note, 'Assets aren’t loading');
});

test('an offline machine says so in grey, with how long; one turned off says Off', () => {
  const down = column({ machine: { state: 'down', downSince: new Date(Date.now() - 3 * 3600000).toISOString() }, state: { level: 'offline', offline: true, problems: [{ key: 'offline', level: 'offline', line: 'Offline' }] } });
  assert.deepEqual(card(down), { level: 'offline', phrase: '', note: 'Offline · 3 h', summary: '', row: null });
  assert.equal(card(column({ machine: { enabled: false }, state: { level: 'offline', offline: true, sub: 'Off' } })).note, 'Off');
});

test('what is wrong comes first: the machine\'s own problem, else its worst row and how many more', () => {
  const signedOut = column({ state: { level: 'critical', problems: [{ key: 'signedOut', level: 'critical', line: 'Sign in to Studio there', since: null }] }, groups: [windows(row())] });
  assert.deepEqual([card(signedOut).phrase, card(signedOut).summary], ['Sign in to Studio there', '1 Studio window']);
  const rows = column({ groups: [windows(row({ status: warn }), row({ status: crit }), row())] });
  const said = card(rows);
  assert.equal(said.level, 'critical', 'the worst row sets the card');
  assert.equal(said.row?.key, 'notAnswering');
  assert.match(said.phrase, / \+1$/);
  assert.equal(card(column({ groups: [windows(row({ status: { word: 'Restarting…', key: 'restarting', tone: 'idle' } }))] })).level, 'fine', 'what fixes itself never colours the card');
});

test('machines that need the user come first, the rest keep the map\'s order', () => {
  const levels = { win: 'fine', agent: 'needs', igloo: 'offline', mini: 'critical', den: 'fixing' };
  const cols = Object.keys(levels).map((id) => ({ id }));
  assert.deepEqual(P.phoneOrder(cols, (c) => /** @type {*} */ (levels)[c.id]).map((c) => c.id), ['mini', 'agent', 'win', 'igloo', 'den']);
});

test('a row\'s second line: where a project syncs, what a window syncs, a copy\'s game, or what is wrong', () => {
  const line = (/** @type {*} */ r) => P.phoneRowLine(r, 'Windows PC', D.rowLevel);
  const rojo = { kind: 'rojo', state: 'running', holder: 'win:a', holderMachine: 'Windows PC', holderWindow: 'Hollow Game', status: { word: '', tone: 'use' } };
  assert.deepEqual(line(rojo), { text: 'Hollow Game', sync: true });
  assert.deepEqual(line({ ...rojo, holderMachine: 'Second PC' }), { text: 'Second PC · Hollow Game', sync: true });
  assert.deepEqual(line({ ...rojo, status: { word: 'Not syncing', state: 'notSyncing', tone: 'idle' } }), { text: 'Not syncing · Hollow Game', level: 'fine' });
  assert.deepEqual(line({ ...rojo, state: 'error', status: { word: 'Failed', key: 'rojoFailed', tone: 'crit' } }), { text: 'Rojo failed', level: 'critical' });
  assert.equal(line({ kind: 'rojo', state: 'running', holder: null, status: { word: 'Idle', tone: 'idle' } }), null);
  assert.deepEqual(line(row({ holdsNames: ['hollow-game'] })), { text: 'hollow-game', sync: true });
  assert.deepEqual(line(row({ status: crit })), { text: 'Not answering', level: 'critical' });
  assert.equal(line(row({ status: { word: 'In use', state: 'inUse', tone: 'use' }, holdsNames: [] })), null, 'its icon says in use');
  assert.deepEqual(line(row({ kind: 'copy', from: 'Hollow Game · Part 1 of 2' })), { text: 'Hollow Game · Part 1 of 2' });
  assert.equal(line(row({ kind: 'copy', branch: true, status: { word: 'Reserved', state: 'reserved', tone: 'idle' } })), null);
});
