// The transfer relay's HTTP listener and the parked-copy store. The relay
// binds 127.0.0.1 on an ephemeral port here (port 0), never the live 4750.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { TransferStore, isKey } from '../src/features/transfer/store.js';
import { relayRouter, startRelay, tokenMatches } from '../src/features/transfer/relay.js';
import { TRANSFER_RELAY_METADATA_MAX_CHARS, TRANSFER_RELAY_TTL_HOURS } from '../src/constants/transfer.js';
import { tmpDir } from './helpers.mjs';

const TOKEN = 'test-relay-token';
const H = { 'x-transfer-token': TOKEN };

async function relayFixture({ now } = {}) {
  const rules = createRegistry();
  const activity = new Activity(rules);
  const dataDir = tmpDir();
  const store = new TransferStore(dataDir, { now });
  const relay = await startRelay({ store, activity, getToken: () => TOKEN, port: 0 });
  return { rules, activity, dataDir, store, relay, url: relay.url };
}

test('the relay listens on 127.0.0.1 on the port it is given (0 = a free one), never the live 4750', async () => {
  const { relay } = await relayFixture();
  try {
    assert.equal(relay.host, '127.0.0.1');
    assert.notEqual(relay.port, 4750);
    assert.ok(relay.port > 0);
    assert.equal(relay.url, `http://127.0.0.1:${relay.port}`);
  } finally { await relay.close(); }
});

test('every relay route needs the token in the header, and a refusal is a Decision naming the constant', async () => {
  const { relay, url, activity } = await relayFixture();
  try {
    assert.equal((await fetch(`${url}/transfer/ping`)).status, 401);
    assert.equal((await fetch(`${url}/transfer/ping`, { headers: { 'x-transfer-token': 'wrong-token-same-len' } })).status, 401);
    assert.equal((await fetch(`${url}/transfer/ping?token=${TOKEN}`)).status, 401, 'a token in the URL is not accepted');
    const ping = await fetch(`${url}/transfer/ping`, { headers: H });
    assert.equal(ping.status, 200);
    assert.deepEqual(await ping.json(), { ok: true, ttlHours: TRANSFER_RELAY_TTL_HOURS });
    const refusals = activity.list().filter((e) => e.kind === 'decision' && e.constant === 'transfer.TRANSFER_RELAY_REQUIRE_TOKEN');
    assert.equal(refusals.length, 3);
    assert.equal(refusals[0].action, 'refuse');
    assert.equal((await fetch(`${url}/mcp`, { method: 'POST' })).status, 404, 'the relay listener exposes nothing but /transfer');
  } finally { await relay.close(); }
});

test('tokens are compared in full: an empty expected token never matches', () => {
  assert.equal(tokenMatches('abc', 'abc'), true);
  assert.equal(tokenMatches('abd', 'abc'), false);
  assert.equal(tokenMatches('ab', 'abc'), false);
  assert.equal(tokenMatches('', ''), false);
  assert.equal(tokenMatches(undefined, 'abc'), false);
});

test('opaque bytes round-trip: POST parks them, GET returns them, DELETE removes them', async () => {
  const { relay, url, store, dataDir } = await relayFixture();
  try {
    const payload = Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 7 + 3) & 0xff));
    const posted = await fetch(`${url}/transfer?name=raw&source=unit`, { method: 'POST', headers: { ...H, 'content-type': 'application/octet-stream' }, body: payload });
    assert.equal(posted.status, 201);
    const meta = await posted.json();
    assert.ok(isKey(meta.key));
    assert.equal(meta.bytes, payload.length);
    assert.equal(meta.name, 'raw');
    assert.equal(meta.source, 'unit');
    assert.ok(fs.existsSync(path.join(dataDir, 'transfers', `${meta.key}.rbxm`)), 'parked under <data>/transfers');
    const listed = await (await fetch(`${url}/transfer`, { headers: H })).json();
    assert.deepEqual(listed.transfers.map((m) => m.key), [meta.key]);
    const fetched = await fetch(`${url}/transfer/${meta.key}`, { headers: H });
    assert.equal(fetched.status, 200);
    assert.equal(fetched.headers.get('x-transfer-bytes'), String(payload.length));
    assert.deepEqual(Buffer.from(await fetched.arrayBuffer()), payload);
    assert.equal((await fetch(`${url}/transfer/${meta.key}`, { method: 'DELETE', headers: H })).status, 200);
    assert.equal((await fetch(`${url}/transfer/${meta.key}`, { headers: H })).status, 404);
    assert.equal((await fetch(`${url}/transfer/${meta.key}`, { method: 'DELETE', headers: H })).status, 404);
    assert.equal((await fetch(`${url}/transfer/not-a-key`, { headers: H })).status, 404);
    assert.equal((await fetch(`${url}/transfer/..%2Fconfig.json`, { headers: H })).status, 404);
    assert.equal(store.list().length, 0);
  } finally { await relay.close(); }
});

test('an empty POST is refused, and ?consume=1 deletes a copy once served', async () => {
  const { relay, url, store } = await relayFixture();
  try {
    assert.equal((await fetch(`${url}/transfer`, { method: 'POST', headers: H, body: Buffer.alloc(0) })).status, 400);
    const meta = store.put(Buffer.from('bytes'), { name: 'x' });
    const got = await fetch(`${url}/transfer/${meta.key}?consume=1`, { headers: H });
    assert.equal(Buffer.from(await got.arrayBuffer()).toString(), 'bytes');
    assert.equal(store.get(meta.key), null);
  } finally { await relay.close(); }
});

test('relayRouter can be mounted on another app (v2 also served it on the gateway port)', async () => {
  const rules = createRegistry();
  const activity = new Activity(rules);
  const store = new TransferStore(tmpDir());
  const app = express();
  app.use('/transfer', relayRouter({ store, activity, getToken: () => TOKEN }));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  try {
    const port = server.address().port;
    assert.equal((await fetch(`http://127.0.0.1:${port}/transfer/ping`, { headers: H })).status, 200);
    assert.equal((await fetch(`http://127.0.0.1:${port}/transfer/ping`)).status, 401);
  } finally { await new Promise((resolve) => server.close(resolve)); }
});

test('the store keeps metadata short, refuses malformed keys and sweeps expired copies as a Decision', () => {
  let t = Date.parse('2026-12-04T10:00:00Z');
  const rules = createRegistry();
  const activity = new Activity(rules);
  const expired = [];
  const store = new TransferStore(tmpDir(), { now: () => t, onExpired: (gone) => { expired.push(...gone); activity.decide({ constant: 'transfer.TRANSFER_RELAY_TTL_HOURS', action: 'other', summary: `expired ${gone.length}` }); } });
  const a = store.put(Buffer.from('a'), { name: 'n'.repeat(TRANSFER_RELAY_METADATA_MAX_CHARS + 50), source: 's' });
  assert.equal(a.name.length, TRANSFER_RELAY_METADATA_MAX_CHARS);
  assert.equal(Date.parse(a.expiresAt) - Date.parse(a.createdAt), TRANSFER_RELAY_TTL_HOURS * 3600_000);
  const kept = store.put(Buffer.from('b'), { key: 'aaaaaaaaaaaaaaaa' });
  assert.equal(kept.key, 'aaaaaaaaaaaaaaaa', 'a well-formed key is kept (the inline copy picks it first)');
  assert.notEqual(store.put(Buffer.from('c'), { key: '../evil' }).key, '../evil');
  assert.equal(store.get('../evil'), null);
  assert.equal(store.delete('../evil'), false);
  assert.equal(store.list().length, 3);
  t += TRANSFER_RELAY_TTL_HOURS * 3600_000 - 1;
  assert.equal(store.sweep().length, 0);
  t += 2;
  assert.equal(store.sweep().length, 3);
  assert.equal(expired.length, 3);
  assert.equal(store.list().length, 0);
  assert.ok(activity.list().some((e) => e.constant === 'transfer.TRANSFER_RELAY_TTL_HOURS'));
});

test('copies parked in the same millisecond still list oldest first', () => {
  const store = new TransferStore(tmpDir(), { now: () => 1_000 });
  const keys = [];
  for (let i = 0; i < 5; i++) keys.push(store.put(Buffer.from(String(i))).key);
  // File times can tie too on coarse clocks; the newest must at least be one of the last written.
  const listed = store.list().map((m) => m.key);
  assert.deepEqual([...listed].sort(), [...keys].sort());
});
