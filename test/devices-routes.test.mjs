// The one route picker of a paired device (src/devices/routes.js): the order the
// device link dials the hub's routes in, and the origin the app's window and
// requests use for the route the link is on (app/shell.js follows it; it never
// probes on its own).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hubBase, linkUrl, pairedOrigin, portOf, routeOrigin, routeRank, routesOf, withPort } from '../src/devices/routes.js';
import { DEVICES_LINK_PATH, DEVICES_ROUTE_ORDER } from '../src/constants/devices.js';

const PIN = 'AB:'.repeat(31) + 'AB'; // a made-up certificate pin, in the colon form normalPin takes
const LAN = `ws://192.168.1.40:4760${DEVICES_LINK_PATH}`;
const TAILNET = `ws://hub.tail0a1b2c.ts.net:4760${DEVICES_LINK_PATH}`;

test('routesOf: the hub\'s routes best first (DEVICES_ROUTE_ORDER), then the paired address and its next port, each URL once', () => {
  const p = {
    hubUrl: 'http://hub.test:4760', nextPort: 4800,
    routes: [{ kind: 'tailscale', url: TAILNET }, { kind: 'lan', url: LAN }, { kind: 'lan', url: LAN }, { kind: 'lan', url: 'http://not-a-link:1' }],
  };
  assert.deepEqual(routesOf(p), [
    { kind: 'lan', url: LAN },
    { kind: 'tailscale', url: TAILNET },
    { kind: 'manual', url: `ws://hub.test:4760${DEVICES_LINK_PATH}` },
    { kind: 'manual', url: `ws://hub.test:4800${DEVICES_LINK_PATH}` },
  ]);
  assert.deepEqual(routesOf({ hubUrl: 'https://hub.test:4760' }), [{ kind: 'manual', url: `wss://hub.test:4760${DEVICES_LINK_PATH}` }], 'no routes yet: the paired address');
  assert.ok(DEVICES_ROUTE_ORDER.every((kind, i) => routeRank(kind) === i));
  assert.equal(routeRank('something-else'), DEVICES_ROUTE_ORDER.length, 'an unknown kind comes last');
});

test('routeOrigin: the window\'s origin for a route is https on the LAN when the pairing keeps the hub\'s pin, else as the route says', () => {
  const pinned = { hubUrl: 'http://192.168.1.40:4760', hubPin: PIN };
  assert.equal(routeOrigin(LAN, pinned), 'https://192.168.1.40:4760', 'the LAN takes only TLS (DEVICES_LINK_TLS)');
  assert.equal(routeOrigin(LAN, { hubUrl: pinned.hubUrl }), 'http://192.168.1.40:4760', 'no pin: as the route says');
  assert.equal(routeOrigin(TAILNET, pinned), 'http://hub.tail0a1b2c.ts.net:4760', 'the tailnet stays plain');
  assert.equal(routeOrigin(`ws://127.0.0.1:4760${DEVICES_LINK_PATH}`, pinned), 'http://127.0.0.1:4760', 'loopback stays plain');
  assert.equal(routeOrigin(`wss://hub.example:443${DEVICES_LINK_PATH}`, null), 'https://hub.example');
  assert.equal(pairedOrigin(pinned), 'https://192.168.1.40:4760');
  assert.equal(pairedOrigin({ hubUrl: 'http://hub.tail0a1b2c.ts.net:4760', hubPin: PIN }), 'http://hub.tail0a1b2c.ts.net:4760');
});

test('hub addresses: bases, link URLs and ports', () => {
  assert.equal(hubBase('192.168.1.10:5760'), 'http://192.168.1.10:5760');
  assert.equal(hubBase(`wss://hub.example:5760${DEVICES_LINK_PATH}`), 'https://hub.example:5760');
  assert.equal(linkUrl('https://hub.example:5760'), `wss://hub.example:5760${DEVICES_LINK_PATH}`);
  assert.equal(withPort('http://hub.test:4760', 4800), 'http://hub.test:4800');
  assert.equal(portOf(LAN), 4760);
  assert.equal(portOf('http://hub.test'), null);
});
