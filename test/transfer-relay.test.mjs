// The transfer relay's HTTP listener and the parked-copy store. The relay
// binds 127.0.0.1 on an ephemeral port here (port 0), never the live 4750.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { TransferStore } from '../src/features/transfer/store.js';
import { startRelay, tokenMatches } from '../src/features/transfer/relay.js';
import { TRANSFER_RELAY_TTL_HOURS } from '../src/constants/transfer.js';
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
