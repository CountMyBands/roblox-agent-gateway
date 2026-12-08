// Setting up an install (src/features/setup/index.js): the Get started
// checklist (GET /api/setup, gateway_setup), add_machine over a fake ssh
// runner, and removing a machine (the person's: DELETE /api/machines/:id,
// MACHINES_REMOVE; agents have no tool for it). New machines never connect (addMachines.start is a
// no-op), so nothing reaches a real machine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startGateway, mockMachine, tmpDir } from './helpers.mjs';
import { createFakeRunner } from '../src/machines/hosts/fakeRun.js';
import { MACHINES_REMOVE_NOT_HUB_TEXT, MACHINES_SSH_REMOTE_MAC } from '../src/constants/machines.js';
import { SETUP_FILE } from '../src/constants/app.js';

const MAC_ANSWER = 'Darwin\nGATEWAY_JSON:{"studio":true}\n';
const text = (/** @type {*} */ r) => r.content.map((/** @type {*} */ c) => c.text).join('');

/** A gateway with only this PC (the first run's machine), a machines file and a fake ssh runner. @param {{machines?: *[]}} [o] */
async function fresh({ machines = [mockMachine('win')] } = {}) {
  const dataDir = tmpDir();
  const machinesFile = path.join(dataDir, 'machines.json');
  fs.writeFileSync(machinesFile, JSON.stringify({ machines }, null, 2));
  const fake = createFakeRunner([MAC_ANSWER, MAC_ANSWER]);
  const g = await startGateway(machines, { dataDir, machinesFile, deps: { addMachines: { run: fake.run, start: () => {} } } });
  return { ...g, machinesFile, fake };
}

test('a fresh install shows the checklist; an agent call ticks Connect an agent', async () => {
  const g = await fresh();
  try {
    const before = await g.api('GET', '/setup');
    assert.equal(before.status, 200);
    assert.equal(before.body.hidden, false);
    assert.deepEqual(before.body.steps.map((/** @type {*} */ s) => s.id), ['studio', 'agent', 'playtests', 'project', 'keys', 'machines']);
    const pt = before.body.steps.find((/** @type {*} */ s) => s.id === 'playtests');
    assert.equal(pt.done, true, 'the hub takes playtests by default (hubDefault), so this step starts done');
    assert.match(pt.line, /^Playtests run on /);

    const out = JSON.parse(text(await g.call('gateway_setup', { intent: 'test' })));
    assert.equal(out.steps.find((/** @type {*} */ s) => s.id === 'agent').done, true);
    // Keys never go through an agent: the step says a person adds them.
    assert.match(out.steps.find((/** @type {*} */ s) => s.id === 'keys').agent, /^set_key/);
    assert.ok(fs.existsSync(path.join(g.dataDir, SETUP_FILE)));

    const hidden = await g.api('POST', '/setup/hidden', { hidden: true });
    assert.equal(hidden.body.hidden, true);
    assert.equal((await g.api('POST', '/setup/hidden', { hidden: false })).body.hidden, false);
  } finally { await g.close(); }
});

test('an install already in use starts with the card hidden', async () => {
  const g = await fresh({ machines: [mockMachine('win'), { ...mockMachine('other'), enabled: false }] });
  try {
    assert.equal((await g.api('GET', '/setup')).body.hidden, true);
  } finally { await g.close(); }
});

test('add_machine adds a Mac over SSH and the person removes it again in the app (no agent tool for it); the hub stays', async () => {
  const g = await fresh();
  try {
    const added = await g.call('add_machine', { intent: 'test', address: 'you@studio-mac.example', name: 'Studio Mac' });
    assert.ok(!added.isError, text(added));
    const id = JSON.parse(text(added)).machine.id;
    assert.match(id, /^studio.mac$/, 'named from the label');
    assert.ok(g.gw.backends.has(id));
    const file = JSON.parse(fs.readFileSync(g.machinesFile, 'utf8'));
    assert.deepEqual(file.machines.map((/** @type {*} */ m) => m.id), ['win', id]);
    assert.equal(file.machines[1].transport.args.at(-1), MACHINES_SSH_REMOTE_MAC);

    // Only the person removes a machine (the user, 2026-12-08): agents have no tool for it.
    const listed = (await g.client.listTools()).tools.map((/** @type {*} */ t) => t.name);
    assert.ok(listed.includes('add_machine') && !listed.includes('remove_machine'), listed.join(', '));
    const hub = await g.api('DELETE', '/machines/win');
    assert.equal(hub.status, 409);
    assert.equal(hub.body.error, MACHINES_REMOVE_NOT_HUB_TEXT);
    assert.ok(g.gw.backends.has('win'));

    g.gw.store.set({ by: 'test', rule: 'machines.label', scope: 'machine', target: id, value: 'Old Mac' });
    const removed = await g.api('DELETE', `/machines/${id}`);
    assert.equal(removed.status, 200, removed.text);
    assert.equal(g.gw.backends.has(id), false);
    assert.deepEqual(removed.body.settingsDeleted, ['machines.label'], 'its settings go with it (the user, 2026-12-08)');
    assert.deepEqual(g.gw.store.data.values.machines?.[id] ?? {}, {}, 'nothing left to come back for a machine added again under that id');
    assert.ok(g.gw.store.history().some((/** @type {*} */ c) => c.rule === 'machines.label' && c.target === id && c.from === 'Old Mac' && !('to' in c) && c.by === 'dashboard'), 'the deletion is in the settings history');
    assert.deepEqual(JSON.parse(fs.readFileSync(g.machinesFile, 'utf8')).machines.map((/** @type {*} */ m) => m.id), ['win']);
    const d = (await g.activity()).filter((/** @type {*} */ e) => e.kind === 'decision' && e.constant === 'machines.MACHINES_REMOVE');
    assert.ok(d.some((/** @type {*} */ e) => e.summary.startsWith(`Removed '${id}'`) && /Deleted its 1 setting\(s\): machines\.label/.test(e.summary)));
  } finally { await g.close(); }
});

test('DELETE /api/machines/:id removes a machine for the hub only; an unknown one is 404', async () => {
  const g = await fresh({ machines: [mockMachine('win'), { ...mockMachine('spare'), enabled: false }] });
  try {
    assert.equal((await g.api('DELETE', '/machines/spare', undefined, { as: null })).status, 401);
    assert.equal((await g.api('DELETE', '/machines/nope')).status, 404);
    assert.equal((await g.api('DELETE', '/machines/win')).status, 409);
    const ok = await g.api('DELETE', '/machines/spare');
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.body.machine, 'spare');
    assert.equal(g.gw.backends.has('spare'), false);
  } finally { await g.close(); }
});

test('set_key adds the key the user gave on the Keys page like any key; the key never comes back out (KEYS_AGENTS_MAY_ADD)', async () => {
  const { KEYS_INTROSPECT_URL } = await import('../src/constants/accounts.js');
  const SECRET = 'SECRET-KEY-VALUE-from-set_key';
  /** @type {string[]} */
  const checked = [];
  const fetch = async (/** @type {string} */ url, /** @type {*} */ init) => {
    if (url !== KEYS_INTROSPECT_URL) throw new Error(`no network (${url})`);
    checked.push(JSON.parse(init.body).apiKey);
    return new Response(JSON.stringify({ name: 'uploads', authorizedUserId: 111, enabled: true, expired: false, scopes: [{ name: 'asset', operations: ['read', 'write'] }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const g = await startGateway([mockMachine('win')], { mode: 'full', dataDir: tmpDir(), deps: { fetch } });
  try {
    const before = JSON.parse(text(await g.call('gateway_setup', { intent: 'test' }))).steps.find((/** @type {*} */ s) => s.id === 'keys');
    assert.match(before.agent, /^set_key/);
    const r = await g.call('set_key', { intent: 'the user gave me their uploads key', key: SECRET, label: 'Uploads', uses: ['image', 'nonsense'] });
    assert.ok(!r.isError, text(r));
    assert.ok(!text(r).includes(SECRET), 'the answer never repeats the key');
    const out = JSON.parse(text(r));
    assert.equal(out.added.label, 'Uploads');
    assert.deepEqual(out.added.uses, ['image'], 'unknown uses are dropped');
    assert.equal(out.added.check.ok, true);
    assert.deepEqual(checked, [SECRET], 'checked with Roblox once');

    // On the Keys page like any other key: the same fields, no "by an agent" mark.
    const page = await g.api('GET', '/keys');
    const listed = page.body.keys.find((/** @type {*} */ k) => k.id === out.added.id);
    assert.equal(listed.label, 'Uploads');
    assert.deepEqual(Object.keys(listed).sort(), Object.keys(page.body.keys[0]).sort());
    assert.ok(!JSON.stringify(page.body).includes(SECRET));

    const entries = await g.activity();
    assert.ok(entries.some((/** @type {*} */ e) => e.message === 'Key Uploads added by set_key: the user gave me their uploads key'));
    assert.ok(!JSON.stringify(entries).includes(SECRET), 'Activity never holds the key');

    const empty = await g.call('set_key', { intent: 'test', key: '  ' });
    assert.equal(empty.isError, true);
  } finally { await g.close(); }
});
