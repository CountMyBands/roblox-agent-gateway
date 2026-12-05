// The deploy drain (APP_UPDATE_WAITS_FOR_PLAYTESTS): npm run update, once packed,
// holds the gateway: new playtests (run_playtest, open_test_copy) are turned
// away with a retry message while the running ones end; everything else goes
// on. The hold ends when the update releases it or after APP_UPDATE_PENDING_TTL_MS.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { Router } from '../src/core/router.js';
import { APP_UPDATE_PENDING_TTL_MS } from '../src/constants/app.js';
import { updateHoldFlag } from '../app/shell.js';
import { mockMachine, startGateway, textOf } from './helpers.mjs';

test('an update hold turns new playtests away with a retry, lets other calls through, and shows in /api/status until released', async () => {
  const g = await startGateway([mockMachine('win')], { mode: 'full' });
  try {
    assert.equal((await g.api('POST', '/update-hold', { by: 'x' }, { as: null })).status, 401, 'the hub only');
    let r = await g.api('POST', '/update-hold', { by: 'npm run update' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.hold.by, 'npm run update');
    for (const tool of ['run_playtest', 'open_test_copy', 'wait_for_playtest']) {
      const out = await g.call(tool, { intent: 'Try a playtest during an update' });
      assert.equal(out.isError, true);
      assert.match(textOf(out), new RegExp(`The gateway is updating, so ${tool} was turned away and nothing started\\. Retry in about 2 minutes\\.`));
    }
    const other = await g.call('execute_luau', { target_studio_id: 'win:alpha', intent: 'Edit while an update waits', code: 'print(1)', datamodel_type: 'Edit' });
    assert.equal(other.isError, false, textOf(other));
    const status = await (await fetch(`${g.base}/api/status`)).json();
    assert.equal(status.updatePending.by, 'npm run update');
    assert.ok((await g.activity()).some((e) => e.constant === 'app.APP_UPDATE_WAITS_FOR_PLAYTESTS' && e.action === 'refuse'));
    r = await g.api('DELETE', '/update-hold');
    assert.equal(r.body.hold, null);
    const after = await g.call('run_playtest', { intent: 'Try again after the hold' });
    assert.doesNotMatch(textOf(after), /The gateway is updating/);
    assert.equal((await (await fetch(`${g.base}/api/status`)).json()).updatePending, null);
  } finally { await g.close(); }
});

test('a hold nobody releases ends on its own (an update that died while waiting)', () => {
  const rules = createRegistry();
  let now = Date.parse('2026-12-05T12:00:00Z');
  const router = new Router({ rules, activity: new Activity(rules), backends: [], now: () => now });
  assert.equal(router.updateHold(), null);
  router.holdForUpdate('npm run update');
  assert.equal(router.updateHold()?.by, 'npm run update');
  assert.deepEqual(router.updateHold()?.waitingFor, [], 'nothing going: the update may stop the app');
  router.use({ hooks: { playtestsRunning: () => ['run_playtest Jungle Base in agent:abc'] } });
  assert.deepEqual(router.updateHold()?.waitingFor, ['run_playtest Jungle Base in agent:abc'], 'a playtest started by hand is waited for too');
  now += APP_UPDATE_PENDING_TTL_MS + 1;
  assert.equal(router.updateHold(), null);
});

test('npm run update reaches the running app with --hold-for-update and --release-update-hold', () => {
  assert.equal(updateHoldFlag(['exe', '--hold-for-update']), 'hold');
  assert.equal(updateHoldFlag(['exe', '--release-update-hold']), 'release');
  assert.equal(updateHoldFlag(['exe', '--stop']), null);
});
