// The deploy drain (APP_UPDATE_WAITS_FOR_PLAYTESTS): npm run update, once packed,
// holds the gateway: new playtests (run_playtest, open_test_copy, wait_for_playtest)
// do not start while the running ones end; everything else goes on. Over HTTP
// such a call gets 503 with the draining header 'update' (APP_UPDATE_QUEUES_HELD_CALLS),
// which the doorway and a paired machine's app hold until the next gateway; a
// call made inside the hub process is turned away with a retry message. The
// hold ends when the update releases it or after APP_UPDATE_PENDING_TTL_MS.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { Router } from '../src/core/router.js';
import { APP_UPDATE_PENDING_TTL_MS, APP_UPDATE_QUEUES_HELD_CALLS } from '../src/constants/app.js';
import { NETWORK_DRAINING_HEADER, NETWORK_DRAINING_UPDATE } from '../src/constants/network.js';
import { heldReply } from '../src/core/agentEndpoint.js';
import { mockMachine, startGateway, textOf } from './helpers.mjs';

test('a call an update holds keeps the copy it names in use, each time it is asked again, until its client gives up', () => {
  const rules = createRegistry();
  const router = new Router({ rules, activity: new Activity(rules), backends: [] });
  const touched = [];
  router.use({ hooks: { touch: (id, tool) => { touched.push([id, tool]); } } });
  const call = (name, args = {}) => ({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name, arguments: args } });
  router.heldByUpdate(call('wait_for_playtest', { target_studio_id: 'win:alpha' }));
  assert.deepEqual(touched, [], 'no update waits: the call runs, and counts as any call does');
  router.holdForUpdate('npm run update --drain', { drain: true });
  // Its agent cannot play the copy while the call is held, so the idle sweep must not take it for a forgotten one.
  assert.equal(router.heldByUpdate(call('wait_for_playtest', { target_studio_id: 'win:alpha' }))?.tool, 'wait_for_playtest');
  router.heldByUpdate(call('wait_for_playtest', { target_studio_id: 'win:alpha' }));
  assert.deepEqual(touched, [['win:alpha', undefined], ['win:alpha', undefined]], 'in use, not yet played');
  router.heldByUpdate(call('open_test_copy'));
  router.heldByUpdate(call('wait_for_playtest', { target_studio_id: 'alpha' }));
  assert.equal(touched.length, 2, 'a call that names no Studio keeps none');
});

test('an update hold answers new playtests with the update header (nothing runs), lets other calls through, and shows in /api/status until released', async () => {
  const g = await startGateway([mockMachine('win')], { mode: 'full' });
  try {
    assert.equal((await g.api('POST', '/update-hold', { by: 'x' }, { as: null })).status, 401, 'the hub only');
    let r = await g.api('POST', '/update-hold', { by: 'npm run update' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.hold.by, 'npm run update');
    assert.equal(APP_UPDATE_QUEUES_HELD_CALLS, true);
    for (const tool of ['run_playtest', 'open_test_copy', 'wait_for_playtest']) {
      const res = await fetch(g.gw.url, {
        method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: tool, arguments: { intent: 'Try a playtest during an update' } } }),
      });
      assert.equal(res.status, 503);
      assert.equal(res.headers.get(NETWORK_DRAINING_HEADER), NETWORK_DRAINING_UPDATE, 'the doorway holds it');
      const body = await res.json();
      assert.equal(body.id, 3);
      assert.match(body.error.message, new RegExp(`^The gateway is updating \\(since \\d\\d:\\d\\dZ\\), so ${tool} did not run yet\\..*send it again once the update is done`));
      // A client that reached the gateway directly sees that text as its error.
      await assert.rejects(g.call(tool, { intent: 'Try a playtest during an update' }), /did not run yet/);
    }
    const cancel = await fetch(g.gw.url, {
      method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'run_playtest', arguments: { cancel: 'run_x', intent: 'Cancel during an update' } } }),
    });
    assert.notEqual(cancel.headers.get(NETWORK_DRAINING_HEADER), NETWORK_DRAINING_UPDATE, 'a cancel or result_of is never held');
    const other = await g.call('execute_luau', { target_studio_id: 'win:alpha', intent: 'Edit while an update waits', code: 'print(1)', datamodel_type: 'Edit' });
    assert.equal(other.isError, false, textOf(other));
    const status = await (await fetch(`${g.base}/api/status`)).json();
    assert.equal(status.updatePending.by, 'npm run update');
    // gateway_status lists the held calls (APP_UPDATE_LISTS_HELD_CALLS), so nobody takes them for hung ones.
    const listed = JSON.parse(textOf(await g.call('gateway_status', { intent: 'See what the update holds' })));
    const held = listed.activeCalls.filter((c) => c.held === true);
    // Each tool was sent twice above (raw, and through a client): two calls each.
    assert.deepEqual(held.map((c) => c.tool).sort(), ['open_test_copy', 'open_test_copy', 'run_playtest', 'run_playtest', 'wait_for_playtest', 'wait_for_playtest']);
    assert.ok(held.every((c) => /^held for update until \d\d:\d\dZ at the latest$/.test(c.state) && c.intent === 'Try a playtest during an update'), JSON.stringify(held));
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

// 2026-12-07: Jungle Base's owner cancel was turned away "the gateway is updating" during a drain, though the hold's
// own text says owners may stop their runs to let it go sooner.
test('cancelling a run (run_playtest cancel) is never turned away by an update, nor waited for (APP_UPDATE_LETS_CANCELS_THROUGH)', async () => {
  const rules = createRegistry();
  const router = new Router({ rules, activity: new Activity(rules), backends: [], now: () => Date.parse('2026-12-05T12:59:00Z') });
  router.holdForUpdate('npm run update', { drain: true });
  const cancel = await router.call('run_playtest', { project: 'Game', cancel: 'run_1', intent: 'Stop my run so the update can go' });
  assert.doesNotMatch(textOf(cancel), /The gateway is updating/);
  assert.match(textOf((await router.call('run_playtest', { project: 'Game', cancel: '  ', intent: 'Blank cancel starts a run' }))), /^The gateway is updating/, 'a blank cancel is a run start, still turned away');

  let release;
  const gate = new Promise((r) => { release = r; });
  router.use({ tools: [{ name: 'run_playtest', handler: async () => { await gate; return { content: [{ type: 'text', text: '{}' }] }; } }] });
  router.releaseUpdateHold();
  const inFlight = router.call('run_playtest', { project: 'Game', cancel: 'run_1', intent: 'Stop my run' });
  router.holdForUpdate('npm run update');
  assert.deepEqual(router.updateHold()?.waitingFor, [], 'a cancel in flight is not waited for');
  release();
  await inFlight;
});

test('router.heldByUpdate: only a pending update holds, only the playtest tools, never result_of or cancel nor a copy or turn already asked for; heldReply carries the id', () => {
  const rules = createRegistry();
  const router = new Router({ rules, activity: new Activity(rules), backends: [], now: () => Date.parse('2026-12-05T12:00:00Z') });
  const call = (name, args = {}) => ({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name, arguments: args } });
  assert.equal(router.heldByUpdate(call('run_playtest')), null, 'no update pending');
  router.holdForUpdate('npm run update');
  assert.deepEqual(router.heldByUpdate(call('run_playtest')), { tool: 'run_playtest', since: '12:00Z' });
  assert.equal(router.heldByUpdate(call('execute_luau')), null);
  assert.equal(router.heldByUpdate(call('run_playtest', { result_of: 'run_1' })), null);
  assert.equal(router.heldByUpdate(call('run_playtest', { cancel: 'run_1' })), null);
  // With the ticket of a copy or a turn the agent already has, holding the call would hold up the work the update waits for.
  router.use({ hooks: { turnTicket: (id) => id === 'pt_1' } });
  for (const [tool, args, held] of /** @type {[string, *, boolean][]} */ ([
    ['open_test_copy', { ticket: 'tc_1' }, false], ['open_test_copy', { ticket: 'tc_1', release: true }, false], ['open_test_copy', { ticket: ' ', release: true }, true],
    ['wait_for_playtest', { ticket: 'pt_1' }, false], ['wait_for_playtest', { ticket: 'pt_0', release: true }, false], ['wait_for_playtest', { ticket: 'pt_0' }, true],
  ])) assert.equal(Boolean(router.heldByUpdate(call(tool, args))), held, `${tool} ${JSON.stringify(args)}`);
  assert.equal(router.heldByUpdate({ jsonrpc: '2.0', id: 1, method: 'tools/list' }), null);
  assert.equal(router.heldByUpdate([call('execute_luau'), call('open_test_copy')])?.tool, 'open_test_copy', 'a batch with one is held whole');
  const reply = heldReply(call('run_playtest'), { tool: 'run_playtest', since: '12:00Z' });
  assert.equal(reply.status, 503);
  assert.equal(reply.headers[NETWORK_DRAINING_HEADER], NETWORK_DRAINING_UPDATE);
  assert.equal(JSON.parse(reply.body).id, 9);
  router.releaseUpdateHold();
  assert.equal(router.heldByUpdate(call('run_playtest')), null);
});
