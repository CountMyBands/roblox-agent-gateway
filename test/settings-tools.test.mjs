// settings_list / settings_get / settings_update / settings_revert: the gateway's
// settings over MCP, through the same service as the dashboard's /api/settings.
import './temp.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRegistry } from '../src/rules/catalog/index.js';
import { RuleStore } from '../src/rules/store.js';
import { createSettings } from '../src/core/settings.js';
import { createFeature } from '../src/features/settings/index.js';

/**
 * Every setting only the user changes: approval, screening, permissions, device switches, what agents may open or write,
 * ports. Written out here, so taking one off (or losing it in a rewrite of the catalog) is a choice someone makes.
 */
const USERS_ONLY = [
  'blender.allowed', 'capture.focusGuard', 'capture.saveImage.allowedFolders',
  'devices.allowLan', 'devices.canApprove', 'devices.canChangeOtherModes', 'devices.canChangeSettings', 'devices.canControlStudios',
  'devices.canManageKeys', 'devices.canManageMachines', 'devices.canManageRojo', 'devices.canPublish', 'devices.canReviewDeclined',
  'devices.canRunBlender', 'devices.canWriteOtherFiles', 'devices.files.closedFolders', 'devices.files.closedNames', 'devices.files.noReading',
  'devices.files.readAnyway', 'devices.port',
  'machines.agentsMayFix', 'machines.enabled', 'machines.hub', 'machines.mode', 'network.port',
  'playtests.placesAgentsCantPlaytest', 'playtests.warmupSeconds', 'rojo.links.allowed',
  'screening.claudeEndpoint', 'screening.codexEndpoint', 'screening.enabled', 'screening.promptFile',
  'studio.launch.agentsMayOpen', 'studio.launch.gapMs', 'studio.launch.placesAgentsCantOpen', 'testCopies.maxPerMachine', 'tools.disabled', 'transfer.insert.allowedFolders',
  'uploads.altKey.grantUse', 'uploads.approvalExpiryHours', 'uploads.attribution',
  'uploads.autoUpload.animations', 'uploads.autoUpload.audio', 'uploads.autoUpload.icons', 'uploads.autoUpload.images',
  'uploads.autoUpload.meshes', 'uploads.autoUpload.models', 'uploads.autoUpload.passEdits', 'uploads.locked',
];

function world() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-tools-'));
  const rules = createRegistry();
  const store = new RuleStore(dir, rules);
  const events = [];
  const activity = { event: (e) => events.push(e), decide: (d) => events.push(d) };
  let applied = 0;
  const machines = () => ['pc-one', 'laptop'];
  const settings = createSettings({ rules, store, activity: /** @type {*} */ (activity), machines, onRulesChanged: () => { applied++; } });
  const feature = createFeature({ settings: () => settings, machines, exampleMachine: () => 'pc-one' });
  const call = async (name, args = {}, intent = 'set up the gateway') => {
    const r = await feature.tools.find((t) => t.name === name).handler(args, { intent, rawArgs: args });
    return { error: r.isError, text: r.content[0].text, data: r.isError ? null : JSON.parse(r.content[0].text) };
  };
  return { dir, rules, store, events, call, applied: () => applied, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('the settings only the user changes: settings_list says so for exactly these, and settings_update and settings_revert refuse each', async () => {
  const w = world();
  try {
    const { settings } = (await w.call('settings_list')).data;
    assert.deepEqual(settings.filter((s) => !s.agentsMayChange).map((s) => s.id).sort(), [...USERS_ONLY].sort());
    for (const { id, scopes, default: value } of settings.filter((s) => USERS_ONLY.includes(s.id))) {
      const where = { rule: id, ...(scopes.includes('global') ? {} : { machine: 'laptop' }) };
      for (const r of [await w.call('settings_update', { ...where, value }), await w.call('settings_revert', where)]) {
        assert.equal(r.error, true, id);
        assert.match(r.text, /safety rail: only the user changes it|is locked/, id);
      }
    }
    assert.equal(w.store.history().length, 0, 'nothing was written');
  } finally { w.done(); }
});

test('settings_update refuses safety rails, locked settings, bad values, unknown machines and the wrong scope', async () => {
  const w = world();
  try {
    const rail = await w.call('settings_update', { rule: 'machines.mode', machine: 'laptop', value: 'both' });
    assert.equal(rail.error, true);
    assert.match(rail.text, /safety rail: only the user changes it/);
    assert.match((await w.call('settings_update', { rule: 'machines.hub', value: 'laptop' })).text, /is locked/);
    assert.match((await w.call('settings_update', { rule: 'tools.disabled', value: [] })).text, /safety rail: only the user changes it/);
    // Places agents can't open: an agent can neither empty nor fill a machine's list.
    assert.match((await w.call('settings_update', { rule: 'studio.launch.placesAgentsCantOpen', machine: 'laptop', value: [] })).text, /safety rail: only the user changes it/);
    assert.deepEqual(w.rules.get('studio.launch.placesAgentsCantOpen', { machine: 'laptop' }), []);
    assert.match((await w.call('settings_update', { rule: 'playtests.placesAgentsCantPlaytest', value: [] })).text, /safety rail: only the user changes it/);
    assert.equal(w.rules.get('machines.mode', { machine: 'laptop' }), 'developer', 'nothing changed');
    assert.match((await w.call('settings_update', { rule: 'data.images.keepDays', value: 'soon' })).text, /keepDays/);
    assert.match((await w.call('settings_update', { rule: 'machines.label', machine: 'nope', value: 'x' })).text, /No machine 'nope'/);
    assert.match((await w.call('settings_update', { rule: 'machines.label', value: 'x' })).text, /set per machine: name one in machine \(pc-one, laptop\)/);
    assert.match((await w.call('settings_update', { rule: 'data.images.keepDays', machine: 'laptop', value: 2 })).text, /one value for every machine/);
    assert.match((await w.call('settings_update', { rule: 'no.such' , value: 1 })).text, /No setting 'no.such'/);
    assert.match((await w.call('settings_update', { rule: 'data.images.keepDays' })).text, /Give a value, or reset: true/);
    assert.equal(w.store.history().length, 0, 'no refused call reached the store');
  } finally { w.done(); }
});

test('settings_revert: undo a change by its id, or reset a setting to the value below; a safety rail the user set stays', async () => {
  const w = world();
  try {
    const set = await w.call('settings_update', { rule: 'data.recordings.keepDays', value: 2 });
    const undo = await w.call('settings_revert', { change_id: set.data.change.id });
    assert.equal(undo.error, false, undo.text);
    assert.equal(w.rules.get('data.recordings.keepDays'), w.rules.def('data.recordings.keepDays').default);
    await w.call('settings_update', { rule: 'machines.label', machine: 'pc-one', value: 'Desk' });
    await w.call('settings_revert', { rule: 'machines.label', machine: 'pc-one' });
    assert.equal(w.rules.get('machines.label', { machine: 'pc-one' }), '');
    w.store.set({ rule: 'machines.mode', scope: 'machine', target: 'laptop', value: 'both', by: 'dashboard' });
    const id = w.store.history().at(-1).id;
    assert.match((await w.call('settings_revert', { change_id: id })).text, /safety rail/);
    assert.equal(w.rules.get('machines.mode', { machine: 'laptop' }), 'both');
  } finally { w.done(); }
});
