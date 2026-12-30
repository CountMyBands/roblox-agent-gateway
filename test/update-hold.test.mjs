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
import { APP_UPDATE_DRAIN_WAIT_MAX_MS, APP_UPDATE_HELD_CALL_SEEN_MS, APP_UPDATE_HOLDS_INTENT_CHARS, APP_UPDATE_PENDING_TTL_MS, APP_UPDATE_WAIT_MAX_MS, APP_UPDATE_QUEUES_HELD_CALLS } from '../src/constants/app.js';
import { NETWORK_DRAINING_HEADER, NETWORK_DRAINING_UPDATE } from '../src/constants/network.js';
import { heldReply } from '../src/core/agentEndpoint.js';
import { updateHoldFlag } from '../app/shell.js';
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

test('a hold tells run_playtest at once (hooks.updateHeld), so runs in line take no copy; the update gives up after APP_UPDATE_WAIT_MAX_MS (10 min)', () => {
  const rules = createRegistry();
  const router = new Router({ rules, activity: new Activity(rules), backends: [], now: () => Date.parse('2026-12-05T12:00:00Z') });
  let told = 0;
  router.use({ hooks: { updateHeld: () => { told += 1; } } });
  router.holdForUpdate('npm run update');
  assert.equal(told, 1);
  assert.equal(APP_UPDATE_WAIT_MAX_MS, 10 * 60 * 1000);
});

test('a turned-away call names what the update waits for and since when (the tool, its intent, its start), at most a few', async () => {
  const rules = createRegistry();
  const router = new Router({ rules, activity: new Activity(rules), backends: [], now: () => Date.parse('2026-12-05T12:59:00Z') });
  router.holdForUpdate('npm run update');
  const calls = [
    { tool: 'run_playtest', intent: 'Ragdoll suites: the knockdown and get-up on stairs', startedAt: '2026-12-05T12:54:10Z' },
    { tool: 'open_test_copy', intent: 'x'.repeat(APP_UPDATE_HOLDS_INTENT_CHARS + 5), startedAt: '2026-12-05T12:56:00Z' },
    { tool: 'execute_luau', intent: 'not a playtest', startedAt: '2026-12-05T12:57:00Z' },
  ];
  router.activeCalls = () => /** @type {*} */ (calls);
  router.use({ hooks: { playtestsRunning: () => ['run_playtest Jungle Base in agent:abc (since 12:50Z)', 'b', 'c'] } });
  const hold = router.updateHold();
  assert.equal(hold?.waitingFor[0], 'run_playtest: Ragdoll suites: the knockdown and get-up on stairs (started 12:54Z)');
  assert.equal(hold?.waitingFor[1], `open_test_copy: ${'x'.repeat(APP_UPDATE_HOLDS_INTENT_CHARS)}… (started 12:56Z)`);
  assert.equal(hold?.waitingFor.length, 5, 'execute_luau is not waited for');
  const out = await router.call('run_playtest', { intent: 'Try during the update' });
  assert.match(textOf(out), /^The gateway is updating \(since 12:59Z\) and waits for 5 runs to end: run_playtest: Ragdoll suites: the knockdown and get-up on stairs \(started 12:54Z\); open_test_copy: x+… \(started 12:56Z\); run_playtest Jungle Base in agent:abc \(since 12:50Z\); and 2 more\. So run_playtest was turned away/);
});

test('collecting a background run (run_playtest result_of) is never turned away by an update, nor waited for (APP_UPDATE_LETS_COLLECTS_THROUGH)', async () => {
  const rules = createRegistry();
  const router = new Router({ rules, activity: new Activity(rules), backends: [], now: () => Date.parse('2026-12-05T12:59:00Z') });
  router.holdForUpdate('npm run update');
  const collect = await router.call('run_playtest', { project: 'Game', result_of: 'run_1', intent: 'Collect my run' });
  assert.doesNotMatch(textOf(collect), /The gateway is updating/);
  const start = await router.call('run_playtest', { project: 'Game', intent: 'Start one' });
  assert.match(textOf(start), /^The gateway is updating/, 'starting a run is still turned away');

  // A collect call in flight is not something the update waits for; a background run is (playtestsRunning).
  let release;
  const gate = new Promise((r) => { release = r; });
  router.use({ tools: [{ name: 'run_playtest', handler: async () => { await gate; return { content: [{ type: 'text', text: '{}' }] }; } }] });
  router.releaseUpdateHold();
  const inFlight = router.call('run_playtest', { project: 'Game', result_of: 'run_1', intent: 'Collect my run' });
  router.holdForUpdate('npm run update');
  router.use({ hooks: { playtestsRunning: () => ['run_playtest Game (run_2, started 12:50Z)'] } });
  assert.deepEqual(router.updateHold()?.waitingFor, ['run_playtest Game (run_2, started 12:50Z)']);
  release();
  await inFlight;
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

test('open_test_copy with a ticket collects or gives up a copy already asked for: never turned away by an update; without one it is', async () => {
  const router = new Router({ rules: createRegistry(), activity: new Activity(createRegistry()), backends: [], now: () => Date.parse('2026-12-05T12:59:00Z') });
  router.holdForUpdate('npm run update');
  const call = (/** @type {*} */ args) => ({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'open_test_copy', arguments: { project: 'Game', intent: 'Test the door', ...args } } });
  assert.equal(router.heldByUpdate(call({ ticket: 'tc_1' })), null);
  assert.equal(router.heldByUpdate(call({ ticket: 'tc_1', release: true })), null);
  assert.equal(router.heldByUpdate(call({}))?.tool, 'open_test_copy');
  assert.equal(router.heldByUpdate(call({ ticket: ' ', release: true }))?.tool, 'open_test_copy', 'a blank ticket asks for a new copy');
});

test('wait_for_playtest with the ticket of a turn in line or held goes through; one the queue does not know starts a new wait and is held', () => {
  const router = new Router({ rules: createRegistry(), activity: new Activity(createRegistry()), backends: [], now: () => Date.parse('2026-12-05T12:59:00Z') });
  router.use({ hooks: { turnTicket: (id) => id === 'pt_1' } });
  router.holdForUpdate('npm run update');
  const held = (/** @type {*} */ args) => router.heldByUpdate({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'wait_for_playtest', arguments: { target_studio_id: 'win:s1', ...args } } })?.tool ?? null;
  assert.equal(held({ ticket: 'pt_1' }), null);
  assert.equal(held({ ticket: 'pt_0', release: true }), null, 'giving a turn up is never held');
  for (const args of [{}, { ticket: 'pt_0' }, { ticket: ' ', release: true }]) assert.equal(held(args), 'wait_for_playtest', JSON.stringify(args));
});

test('npm run update reaches the running app with --hold-for-update and --release-update-hold', () => {
  assert.equal(updateHoldFlag(['exe', '--hold-for-update']), 'hold');
  assert.equal(updateHoldFlag(['exe', '--release-update-hold']), 'release');
  assert.equal(updateHoldFlag(['exe', '--stop']), null);
});

test('APP_UPDATE_DRAIN: a drain hold turns new playtests away, gives the ones going longer, says drain in /api/status; asked again without drain it is the normal hold', async () => {
  assert.equal(updateHoldFlag(['exe', '--hold-for-update-drain']), 'drain');
  const g = await startGateway([mockMachine('win')], { mode: 'full' });
  try {
    const r = await g.api('POST', '/update-hold', { by: 'npm run update', drain: true });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.hold.drain, true);
    await assert.rejects(g.call('run_playtest', { intent: 'A new run during a drain' }), /^.*The gateway is updating.*did not run yet/, 'new runs still do not start');
    assert.equal((await (await fetch(`${g.base}/api/status`)).json()).updatePending.drain, true);
    assert.ok((await g.activity()).some((e) => e.type === 'update' && /new ones, and the ones still in line, are held for the new gateway; the ones going get longer to end/.test(e.message ?? '')));
    const normal = await g.api('POST', '/update-hold', { by: 'npm run update' });
    assert.equal(normal.body.hold.drain, false, 'the drain ran out: the normal hold');
  } finally { await g.close(); }

  const rules = createRegistry();
  const router = new Router({ rules, activity: new Activity(rules), backends: [], now: () => Date.parse('2026-12-07T03:30:00Z') });
  let told = 0;
  router.use({ hooks: { updateHeld: () => { told += 1; } } });
  router.holdForUpdate('npm run update', { drain: true });
  assert.equal(router.updateHold()?.drain, true);
  assert.equal(told, 1, 'run_playtest is told either way');
  router.use({ hooks: { playtestsRunning: () => ['run_playtest Jungle Base (run_d2286d3c, started 01:57Z)'] } });
  assert.deepEqual(router.updateHold()?.waitingFor, ['run_playtest Jungle Base (run_d2286d3c, started 01:57Z)'], 'a run with a copy is waited for');
});

test('APP_UPDATE_NAMES_SYNCS_IN_PLAY: a pending update names the Rojo syncs in Play as notes, never as something it waits for', () => {
  const rules = createRegistry();
  const router = new Router({ rules, activity: new Activity(rules), backends: [], now: () => Date.parse('2026-12-05T12:00:00Z') });
  const line = "Hollow Game's Rojo sync into Hollow on 'igloo': that Studio is in Play, so a restart now pauses the sync until it is back in Edit";
  router.use({ hooks: { updateNotes: () => [line] } });
  assert.equal(router.updateHold(), null, 'no update, no notes');
  router.holdForUpdate('npm run update');
  const hold = router.updateHold();
  assert.deepEqual(hold?.notes, [line]);
  assert.deepEqual(hold?.waitingFor, [], 'a synced window in Play never holds the update');
});

test('router.heldByUpdate: only a pending update holds, only the playtest tools, never result_of or cancel; heldReply carries the id', () => {
  const rules = createRegistry();
  const router = new Router({ rules, activity: new Activity(rules), backends: [], now: () => Date.parse('2026-12-05T12:00:00Z') });
  const call = (name, args = {}) => ({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name, arguments: args } });
  assert.equal(router.heldByUpdate(call('run_playtest')), null, 'no update pending');
  router.holdForUpdate('npm run update');
  assert.deepEqual(router.heldByUpdate(call('run_playtest')), { tool: 'run_playtest', since: '12:00Z' });
  assert.equal(router.heldByUpdate(call('execute_luau')), null);
  assert.equal(router.heldByUpdate(call('run_playtest', { result_of: 'run_1' })), null);
  assert.equal(router.heldByUpdate(call('run_playtest', { cancel: 'run_1' })), null);
  assert.equal(router.heldByUpdate({ jsonrpc: '2.0', id: 1, method: 'tools/list' }), null);
  assert.equal(router.heldByUpdate([call('execute_luau'), call('open_test_copy')])?.tool, 'open_test_copy', 'a batch with one is held whole');
  const reply = heldReply(call('run_playtest'), { tool: 'run_playtest', since: '12:00Z' });
  assert.equal(reply.status, 503);
  assert.equal(reply.headers[NETWORK_DRAINING_HEADER], NETWORK_DRAINING_UPDATE);
  assert.equal(JSON.parse(reply.body).id, 9);
  router.releaseUpdateHold();
  assert.equal(router.heldByUpdate(call('run_playtest')), null);
});

test('APP_UPDATE_LISTS_HELD_CALLS: activeCalls lists each call a pending update holds, "held for update until <time> at the latest", while it is asked again; never something the update waits for', () => {
  const rules = createRegistry();
  let t = Date.parse('2026-12-11T06:41:00Z');
  const router = new Router({ rules, activity: new Activity(rules), backends: [], now: () => t });
  const call = (id, name, args = {}) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
  router.holdForUpdate('npm run update --drain', { drain: true });
  assert.deepEqual(router.heldCalls(), []);
  t += 21 * 60_000; // 07:02Z
  router.heldByUpdate(call(4, 'run_playtest', { intent: 'Probe the phase' }), { session: 's-1' });
  t += 3 * 60_000; // 07:05Z
  router.heldByUpdate(call(7, 'open_test_copy', { intent: 'Open a copy' }));
  // The doorway asks again every few seconds: the first call keeps its own start.
  for (let i = 0; i < 3; i += 1) { t += 2000; router.heldByUpdate(call(4, 'run_playtest', { intent: 'Probe the phase' }), { session: 's-1' }); router.heldByUpdate(call(7, 'open_test_copy', { intent: 'Open a copy' })); }
  // 90 min of drain and the normal wait after it, from when the hold began.
  const until = new Date(Date.parse('2026-12-11T06:41:00Z') + APP_UPDATE_DRAIN_WAIT_MAX_MS + APP_UPDATE_WAIT_MAX_MS).toISOString().slice(11, 16);
  const held = router.heldCalls();
  assert.deepEqual(held.map((c) => [c.tool, c.intent, c.startedAt, c.state, c.held]), [
    ['run_playtest', 'Probe the phase', '2026-12-11T07:02:00.000Z', `held for update until ${until}Z at the latest`, true],
    ['open_test_copy', 'Open a copy', '2026-12-11T07:05:00.000Z', `held for update until ${until}Z at the latest`, true],
  ]);
  assert.deepEqual(router.updateHold()?.waitingFor, [], 'a held call never ran: the update does not wait for it');
  // Told again (a long hold re-told, or the drain ran out): the same latest time.
  router.holdForUpdate('npm run update --drain');
  assert.equal(router.heldCalls()[0].state, `held for update until ${until}Z at the latest`);
  // A call its client gave up on is no longer asked again: it leaves the list.
  t += APP_UPDATE_HELD_CALL_SEEN_MS + 1000;
  router.heldByUpdate(call(7, 'open_test_copy', { intent: 'Open a copy' }));
  assert.deepEqual(router.heldCalls().map((c) => c.tool), ['open_test_copy']);
  router.releaseUpdateHold();
  assert.deepEqual(router.heldCalls(), []);
});
