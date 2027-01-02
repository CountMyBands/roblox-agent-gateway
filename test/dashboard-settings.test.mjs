// Settings and Uploads (dashboard/views/settings.js, uploads.js) where a mistake would let something through: which
// upload types wait for approval, what the screening said about each image, the one decision staged choices become, and,
// on a real gateway, who may change another device's Mode and which screening prompt is accepted. Pressing Approve and
// Decline in a browser: dashboard-resilience.test.mjs.
import { test, after, before } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { startGateway, mockMachine, tmpDir } from './helpers.mjs';

// The dashboard modules read location/sessionStorage when imported (api.js takes the token from the fragment).
globalThis.location = /** @type {*} */ ({ hash: '', pathname: '/', search: '', origin: 'http://127.0.0.1:4747', port: '4747' });
globalThis.sessionStorage = /** @type {*} */ ({ getItem: () => null, setItem: () => {} });
globalThis.history = /** @type {*} */ ({ replaceState: () => {} });
const S = await import('../dashboard/views/settings.js');
const U = await import('../dashboard/views/uploads.js');

/** One gateway for the file: each test puts back the settings it changes. @type {Awaited<ReturnType<typeof startGateway>>} */
let g;
before(async () => { g = await startGateway([mockMachine('win'), mockMachine('agent'), mockMachine('igloo')]); });
after(async () => { await g?.close(); });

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

const request = (over = {}) => ({
  id: 7, state: 'pending', title: 'Upload 4 images', createdAt: new Date().toISOString(),
  project: { name: 'Hollow Game', game: { name: 'Hollow Game' } },
  batch: [0, 1, 2, 3].map((i) => ({ index: i, name: `icon_${i}`, fileName: `icon_${i}.png`, kind: 'image', mimeType: 'image/png', url: `/api/uploads/requests/7/file?i=${i}` })),
  review: { state: 'done', verdict: 'violation', summary: 'one is bad', images: [
    { index: 0, label: 'icon_0.png', verdict: 'clear', reason: '' },
    { index: 1, label: 'icon_1.png', verdict: 'caution', reason: 'a skull' },
    { index: 2, label: 'icon_2.png', verdict: 'violation', reason: 'gore' },
    { index: 3, label: 'icon_3.png', verdict: 'clear', reason: '' },
  ] },
  ...over,
});

test('verdicts and notes come per image from the screening', () => {
  const r = request();
  assert.deepEqual([0, 1, 2, 3].map((i) => U.verdictOf(r, i)), ['clear', 'caution', 'violation', 'clear']);
  assert.equal(U.noteOf(r, 1), 'a skull');
  assert.equal(U.noteOf(r, 0), '');
  assert.equal(U.verdictOf({ ...r, review: { state: 'running' } }, 1), null, 'no verdict while it runs');
  assert.match(U.noteOf({ ...r, review: { state: 'running' } }, 1), /still looking/);
  assert.equal(U.verdictOf({ ...r, review: { state: 'done', verdict: 'clear' } }, 2), 'clear', 'a clear request without per-image verdicts is clear everywhere');
  const orOnly = request({ review: { state: 'done', verdict: 'violation', summary: 'generic summary', images: [] }, ownerReview: { verdict: 'violation', reason: 'summary', flagged: [{ index: 2, label: 'icon_2.png', reason: 'Dense blood splatter' }] } });
  assert.equal(U.noteOf(orOnly, 2), 'Dense blood splatter', 'falls back to ownerReview.flagged reason for tiles and inspector');
});

test('staged choices become one decision only once nothing waits', () => {
  const r = request();
  assert.equal(U.decisionOf(r, new Map([[0, 'approve']])), null, 'rows still wait');
  assert.deepEqual(U.decisionOf(r, new Map([[0, 'approve'], [1, 'decline'], [2, 'decline'], [3, 'approve']])), { kind: 'approve', declineImages: [1, 2] });
  assert.deepEqual(U.decisionOf(r, new Map([[0, 'decline'], [1, 'decline'], [2, 'decline'], [3, 'decline']])), { kind: 'decline' }, 'nothing approved declines the request');
  const partial = request({ screenedOut: [{ index: 2, reason: 'gore' }] });
  assert.deepEqual(U.decisionOf(partial, new Map([[0, 'approve'], [1, 'approve'], [3, 'decline']])), { kind: 'approve', declineImages: [3] }, 'screened-out files are not sent again');
  assert.deepEqual(U.decisionOf(partial, new Map([[0, 'decline'], [1, 'decline'], [3, 'decline']])), { kind: 'decline' });
});

test('not screened (the user 2026-12-14: "it didnt scan", while the page read Flagged (0) Clear (14)): no image counts as Clear, one grey line says why', () => {
  const raw = "Claude Code sonnet could not run (Claude Code can't use your Claude subscription, usually because a payment is past due) and Codex gpt-reserve could not either: ERROR: You've hit your usage limit.";
  const failed = request({ review: { state: 'error', error: raw } });
  const c = U.countsOf(failed);
  assert.deepEqual([c.screened, c.flagged, c.clear, c.flaggedAll, c.clearAll, c.waiting], [false, 0, 0, 0, 0, 4], 'four wait, none clear');
  assert.deepEqual(U.screeningOf(failed), { screened: false, line: 'Not screened: subscription unpaid, usage limit reached' });
  assert.equal(U.screeningOf(request({ review: { state: 'error', error: 'exit 1' } })).line, 'Not screened: it could not run');
  assert.equal(U.screeningOf(request({ review: undefined })).line, 'Not screened', 'never asked');
  assert.deepEqual(U.screeningOf(request({ review: { state: 'running' } })), { screened: false, line: 'Screening…' });
  assert.equal(U.countsOf(request({ review: { state: 'running' } })).clear, 0, 'nothing is clear while it screens');
  assert.equal(U.screeningOf(request()).screened, true);
  const src = fs.readFileSync(new URL('../dashboard/views/uploads.js', import.meta.url), 'utf-8');
  assert.match(src, /: c\.screened \? \[\s*h\('div', \{ class: 'seg up-filter'/, 'the chips only once screened');
  assert.match(src, /h\('span', \{ class: 'up-unscreened', role: 'status' \}, screeningOf\(request\)\.line\)/, 'else the grey line');
  assert.doesNotMatch(src, /\['Screening', request\.review/, 'the raw error is asset_request_status\' screening_error, never shown (the user 2026-12-15)');
});

test("Can change other devices' Mode (devices.canChangeOtherModes): off by default, only the hub gives it, only for other devices' Mode; every device always changes its own (the user 2026-12-24)", async () => {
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
  await g.api('POST', '/settings/revert', { rule: 'machines.mode', scope: 'machine', target: 'agent' });
});

test('Screening prompt (screening.promptFile): default on by default; requires a selected, readable non-empty prompt file on save and undo; pick-file is hub-only', async () => {
  const dir = tmpDir();
  const custom = path.join(dir, 'custom-prompt.md');
  const emptyFile = path.join(dir, 'empty.md');
  fs.writeFileSync(custom, 'Flag barcodes and off-platform links as violation.');
  fs.writeFileSync(emptyFile, '<!-- only a comment -->\n   ');
  const initial = (await g.api('GET', '/settings')).body;
  assert.equal(initial.rules.find((r) => r.id === 'screening.promptFile')?.global?.value, 'default');
  assert.equal(initial.canPickFile, false, 'no Electron dialog in headless gateway');
  assert.equal((await g.api('POST', '/settings/pick-file', {})).status, 501);
  const device = (await g.api('POST', '/devices/igloo/tokens')).body.token;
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
});
