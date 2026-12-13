// A place row's one Open (the user 2026-12-13: "remove open · <machine> and that window button and replace it with a open
// button that lets you pick which device", "sorted by recently opened"): placeMachines orders the machines it lists,
// and the devices map carries each machine's last opens. Pure functions and a mock gateway only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mockMachine, startGateway } from './helpers.mjs';

// The dashboard's modules read the page's address and storage when they load.
globalThis.location = /** @type {*} */ ({ hash: '', pathname: '/', search: '', origin: 'http://127.0.0.1:1', port: '1' });
globalThis.sessionStorage = /** @type {*} */ ({ getItem: () => null, setItem: () => {} });
globalThis.history = /** @type {*} */ ({ replaceState: () => {}, pushState: () => {} });
const { placeMachines } = await import('../dashboard/views/projectPanel.js');

test('placeMachines: where this place was opened last first, then by last open of any place, never-used last in the map\'s order', () => {
  const map = { machines: [
    { id: 'a', label: 'Alpha', state: 'connected' },
    { id: 'b', label: 'Bravo', state: 'connected', lastOpenAt: '2026-12-13T10:00:00Z', placesOpenedAt: { 5: '2026-12-13T09:00:00Z' } },
    { id: 'c', label: '', state: 'disconnected' },
    { id: 'd', label: 'Delta', state: 'connected', lastOpenAt: '2026-12-13T12:00:00Z', placesOpenedAt: {}, formFactor: 'laptop' },
    { id: 'e', label: 'Echo', state: 'connected', lastOpenAt: '2026-12-13T11:00:00Z', placesOpenedAt: { 5: '2026-12-13T11:00:00Z' } },
  ] };
  const out = placeMachines(map, { placeId: 5, windows: [{ machine: 'b', target_studio_id: 'b:1' }] });
  assert.deepEqual(out.map((m) => m.id), ['e', 'b', 'd', 'a', 'c']);
  assert.deepEqual(out.find((m) => m.id === 'b'), { id: 'b', label: 'Bravo', icon: 'monitor', window: 'b:1', up: true });
  assert.deepEqual([out.find((m) => m.id === 'c').label, out.find((m) => m.id === 'c').up], ['c', false], 'no label: its id; down: not up');
  assert.equal(out.find((m) => m.id === 'd').icon, 'laptop');
  assert.deepEqual(placeMachines(null, { placeId: 5 }), []);
});

test('the place row: one Open that lists the machines in place; no Open · <machine> words, no Window button', () => {
  const panel = fs.readFileSync(new URL('../dashboard/views/projectPanel.js', import.meta.url), 'utf8');
  assert.doesNotMatch(panel, /'Window ›'|`Open · \$\{|'Open in Studio'/);
  assert.match(panel, /class: 'pj-pl-pick', role: 'listbox'/);
  assert.match(panel, /else void openPlace\(p, pl, m\.id\)/, 'a closed machine opens it there');
  assert.match(panel, /if \(m\.window\) ctx\.jumpTo\(`#\/devices\/window\//, 'an open one goes to its window');
});

test('/api/devices-map: each machine\'s lastOpenAt and placesOpenedAt from the launcher\'s opens', async (t) => {
  const g = await startGateway([mockMachine('win'), mockMachine('other')]);
  t.after(() => g.close());
  const at = Date.parse('2026-12-13T10:00:00Z');
  g.gw.features.launch.launcher.recentOpens = () => new Map([['other', { at, places: new Map([[5, at]]) }]]);
  const map = (await g.api('GET', '/devices-map')).body;
  const other = map.machines.find((/** @type {*} */ m) => m.id === 'other');
  assert.deepEqual([other.lastOpenAt, other.placesOpenedAt], ['2026-12-13T10:00:00.000Z', { 5: '2026-12-13T10:00:00.000Z' }]);
  const win = map.machines.find((/** @type {*} */ m) => m.id === 'win');
  assert.deepEqual([win.lastOpenAt, win.placesOpenedAt], [null, {}]);
});
