// The Settings window, Connect and Add a machine (dashboard/views/settings.js,
// connect.js, addMachine.js): their layout covers every rule the API lists,
// their value helpers, and the API routes they use (GET /api/tools, the
// hub change with unlock). The views' DOM is checked by screenshots.
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { startGateway, mockMachine } from './helpers.mjs';
import { createRegistry } from '../src/rules/catalog/index.js';

// The dashboard modules read location/sessionStorage when imported (api.js takes the token from the fragment).
globalThis.location = /** @type {*} */ ({ hash: '', pathname: '/', search: '', origin: 'http://127.0.0.1:4747', port: '4747' });
globalThis.sessionStorage = /** @type {*} */ ({ getItem: () => null, setItem: () => {} });
globalThis.history = /** @type {*} */ ({ replaceState: () => {} });
const S = await import('../dashboard/views/settings.js');
const C = await import('../dashboard/views/connect.js');
const A = await import('../dashboard/views/addMachine.js');
const API = await import('../dashboard/api.js');

const defs = createRegistry().list();

/** The rows Settings shows only for the app it is open in (PAGES sections marked own). */
const ownRows = Object.values(S.PAGES).flatMap((p) => p.sections.filter((s) => s.own).flatMap((s) => s.rows));

test("Approval's two lists (Alex, 2026-12-05): where a type sits is its switch; flagged images pinned on Waits while any screened type goes up", () => {
  const R = (values) => ({ get: (id) => (id in values ? { id, global: { value: values[id] } } : S.APPROVAL_TYPES.some((t) => t.rule === id) ? { id, global: { value: true } } : null) });
  const keys = (list) => [...list.screened, ...list.other].map((t) => t.key);
  const all = S.approvalLists(R({}));
  assert.deepEqual(keys(all.up), ['images', 'icons', 'audio', 'meshes', 'models', 'animations', 'passEdits'], 'the defaults: everything goes up');
  assert.deepEqual(keys(all.wait), []);
  assert.equal(all.flagged, true, 'flagged images still wait');
  assert.equal(all.all, 'up', 'only "All wait" shows');
  const mixed = S.approvalLists(R({ 'uploads.autoUpload.audio': false, 'uploads.autoUpload.icons': false }));
  assert.deepEqual(mixed.up.screened.map((t) => t.key), ['images']);
  assert.deepEqual(keys(mixed.wait), ['icons', 'audio']);
  assert.deepEqual(mixed.wait.other.map((t) => t.key), ['audio'], 'audio under "Can\'t be screened" on the Waits side');
  assert.equal(mixed.all, null, 'both buttons show');
  const none = S.approvalLists(R(Object.fromEntries(S.APPROVAL_TYPES.map((t) => [t.rule, false]))));
  assert.deepEqual(keys(none.up), []);
  assert.equal(none.flagged, false, 'nothing screened goes up: no separate flagged pill');
  assert.equal(none.all, 'wait');
  assert.equal(S.approvalLists({ get: () => null }), null, 'no rules known yet: nothing drawn');
});

test('Screening: engine and model for the screening and its fallback, all under Advanced; each model box greys its engine\'s default', () => {
  const screening = S.PAGES.uploads.sections.find((s) => s.title === 'Screening');
  assert.deepEqual(screening.rows, ['screening.enabled', 'screening.promptFile', 'screening.engine', 'screening.model', 'screening.codexEndpoint', 'screening.claudeEndpoint', 'screening.fallbackEngine', 'screening.fallbackModel', 'screening.effort']);
  const def = (id) => defs.find((d) => d.id === id);
  assert.deepEqual([def('screening.promptFile').type.kind, def('screening.promptFile').default, def('screening.promptFile').level, def('screening.promptFile').safetyRail], ['text', 'default', 'advanced', true], 'Screening prompt: built-in default on by default, safety rail');
  assert.deepEqual([def('screening.codexEndpoint').type.kind, def('screening.codexEndpoint').default, def('screening.codexEndpoint').level], ['text', '', 'advanced'], "Codex endpoint: empty is Codex's own sign-in");
  assert.deepEqual([def('screening.claudeEndpoint').type.kind, def('screening.claudeEndpoint').default, def('screening.claudeEndpoint').level], ['text', '', 'advanced'], "Claude Code endpoint: empty is Claude's own sign-in");
  assert.deepEqual(def('screening.engine').type, { kind: 'choice', options: ['claude', 'codex'] }, 'two options: Claude Code, Codex');
  assert.equal(def('screening.engine').default, 'codex');
  assert.deepEqual(def('screening.fallbackEngine').type.options, ['none', 'claude', 'codex']);
  assert.equal(def('screening.fallbackEngine').default, 'none');
  for (const id of ['screening.model', 'screening.fallbackModel']) { assert.equal(def(id).type.kind, 'text'); assert.equal(def(id).default, ''); }
  for (const id of ['screening.engine', 'screening.model', 'screening.fallbackEngine', 'screening.fallbackModel']) assert.equal(def(id).level, 'advanced', `${id} is advanced`);
  assert.equal(def('playtests.scripted.reportDir').level, 'advanced');
  assert.deepEqual(S.MODEL_OF_ENGINE, { 'screening.model': 'screening.engine', 'screening.fallbackModel': 'screening.fallbackEngine' });
  assert.deepEqual(S.modelHint('claude'), { placeholder: 'Claude Code default', off: false });
  const defaults = { claude: 'claude-haiku-5-5', codex: 'gpt-6.2-sol' };
  assert.deepEqual(S.modelHint('claude', defaults), { placeholder: 'claude-haiku-5-5 (default)', off: false, model: 'claude-haiku-5-5' }, 'the default is named (Alex: not "Codex default"; Haiku for Claude Code)');
  assert.deepEqual(S.modelHint('codex', defaults), { placeholder: 'gpt-6.2-sol (default)', off: false, model: 'gpt-6.2-sol' });
  assert.deepEqual(S.modelHint('codex'), { placeholder: 'Codex default', off: false });
  assert.deepEqual(S.modelHint('none'), { placeholder: 'No fallback', off: true });
  assert.equal(S.words({ kind: 'choice' }, 'claude'), 'Claude Code');
  assert.equal(S.words({ kind: 'choice' }, 'none'), 'None');
});

test("Can change other devices' Mode (devices.canChangeOtherModes): off by default, only the hub gives it, only for other devices' Mode; every device always changes its own (the user 2026-12-24)", async () => {
  const g = await startGateway([mockMachine('win'), mockMachine('agent'), mockMachine('igloo')]);
  try {
    const token = (await g.api('POST', '/devices/agent/tokens')).body.token;
    const as = { as: token };
    const set = (/** @type {string} */ rule, /** @type {string} */ target, /** @type {*} */ value) => g.api('POST', '/settings', { rule, scope: 'machine', target, value }, as);
    const you = async () => (await g.api('GET', '/settings', undefined, as)).body.you;
    const PERMISSION = 'devices.canChangeOtherModes';
    const mode = (/** @type {string} */ machine) => g.gw.rules.get('machines.mode', { machine });

    assert.deepEqual((await you()).mayChangeOthers, {}, 'off by default');
    assert.equal((await set('machines.mode', 'agent', 'both')).status, 200, 'its own needs no permission');
    const refused = await set('machines.mode', 'igloo', 'playtest');
    assert.deepEqual([refused.status, refused.body.reason], [403, PERMISSION]);
    assert.equal(mode('igloo'), 'developer');
    for (const rule of [PERMISSION, 'devices.canApprove']) {
      for (const target of ['agent', 'igloo']) {
        assert.equal((await set(rule, target, true)).status, 403, `no device turns on ${rule}`);
        assert.equal((await g.api('POST', '/settings/revert', { rule, scope: 'machine', target }, as)).status, 403);
      }
      assert.equal(g.gw.rules.def(rule).safetyRail, true, `${rule}: agents are refused it too`);
    }

    assert.equal((await g.api('POST', '/settings', { rule: PERMISSION, scope: 'machine', target: 'agent', value: true })).status, 200, 'the hub gives it');
    assert.deepEqual((await you()).mayChangeOthers, { igloo: ['machines.mode'] }, 'the other devices, never the hub');
    assert.deepEqual((await g.api('GET', '/devices-map', undefined, as)).body.you, await you());
    const done = await set('machines.mode', 'igloo', 'playtest');
    assert.equal(done.status, 200, done.text);
    assert.equal(mode('igloo'), 'playtest');
    assert.equal((await g.api('POST', '/settings/revert', { id: done.body.change.id }, as)).status, 200, 'and undoes it');
    assert.equal(mode('igloo'), 'developer');
    assert.equal((await set('machines.mode', 'win', 'off')).status, 403, "never the hub's Mode");
    assert.equal((await set('machines.mode', 'nowhere', 'off')).status, 403, 'nor a machine that is not there');
    assert.equal((await set('testCopies.maxPerMachine', 'igloo', 1)).status, 403, "only the Mode of another device");
    for (const target of ['agent', 'igloo']) assert.equal((await set(PERMISSION, target, true)).status, 403, 'having it does not let a device give it');

    // Taken back: refused again, undoing an earlier change included.
    assert.equal((await g.api('POST', '/settings', { rule: PERMISSION, scope: 'machine', target: 'agent', value: false })).status, 200);
    assert.equal((await g.api('POST', '/settings/revert', { id: done.body.change.id }, as)).body.reason, PERMISSION);
    // Unpairing takes it back too (DEVICES_UNPAIR_RESETS_PERMISSIONS).
    await g.api('POST', '/settings', { rule: PERMISSION, scope: 'machine', target: 'agent', value: true });
    await g.api('DELETE', '/devices/agent/tokens');
    assert.equal(g.gw.rules.get(PERMISSION, { machine: 'agent' }), false);
  } finally { await g.close(); }
});

test('Screening prompt (screening.promptFile): default on by default; requires a selected, readable non-empty prompt file on save and undo; pick-file is hub-only', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-prompt-test-'));
  const custom = path.join(dir, 'custom-prompt.md');
  const emptyFile = path.join(dir, 'empty.md');
  fs.writeFileSync(custom, 'Flag barcodes and off-platform links as violation.');
  fs.writeFileSync(emptyFile, '<!-- only a comment -->\n   ');
  const g = await startGateway([mockMachine('win'), mockMachine('agent')]);
  try {
    const initial = (await g.api('GET', '/settings')).body;
    assert.equal(initial.rules.find((r) => r.id === 'screening.promptFile')?.global?.value, 'default');
    assert.equal(initial.canPickFile, false, 'no Electron dialog in headless gateway');
    assert.equal((await g.api('POST', '/settings/pick-file', {})).status, 501);
    const device = (await g.api('POST', '/devices/agent/tokens')).body.token;
    assert.equal((await g.api('POST', '/settings/pick-file', {}, { as: device })).status, 403, 'hub only');

    for (const [value, match] of [
      ['', /No screening prompt is selected/],
      ['   ', /No screening prompt is selected/],
      ['relative/prompt.md', /must be 'default' or a full path/],
      [path.join(dir, 'missing.md'), /file not found/],
      [dir, /folder, not a file/],
      [emptyFile, /empty/],
    ]) {
      const bad = await g.api('POST', '/settings', { rule: 'screening.promptFile', scope: 'global', value });
      assert.equal(bad.status, 400, `${JSON.stringify(value)} -> ${bad.text}`);
      assert.match(bad.text, match);
    }

    const ok = await g.api('POST', '/settings', { rule: 'screening.promptFile', scope: 'global', value: custom });
    assert.equal(ok.status, 200, ok.text);
    assert.equal(ok.body.effective.value, custom);

    const back = await g.api('POST', '/settings', { rule: 'screening.promptFile', scope: 'global', value: 'default' });
    assert.equal(back.status, 200, back.text);
    assert.equal(back.body.effective.value, 'default');

    // Deleting the custom file after switching back blocks Undo from restoring an unreadable prompt.
    fs.unlinkSync(custom);
    const undo = await g.api('POST', '/settings/revert', { id: back.body.change.id });
    assert.equal(undo.status, 400, undo.text);
    assert.match(undo.text, /file not found/);
  } finally {
    await g.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
