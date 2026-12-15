// A machine's grey route line on Devices (the user 2026-12-12 "1. A": one short grey line while a route fails and another
// carries the link, plain words, nothing when every route works or none does) and the pairing Code window's addresses
// (the user 2026-12-12 "2. A": the home-network one and the Tailscale one, the person picks). Pictures:
// bin/demo.mjs --route-fail + scripts/shoot.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = /** @type {*} */ ({ hash: '', pathname: '/', search: '', origin: 'http://127.0.0.1:1', port: '1' });
globalThis.sessionStorage = /** @type {*} */ ({ getItem: () => null, setItem: () => {} });
globalThis.history = /** @type {*} */ ({ replaceState: () => {}, pushState: () => {} });
const U = await import('../dashboard/ui.js');
const D = await import('../dashboard/views/devices.js');
const A = await import('../dashboard/views/addMachine.js');

const counts = { studios: 0, copies: 0, rojo: 0, hub: false, now: Date.parse('2026-12-12T18:00:00Z') };
// worked: the route has carried the link or answered from this machine before (the hub keeps it, deviceLink.js noteWorked).
const lan = (state, reason, worked = true) => ({ id: 'lan', kind: 'lan', url: 'ws://192.0.2.10:4760/devices', found: 'auto', state, worked, ...(reason ? { reason } : {}) });
const ts = (state, reason, worked = true) => ({ id: 'tailscale', kind: 'tailscale', url: 'ws://hub.example.ts.net:4760/devices', found: 'auto', state, worked, ...(reason ? { reason } : {}) });
const machine = (routes, extra = {}) => ({ id: 'm1', enabled: true, state: 'connected', reach: { kind: 'device', routes }, ...extra });

test('the plain words for why a route failed', () => {
  assert.equal(U.routeFailWords('Opening handshake has timed out'), 'timed out');
  assert.equal(U.routeFailWords('connect ETIMEDOUT 192.0.2.10:4760'), 'timed out');
  assert.equal(U.routeFailWords('The operation was aborted due to timeout'), 'timed out');
  assert.equal(U.routeFailWords('connect ECONNREFUSED 127.0.0.1:4760'), 'refused');
  assert.equal(U.routeFailWords('getaddrinfo ENOTFOUND hub.example.ts.net'), 'name not found');
  assert.equal(U.routeFailWords('connect EHOSTUNREACH 192.0.2.10:4760'), 'no network path');
  assert.equal(U.routeFailWords('read ECONNRESET'), 'connection dropped');
  assert.equal(U.routeFailWords('skipped: this pairing holds no pin for TLS on the LAN'), 'pair again to use it');
  assert.equal(U.routeFailWords("the hub's certificate is not the one this machine was paired with"), 'wrong certificate');
  assert.equal(U.routeFailWords('Unexpected server response: 404'), 'not the hub');
  assert.equal(U.routeFailWords('something new'), '', 'nothing plain fits: the line says only that it fails');
  assert.equal(U.routeFailWords(null), '');
});

test('the card line: one route failing while another carries the link, in plain words; nothing otherwise', () => {
  assert.equal(U.routeFailLine({ routes: [lan('inUse'), ts('offline', 'Opening handshake has timed out')] }), 'Tailscale route fails: timed out');
  assert.equal(U.routeFailLine({ routes: [lan('offline', 'connect EHOSTUNREACH 192.0.2.10:4760'), ts('inUse')] }), 'LAN route fails: no network path');
  assert.equal(U.routeFailLine({ routes: [lan('inUse'), ts('offline')] }), 'Tailscale route fails', 'an app from before causes: no cause');
  const office = { id: 'office.example', kind: 'manual', name: 'Office VPN', url: 'ws://office.example:4760/devices', state: 'offline', worked: true, reason: 'getaddrinfo ENOTFOUND office.example' };
  assert.equal(U.routeFailLine({ routes: [lan('inUse'), office] }), 'Office VPN route fails: name not found', 'a route added by hand goes by its own name');
  assert.equal(U.routeFailLine({ routes: [lan('inUse'), ts('standby')] }), null, 'every route works: nothing');
  assert.equal(U.routeFailLine({ routes: [lan('inUse'), ts('unknown')] }), null, 'not tried yet: nothing');
  assert.equal(U.routeFailLine({ routes: [lan('offline', 'x'), ts('offline', 'y')] }), null, 'none carries the link: the offline state says it');
  assert.equal(U.routeFailLine({}), null);
  assert.equal(U.routeFailLine(null), null);
});

test('the card line only for a route that has worked from that machine before (the user 2026-12-13: a card said "LAN route fails" while that machine had never used its LAN route); one that never did stays in list_devices routes', () => {
  assert.equal(U.routeFailLine({ routes: [lan('offline', 'Opening handshake has timed out', false), ts('inUse')] }), null, 'never worked from here: nothing on the card');
  assert.equal(U.routeFailLine({ routes: [lan('offline', 'x'), ts('inUse')].map((r) => { const { worked, ...rest } = r; return rest; }) }), null, 'a hub from before worked: nothing');
  assert.equal(U.routeFailLine({ routes: [lan('offline', 'Opening handshake has timed out'), ts('inUse')] }), 'LAN route fails: timed out', 'it worked before and fails now: the line');
  assert.equal(U.routeFailLine({ routes: [lan('inUse'), ts('offline', 'x', false), { id: 'vpn', kind: 'manual', name: 'Office VPN', state: 'offline', worked: true, reason: 'connect ECONNREFUSED 1' }] }), 'Office VPN route fails: refused', 'the one that worked, past one that never did');
  const st = D.machineState(machine([lan('offline', 'connect ETIMEDOUT 192.0.2.10:4760', false), ts('inUse')]), counts);
  assert.equal(st.sub, '', 'no card line');
  assert.equal(st.level, 'fine');
});

test("the machine card: the route line is its grey subtitle, never an error or a problem; a machine that is down shows only that it's down", () => {
  const st = D.machineState(machine([lan('inUse'), ts('offline', 'connect ETIMEDOUT 100.64.0.1:4760')]), counts);
  assert.equal(st.error, null, 'no red word');
  assert.equal(st.sub, 'Tailscale route fails: timed out');
  assert.equal(st.level, 'fine', 'no colour on the card');
  assert.deepEqual(st.problems, [], 'not a problem: no banner, no button');
  assert.equal(D.machineState(machine([lan('inUse'), ts('standby')]), counts).sub, '', 'every route works: no line');
  const down = D.machineState(machine([lan('offline', 'x'), ts('offline', 'y')], { state: 'down', downSince: '2026-12-12T17:50:00Z' }), counts);
  assert.ok(down.offline);
  assert.ok(!String(down.sub).includes('route fails'), 'no second message when no route works');
});

test('the Code window lists every address the hub has open, named, and the person picks', () => {
  const hubs = [{ kind: 'tailscale', url: 'http://hub.example.ts.net:4760' }, { kind: 'lan', url: 'http://192.0.2.10:4760' }];
  assert.deepEqual(A.hubChoices({ hub: hubs[0], hubs }), [
    { label: 'Tailscale', address: 'hub.example.ts.net:4760' },
    { label: 'Home network', address: '192.0.2.10:4760' },
  ]);
  assert.deepEqual(A.hubChoices({ hub: hubs[1], hubs: [hubs[1]] }), [{ label: 'Home network', address: '192.0.2.10:4760' }], 'only the LAN open');
  assert.deepEqual(A.hubChoices({ hub: hubs[0] }), [{ label: 'Tailscale', address: 'hub.example.ts.net:4760' }], 'a hub from before the list: its one address');
  assert.deepEqual(A.hubChoices({ hub: null, hubs: [] }), [], 'open on this PC only: no address');
  assert.deepEqual(A.hubChoices({ hubs: [hubs[1], hubs[1]] }).length, 1, 'the same address once');
});
