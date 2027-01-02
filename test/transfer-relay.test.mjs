// The transfer relay's HTTP listener and its token, the files save_instances leaves for an agent on another PC (their
// names and the key that opens them), and the Tailscale address every remote machine falls back to (a fake Tailscale).
// The relay binds 127.0.0.1 on an ephemeral port here (port 0), never the live 4750.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { Router } from '../src/core/router.js';
import { createFeature } from '../src/features/transfer/index.js';
import { SavedSets, fileNameFor } from '../src/features/transfer/saved.js';
import { TransferStore } from '../src/features/transfer/store.js';
import { startRelay, tokenMatches } from '../src/features/transfer/relay.js';
import { TRANSFER_RELAY_TTL_HOURS, TRANSFER_SAVED_KEY_HEADER } from '../src/constants/transfer.js';
import { tmpDir } from './helpers.mjs';

const TOKEN = 'test-relay-token';
const H = { 'x-transfer-token': TOKEN };

test('every relay route needs the token in the header, and a refusal is a Decision naming the constant', async () => {
  const activity = new Activity(createRegistry());
  const relay = await startRelay({ store: new TransferStore(tmpDir()), activity, getToken: () => TOKEN, port: 0 });
  const { url } = relay;
  try {
    assert.equal(url, `http://127.0.0.1:${relay.port}`, 'on this PC only');
    assert.equal(tokenMatches('', ''), false, 'an empty expected token never matches');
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

test('saved files open with their own key only: not without one, nor with a wrong one or the relay token; the key itself is not kept', async () => {
  const dir = tmpDir();
  const saved = new SavedSets(dir);
  const set = saved.begin();
  set.add('Door', Buffer.from('<roblox!door'));
  const { key } = set.finish();
  assert.ok(!fs.readFileSync(`${set.folder}.json`, 'utf8').includes(key));
  const relay = await startRelay({ store: new TransferStore(dir), saved, activity: new Activity(createRegistry()), getToken: () => TOKEN, port: 0 });
  try {
    const get = (/** @type {Record<string, string>} */ headers) => fetch(`${relay.url}/saved`, { headers });
    for (const headers of [{}, { [TRANSFER_SAVED_KEY_HEADER]: 'nope' }, { ...H, [TRANSFER_SAVED_KEY_HEADER]: TOKEN }]) {
      const r = await get(headers);
      assert.equal(r.status, 404);
      assert.ok(!(await r.text()).includes('roblox!door'));
    }
    const r = await get({ [TRANSFER_SAVED_KEY_HEADER]: key });
    assert.equal(r.status, 200);
    assert.ok((await r.text()).includes('<roblox!door'));
  } finally { await relay.close(); }
});

test('instance names become file names every system takes, never two alike', () => {
  const taken = new Set();
  const name = (n) => fileNameFor(n, taken);
  assert.equal(name('Door'), 'Door');
  assert.equal(name('door'), 'door (2)', 'Windows and macOS do not tell case apart');
  assert.equal(name('A/B:C*?'), 'A_B_C__');
  assert.equal(name('Mr. Smith.'), 'Mr. Smith');
  assert.equal(name('CON'), '_CON');
  assert.equal(name('..'), '_');
  assert.equal(name('../../evil'), '.._.._evil');
  assert.equal(name('x'.repeat(300)).length, 120);
  assert.equal(name('Tür 🚪'), 'Tür 🚪');
});

test('Tailscale: the relay is published on the tailnet at the start and undone only on quit, so a restart keeps it', async () => {
  const rules = createRegistry();
  const activity = new Activity(rules);
  const machine = (/** @type {string} */ id, remote = false) => ({
    id, label: id, enabled: true, remote, state: 'connected', generation: 0, machine: { id, transport: { kind: remote ? 'device' : 'local', command: '', args: [] } },
    tools: [], call: async () => ({ content: [] }), summary: () => ({ name: id }),
  });
  const router = new Router({ rules, activity, backends: /** @type {*} */ ([machine('win'), machine('mac', true)]) });
  /** @type {string[]} */
  const calls = [];
  const tailscale = async (args) => {
    calls.push(args.join(' '));
    if (args[0] === 'status') return { error: null, stdout: JSON.stringify({ Self: { DNSName: 'hub.tail1234.ts.net.' } }), stderr: '' };
    return { error: null, stdout: '', stderr: '' };
  };

  const own = createFeature({ rules, activity, router, dataDir: tmpDir(), deps: { relayPort: 0, tailscale } });
  await own.start();
  assert.equal(own.summary().tailscale, 'published');
  assert.ok(calls.includes(`serve --bg --http=${own.port} http://127.0.0.1:${own.port}`));
  await own.stop();
  assert.equal(calls.some((c) => c.endsWith('off')), false, 'a restart keeps the publication');
  await own.start();
  await own.stop({ quitting: true });
  assert.ok(calls.includes(`serve --http=${own.port} off`), 'quitting unpublishes');
});
