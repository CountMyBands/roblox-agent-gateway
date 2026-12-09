// The hub certificate's pin travels with pairing (src/tls/hubCert.js,
// src/machines/pairing.js, src/machines/deviceLink.js, src/devices/client.js;
// ROJO_LINKS_LAN_ENCRYPTED): a new pairing gets it in the code exchange's
// answer; an old pairing (made before pins) is never given one by the hub's
// welcome over the device link, and a different pin later is never taken. The
// hub is the full gateway on loopback ports the OS picks; the device is the
// real device client with the mock Studio MCP and a fake place host.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createGateway } from '../src/core/gateway.js';
import { createDeviceClient } from '../src/devices/client.js';
import { createHubCert, makeSelfSignedCert, pinOf } from '../src/tls/hubCert.js';
import { FakeClock, FakePlaceHost } from '../src/machines/placeHostFake.js';
import { MemorySecretStore, SecretsUnavailable } from '../src/secrets/index.js';
import { NETWORK_ADMIN_TOKEN_HEADER, NETWORK_HUB_CERT_FILE, NETWORK_HUB_CERT_KEY_SECRET_NAME } from '../src/constants/network.js';
import { DEVICES_CLIENT_PAIRING_SECRET_NAME } from '../src/constants/devices.js';
import { MOCK, mockMachine, testDeps, tmpDir, waitFor } from './helpers.mjs';

const CODE = '424242';
// One frozen clock for the hub's link and the app: heartbeats never miss while the full suite loads the CPU.
const LINK_CLOCK = new FakeClock();
// 30 missed beats (3 s): with 3 the hub dropped the link while the full suite loaded the CPU.
const HEARTBEAT = { heartbeatMs: 100, missedHeartbeats: 30, helloTimeoutMs: 500, requestTimeoutMs: 3000, infoTimeoutMs: 1000 };
const CLIENT_TIMING = { reconnectMinMs: 50, reconnectMaxMs: 200, refusedPauseMs: 150, connectTimeoutMs: 400, missedHeartbeats: 8 };

async function hub() {
  const dataDir = tmpDir();
  const gw = await createGateway({
    machines: [mockMachine('win')], dataDir, port: 0, devicePort: 0, mode: 'full',
    deps: testDeps({ addMachines: { randomCode: () => CODE }, devices: { timing: HEARTBEAT, now: LINK_CLOCK.now } }),
  });
  const base = gw.url.replace(/\/mcp$/, '');
  const code = async () => {
    const res = await fetch(`${base}/api/devices/pairing`, { method: 'POST', headers: { [NETWORK_ADMIN_TOKEN_HEADER]: gw.adminToken() } });
    assert.equal(res.status, 201);
  };
  await code();
  const pin = pinOf(fs.readFileSync(path.join(dataDir, NETWORK_HUB_CERT_FILE), 'utf8'));
  return { gw, dataDir, pin, code, deviceBase: `http://127.0.0.1:${gw.devices.listening.port}` };
}

function device(name) {
  const secrets = new MemorySecretStore();
  const host = /** @type {*} */ (new FakePlaceHost({ machine: name, os: 'mac', remote: false, clock: new FakeClock() }));
  const lines = [];
  const client = createDeviceClient({
    secrets, placeHost: host, version: '3.0.0-test', hostname: name, platform: 'darwin', timing: CLIENT_TIMING, now: LINK_CLOCK.now, log: (l) => lines.push(l),
    studioMcp: { kind: 'local', command: process.execPath, args: [MOCK], env: { MOCK_NAME: `${name}-studio`, MOCK_STUDIOS: JSON.stringify([]) } },
  });
  const stored = async () => JSON.parse(await secrets.get(DEVICES_CLIENT_PAIRING_SECRET_NAME));
  return { client, secrets, lines, stored };
}

test('the hub\'s certificate is made once: its key only in the secret store, the same pin after a restart', async () => {
  const dataDir = tmpDir();
  const secrets = new MemorySecretStore();
  const events = [];
  const first = createHubCert({ dataDir, secrets, activity: { event: (e) => events.push(e) } });
  assert.equal(first.pin(), null, 'nothing is made before it is needed');
  const a = await first.ensure();
  assert.equal(first.pin(), a.pin);
  assert.equal(await first.ensure(), a, 'made once');
  const file = fs.readFileSync(path.join(dataDir, NETWORK_HUB_CERT_FILE), 'utf8');
  assert.match(file, /^-----BEGIN CERTIFICATE-----/);
  assert.doesNotMatch(file, /PRIVATE KEY/, 'the key never goes in the file');
  assert.equal(await secrets.get(NETWORK_HUB_CERT_KEY_SECRET_NAME), a.key);
  assert.equal(pinOf(file), a.pin);

  // The next gateway loads the same certificate: no rotation by itself.
  const again = await createHubCert({ dataDir, secrets }).ensure();
  assert.equal(again.pin, a.pin);
  assert.equal(events.length, 1);

  // A key that is gone makes a new one, and says the paired machines must pair again.
  await secrets.delete(NETWORK_HUB_CERT_KEY_SECRET_NAME);
  const said = [];
  const fresh = await createHubCert({ dataDir, secrets, activity: { event: (e) => said.push(e.message) } }).ensure();
  assert.notEqual(fresh.pin, a.pin);
  assert.match(said[0], /must be paired again/);

  // A store that can't be used: a certificate for this run only, nothing written.
  const locked = { get: async () => { throw new SecretsUnavailable('locked'); }, set: async () => { throw new SecretsUnavailable('locked'); } };
  const empty = tmpDir();
  const temp = await createHubCert({ dataDir: empty, secrets: /** @type {*} */ (locked) }).ensure();
  assert.ok(temp.pin);
  assert.equal(fs.existsSync(path.join(empty, NETWORK_HUB_CERT_FILE)), false);
});

test('a new pairing gets the pin with its token; the device link answers rojo.forwards', async () => {
  const { gw, pin, deviceBase } = await hub();
  const d = device('imac');
  try {
    const paired = await d.client.pair({ hubUrl: deviceBase, code: CODE });
    assert.equal(paired.machine, 'imac');
    assert.equal((await d.stored()).hubPin, pin, 'kept with the pairing, in the secret store');
    d.client.start();
    await waitFor(() => d.client.state.state === 'connected', 15000, 'the app to connect');
    assert.equal(d.client.pinned, true);
    // The hub asks the app for its LAN forwards over the real link; an empty list closes them all.
    assert.deepEqual(await gw.devices.call('imac', 'rojo.forwards', { forwards: [] }), { forwards: [] });
  } finally {
    await d.client.stop();
    await gw.close();
  }
});

test('an old pairing (no pin) is never given the pin by the welcome; a different pin later is never taken; pairing again takes it', async () => {
  const { gw, pin, code, deviceBase } = await hub();
  const d = device('imac');
  try {
    await d.client.pair({ hubUrl: deviceBase, code: CODE });
    // As a pairing made before pins: no hubPin.
    const old = await d.stored();
    delete old.hubPin;
    await d.secrets.set(DEVICES_CLIENT_PAIRING_SECRET_NAME, JSON.stringify(old));
    d.client.start();
    await waitFor(() => d.lines.some((l) => /holds no pin for the hub's certificate/.test(l)), 15000, 'the app to notice');
    assert.equal((await d.stored()).hubPin, undefined, 'never given one by the link');
    assert.equal(d.client.pinned, false);

    // The pairing now holds a pin the hub's welcome does not match: it stays, and the app says so.
    const other = makeSelfSignedCert().pin;
    await d.secrets.set(DEVICES_CLIENT_PAIRING_SECRET_NAME, JSON.stringify({ ...(await d.stored()), hubPin: other }));
    d.client.reconnect();
    await waitFor(() => d.lines.some((l) => /not the one this machine was paired with/.test(l)), 15000, 'the app to notice');
    assert.equal((await d.stored()).hubPin, other, 'never replaced by the link');

    // Pairing again takes the hub's pin.
    await code();
    await d.client.pair({ hubUrl: deviceBase, code: CODE });
    assert.equal((await d.stored()).hubPin, pin);
  } finally {
    await d.client.stop();
    await gw.close();
  }
});
