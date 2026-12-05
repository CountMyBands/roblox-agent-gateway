// v2's pairing adopted on the app's first start (src/devices/v2Pairing.js,
// DEVICES_V2_PAIRING_ADOPTED): v2's device.json and client/client.json in a
// temp folder standing for v2's data folder; the secret store is in memory.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { adoptV2Pairing, readV2Pairing } from '../src/devices/v2Pairing.js';
import { MemorySecretStore } from '../src/secrets/index.js';
import { DEVICES_CLIENT_PAIRING_SECRET_NAME } from '../src/constants/devices.js';
import { tmpDir } from './helpers.mjs';

const TOKEN = 'v2-token-value-for-tests';

/** A v2 data folder with device.json and, optionally, client/client.json. @param {*} device @param {*} [client] */
function v2Folder(device, client) {
  const dir = tmpDir();
  if (device !== undefined) fs.writeFileSync(path.join(dir, 'device.json'), typeof device === 'string' ? device : JSON.stringify(device));
  if (client !== undefined) {
    fs.mkdirSync(path.join(dir, 'client'));
    fs.writeFileSync(path.join(dir, 'client', 'client.json'), JSON.stringify(client));
  }
  return dir;
}

const DEVICE = { hubUrl: 'http://hub.example.ts.net:4760/', device: 'mac1', token: TOKEN, routes: [{ kind: 'tailscale', url: 'ws://hub.example.ts.net:4760/devices' }, { kind: 'x', url: 'http://not-a-socket' }] };

test("v2's device.json becomes v3's pairing; the client's newer routes win when they hold the same token", () => {
  assert.deepEqual(readV2Pairing(v2Folder(DEVICE)), { hubUrl: 'http://hub.example.ts.net:4760', machine: 'mac1', token: TOKEN, routes: [{ kind: 'tailscale', url: 'ws://hub.example.ts.net:4760/devices' }] });
  const newer = [{ kind: 'lan', url: 'ws://192.168.1.5:4760/devices', pinned: true }, { kind: 'tailscale', url: 'ws://hub.example.ts.net:4760/devices' }];
  assert.deepEqual(readV2Pairing(v2Folder(DEVICE, { device: 'mac1', token: TOKEN, routes: newer }))?.routes, newer.map(({ kind, url }) => ({ kind, url })));
  // Another token's client state is not this pairing's.
  assert.equal(readV2Pairing(v2Folder(DEVICE, { device: 'mac1', token: 'older', routes: newer }))?.routes.length, 1);
  // Nothing usable: no file, not JSON, a field missing, a hub address that is not one.
  assert.equal(readV2Pairing(v2Folder(undefined)), null);
  assert.equal(readV2Pairing(v2Folder('{not json')), null);
  assert.equal(readV2Pairing(v2Folder({ ...DEVICE, token: '' })), null);
  assert.equal(readV2Pairing(v2Folder({ ...DEVICE, hubUrl: 'http://' })), null);
});

test('adopted once, into the secret store only; a kept pairing is never replaced, and v2 files are only read', async () => {
  const dir = v2Folder(DEVICE);
  const before = fs.readFileSync(path.join(dir, 'device.json'), 'utf8');
  const secrets = new MemorySecretStore();
  /** @type {string[]} */
  const lines = [];
  const out = await adoptV2Pairing({ secrets, v2Dir: dir, log: (l) => lines.push(l) });
  assert.deepEqual(out, { adopted: true, machine: 'mac1', why: 'v2 pairing adopted' });
  const kept = JSON.parse(String(await secrets.get(DEVICES_CLIENT_PAIRING_SECRET_NAME)));
  assert.deepEqual([kept.hubUrl, kept.machine, kept.token], ['http://hub.example.ts.net:4760', 'mac1', TOKEN]);
  assert.ok(!lines.join(' ').includes(TOKEN));
  assert.equal(fs.readFileSync(path.join(dir, 'device.json'), 'utf8'), before);
  assert.deepEqual(fs.readdirSync(dir), ['device.json']);

  // A second start, or a machine paired by code since: kept as it is.
  await secrets.set(DEVICES_CLIENT_PAIRING_SECRET_NAME, JSON.stringify({ hubUrl: 'http://other:4760', machine: 'coded', token: 'x' }));
  assert.deepEqual(await adoptV2Pairing({ secrets, v2Dir: dir }), { adopted: false, why: 'already paired' });
  assert.equal(JSON.parse(String(await secrets.get(DEVICES_CLIENT_PAIRING_SECRET_NAME))).machine, 'coded');

  // No v2 pairing (the hub PC, or a fresh install): nothing happens, so the app starts as it would.
  const none = await adoptV2Pairing({ secrets: new MemorySecretStore(), v2Dir: v2Folder(undefined) });
  assert.equal(none.adopted, false);
  assert.match(none.why, /^no v2 pairing in /);
});
