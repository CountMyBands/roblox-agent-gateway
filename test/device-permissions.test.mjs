// Every permission is the hub's to give, device by device (DEVICES_PERMISSIONS; the user 2026-12-26: "make a change so the
// hub can delegate all permissions to different devices, stop hiding permissions in code to hub only"): no route is the
// hub's alone, each names its switch when it refuses, and no device can give itself, or pair itself into, more.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DEVICES_PERMISSIONS } from '../src/constants/devices.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { startGateway, mockMachine } from './helpers.mjs';

const read = (/** @type {string} */ p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');

/** Each permission with calls it opens: harmless ones, whose answer past the gate is their own error or an empty answer. */
const ROUTES = /** @type {Record<string, [string, string, *?][]>} */ ({
  'devices.canReviewDeclined': [['POST', '/uploads/requests/nope/review-myself', {}]],
  'devices.canControlStudios': [['POST', '/studios/close', { target_studio_id: 'igloo:none' }], ['POST', '/studio-action', { id: 'igloo:none', action: 'save' }], ['POST', '/studio-action', { id: 'igloo:none', action: 'restart' }]],
  'devices.canPublish': [['POST', '/studio-action', { id: 'igloo:none', action: 'publish' }], ['POST', '/studio-action', { id: 'agent:none', action: 'publish' }]],
  'devices.canManageRojo': [['POST', '/rojo/projects/nope/start', {}], ['POST', '/rojo/projects/nope/sync', { action: 'none' }], ['DELETE', '/rojo/projects/nope'], ['DELETE', '/rojo/projects/nope/logs']],
  'devices.canManageKeys': [['GET', '/keys'], ['DELETE', '/keys/nope'], ['POST', '/keys/uses/image', { keyId: null }]],
  'devices.canChangeSettings': [['POST', '/settings', { rule: 'testCopies.idleCloseMinutes', value: 7 }], ['POST', '/settings', { rule: 'machines.mode', scope: 'machine', target: 'win', value: 'both' }]],
  'devices.canManageMachines': [['GET', '/setup'], ['GET', '/devices/pairing'], ['POST', '/devices/pairing', {}], ['POST', '/machines/igloo/rename', { label: 'Igloo' }], ['GET', '/update-hold']],
});

async function gateway() {
  const g = await startGateway([mockMachine('win'), mockMachine('agent'), mockMachine('igloo')]);
  const token = (await g.api('POST', '/devices/agent/tokens')).body.token;
  const as = { as: token };
  const give = async (/** @type {string} */ rule, /** @type {*} */ value = true, target = 'agent') => assert.equal((await g.api('POST', '/settings', { rule, scope: 'machine', target, value })).status, 200, `the hub sets ${rule}`);
  return { g, as, give };
}

test('each permission is a switch per machine, off by default, that agents are refused', () => {
  const r = createRegistry();
  for (const p of DEVICES_PERMISSIONS) {
    const def = r.def(p);
    assert.deepEqual([def.default, def.safetyRail, [...def.scopes]], [false, true, ['machine']], p);
    assert.ok(def.agentText || p === 'devices.canApprove', `${p} says which switch to turn on`);
  }
  const listed = r.list().map((d) => d.id).filter((id) => /^devices\.can[A-Z]/.test(id)).sort();
  assert.deepEqual(listed, [...DEVICES_PERMISSIONS].sort(), 'the list and the catalog agree');
});

test('no route is hidden behind "hub only": each names a permission', () => {
  const api = read('../src/core/api.js');
  assert.doesNotMatch(api, /need\('hub'/);
  for (const m of api.matchAll(/need\('([^']+)'/g)) assert.ok(m[1] === 'any' || DEVICES_PERMISSIONS.includes(m[1]), m[1]);
  // The Settings page knows every one, for a machine nobody in particular uses.
  const settings = read('../dashboard/views/settings.js');
  const rows = /const PERMISSION_ROWS = \[([^\]]*)\]/.exec(settings)?.[1].match(/devices\.\w+/g) ?? [];
  assert.deepEqual([...rows].sort(), [...DEVICES_PERMISSIONS].sort());
});

test('each route is refused naming its switch until the hub gives it, open while it has it, and refused again after', async () => {
  const { g, as, give } = await gateway();
  try {
    for (const [permission, calls] of Object.entries(ROUTES)) {
      for (const [method, route, body] of calls) {
        const no = await g.api(method, route, body, as);
        assert.deepEqual([no.status, no.body.reason], [403, route === '/settings' && body.rule === 'machines.mode' ? 'devices.canChangeSettings' : permission], `${method} ${route} ${JSON.stringify(body ?? null)}`);
      }
      await give(permission);
      assert.deepEqual((await g.api('GET', '/you', undefined, as)).body.permissions, [permission]);
      for (const [method, route, body] of calls) {
        const yes = await g.api(method, route, body, as);
        assert.notEqual(yes.body?.reason, permission, `${method} ${route} past the gate: ${yes.text}`);
        assert.notEqual(yes.status, 401);
      }
      await give(permission, false);
      const [method, route, body] = calls[0];
      assert.equal((await g.api(method, route, body, as)).status, 403, `${permission} taken back`);
    }
    assert.deepEqual((await g.api('GET', '/you')).body.permissions, [...DEVICES_PERMISSIONS], 'the hub has them all');
  } finally { await g.close(); }
});

test('a device always controls the Studio windows on its own machine, but publishes only with the permission', async () => {
  const { g, as } = await gateway();
  try {
    for (const [route, body] of /** @type {[string, *][]} */ ([['/studios/close', { target_studio_id: 'agent:none' }], ['/studio-action', { id: 'agent:none', action: 'save' }], ['/studio-action', { id: 'agent:none', action: 'restart' }]])) {
      const r = await g.api('POST', route, body, as);
      assert.notEqual(r.body?.reason, 'devices.canControlStudios', `${route} ${r.text}`);
      assert.notEqual(r.status, 403, `${route} ${r.text}`);
    }
    assert.equal((await g.api('POST', '/studio-action', { id: 'agent:none', action: 'publish' }, as)).body.reason, 'devices.canPublish');
    assert.equal((await g.api('POST', '/studios/close', { target_studio_id: 'agent2:none' }, as)).body.reason, 'devices.canControlStudios', 'a machine whose name only starts the same');
  } finally { await g.close(); }
});

test('with every permission a device still gives none, to itself or another, nor undoes one', async () => {
  const { g, as, give } = await gateway();
  try {
    for (const p of DEVICES_PERMISSIONS) await give(p);
    await give('devices.canManageKeys', false);
    const last = (await g.api('GET', '/settings/history')).body.changes.at(-1);
    for (const body of [
      { rule: 'devices.canManageKeys', scope: 'machine', target: 'agent', value: true },
      { rule: 'devices.canManageKeys', scope: 'machine', target: 'agent', value: true, unlock: true },
      { rule: ['devices.canManageKeys'], scope: 'machine', target: 'agent', value: true },
      { rule: 'devices.canApprove', scope: 'machine', target: 'igloo', value: true },
      // What other PCs' agents may read is as much the hub's to say.
      ...['devices.files.noReading', 'devices.files.readAnyway', 'devices.files.closedFolders', 'devices.files.closedNames'].map((rule) => ({ rule, scope: 'machine', target: 'agent', value: [] })),
      { rule: 'devices.files.closedNames', scope: 'global', value: [] },
    ]) {
      const r = await g.api('POST', '/settings', body, as);
      assert.deepEqual([r.status, r.body.reason], [403, 'devices.DEVICES_PERMISSIONS_FROM_HUB'], JSON.stringify(body));
    }
    assert.equal((await g.api('POST', '/settings/revert', { id: last.id }, as)).status, 403, 'undoing the hub taking it back');
    // An allowed change's id beside another value: the value written is the one checked.
    await g.api('POST', '/settings', { rule: 'testCopies.idleCloseMinutes', value: 7 });
    const allowed = (await g.api('GET', '/settings/history')).body.changes.at(-1);
    const smuggled = await g.api('POST', '/settings', { id: allowed.id, rule: 'devices.canManageKeys', scope: 'machine', target: 'agent', value: true }, as);
    assert.deepEqual([smuggled.status, smuggled.body.reason], [403, 'devices.DEVICES_PERMISSIONS_FROM_HUB'], 'an id does not stand in for the value');
    assert.equal(g.gw.rules.get('devices.canManageKeys', { machine: 'agent' }), false);
    assert.equal(g.gw.rules.get('devices.canApprove', { machine: 'igloo' }), false);
  } finally { await g.close(); }
});

test('a device whose agents may not read somewhere never pairs as a machine whose agents may, and unpairing keeps what is closed', async () => {
  const { g, as, give } = await gateway();
  try {
    await give('devices.canManageMachines');
    await give('devices.files.noReading', ['win']);
    for (const call of /** @type {[string, *][]} */ ([['/devices/igloo/tokens', {}], ['/devices/pairing', {}], ['/devices/pairing', { attach: 'igloo' }]])) assert.equal((await g.api('POST', call[0], call[1], as)).body.reason, 'devices.DEVICES_PERMISSIONS_FROM_HUB', JSON.stringify(call));
    await give('devices.files.noReading', ['win'], 'igloo');
    assert.equal((await g.api('POST', '/devices/igloo/tokens', {}, as)).status, 200);
    await g.api('DELETE', '/devices/agent/tokens');
    assert.deepEqual(g.gw.rules.get('devices.files.noReading', { machine: 'agent' }), ['win']);
  } finally { await g.close(); }
});

test('a device that manages machines never pairs as the hub, or as a machine with more than it has', async () => {
  const { g, as, give } = await gateway();
  try {
    await give('devices.canManageMachines');
    const REASON = 'devices.DEVICES_PERMISSIONS_FROM_HUB';
    assert.equal((await g.api('POST', '/devices/win/tokens', {}, as)).body.reason, REASON, 'the hub');
    assert.equal((await g.api('POST', '/devices/igloo/tokens', {}, as)).status, 200, 'one with nothing more');
    await give('devices.canManageKeys', true, 'igloo');
    assert.equal((await g.api('POST', '/devices/igloo/tokens', {}, as)).body.reason, REASON);
    const code = await g.api('POST', '/devices/pairing', { attach: 'igloo' }, as);
    assert.deepEqual([code.status, code.body.code], [403, undefined], 'nor by a code for it');
    // Unpairing takes every permission back, so it can be paired again, with nothing.
    assert.equal((await g.api('DELETE', '/devices/igloo/tokens', undefined, as)).status, 200);
    assert.equal(g.gw.rules.get('devices.canManageKeys', { machine: 'igloo' }), false);
    assert.equal((await g.api('POST', '/devices/igloo/tokens', {}, as)).status, 200);
  } finally { await g.close(); }
});

test('the tray and badge count uploads waiting only on a device that may approve them', async () => {
  const { g, as, give } = await gateway();
  try {
    g.gw.features.uploads.api.needsYouCount = () => 2;
    const count = async (/** @type {*} */ who) => (await g.api('GET', '/tray', undefined, who)).body.approvals;
    assert.equal(await count(undefined), 2, 'the hub');
    assert.equal(await count(as), 0, 'nothing waits for a device that may not approve');
    await give('devices.canApprove');
    assert.equal(await count(as), 2);
  } finally { await g.close(); }
});
