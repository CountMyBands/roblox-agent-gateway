// What Devices and gateway_status say must still be true (Alex, 2026-12-07: "Can you find all these types of weird
// bugs please and figure it all out"). Each test replays one live case from 2026-12-07:
//   - home:666cae74 / edu:0c7d1c21: a call timed out after its window had closed, and the Studio stayed
//     "unresponsive" for good (HEALTH_FORGET_UNLISTED);
//   - edu after its reboot: the map kept the windows its machine listed before the link dropped (HEALTH_MAP_WINDOWS_NEED_LINK);
//   - a busy test copy whose execute_luau ran long turned red "MCP disconnected" with a Restart, though the gateway
//     closes such copies itself (HEALTH_STATUS_COPY_NOT_ANSWERING_QUIET).
// Mock machines and fakes only: nothing reaches a real machine or Studio.
import test from 'node:test';
import assert from 'node:assert/strict';
import { McpError, ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { Router } from '../src/core/router.js';
import { createFeature } from '../src/features/studios/index.js';
import { windowProblems } from '../src/features/deviceHealth/index.js';
import { HEALTH_QUARANTINE_RECHECK_MS, HEALTH_STUDIO_DISCONNECT_PATTERNS } from '../src/constants/health.js';
import { appMachine, mockMachine, startGateway, textOf, waitFor } from './helpers.mjs';
import { DEVICES_LIST_STATE_NOTES } from '../src/constants/devices.js';
import { fill } from '../src/core/text.js';

// The dashboard modules read location/sessionStorage when imported (api.js takes the token from the fragment).
globalThis.location = /** @type {*} */ ({ hash: '', pathname: '/', search: '', origin: 'http://127.0.0.1:1', port: '1' });
globalThis.sessionStorage = /** @type {*} */ ({ getItem: () => null, setItem: () => {} });
globalThis.history = /** @type {*} */ ({ replaceState: () => {} });
const { windowStatus, emptyCardText } = await import('../dashboard/views/devices.js');

const text = (value, isError = false) => ({ content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }], isError });

/** A machine whose Studio MCP server is a function; a call to a Studio in `hang` waits for `release`. */
function fakeBackend(id, studios) {
  /** @type {(() => void)[]} */
  const hung = [];
  const b = {
    id, label: id, enabled: true, state: 'connected', remote: true, generation: 0, calls: /** @type {*[]} */ ([]), studios,
    tools: ['list_roblox_studios', 'get_studio_state', 'execute_luau'].map((name) => ({ name, inputSchema: { type: 'object', properties: name === 'list_roblox_studios' ? {} : { studio_id: { type: 'string' } } } })),
    /** Ends every hung call with a timeout, as Studio MCP does once the window is gone. */
    timeOutHung() { for (const fn of hung.splice(0)) fn(); },
    async call(/** @type {string} */ tool, /** @type {*} */ args) {
      b.calls.push({ tool, args });
      if (tool === 'list_roblox_studios') return text({ studios: b.studios.map((s) => ({ id: s.id, name: s.name })) });
      const s = b.studios.find((x) => x.id === args.studio_id);
      if (s?.hang) return new Promise((_resolve, reject) => { hung.push(() => reject(new McpError(ErrorCode.RequestTimeout, 'Request timed out'))); });
      if (!s) return text(`Studio ${args.studio_id} not found`, true);
      return text('- Current Studio Mode: Edit\n- Available DataModels: Edit');
    },
    async answersPing() { return true; },
    async restartIfSilent() { return 'answers'; },
    async restart() { return true; },
    async connect() { return true; },
    summary() { return { name: id }; },
  };
  return b;
}

function fakeClock(start = Date.parse('2026-12-07T13:12:00Z')) {
  let t = start;
  let timers = /** @type {{at: number, fn: () => void}[]} */ ([]);
  return {
    now: () => t,
    setTimer(/** @type {() => void} */ fn, /** @type {number} */ ms) { const h = { at: t + ms, fn }; timers.push(h); return h; },
    clearTimer(/** @type {*} */ h) { timers = timers.filter((x) => x !== h); },
    pending: () => timers.length,
    async advance(/** @type {number} */ ms) {
      const end = t + ms;
      for (;;) {
        const due = timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        timers = timers.filter((x) => x !== due);
        t = due.at;
        due.fn();
        for (let i = 0; i < 30; i++) await Promise.resolve();
      }
      t = end;
    },
  };
}

function studiosOn(/** @type {*[]} */ backends, /** @type {*} */ hooks = {}) {
  const rules = createRegistry();
  rules.useValues({ global: {}, machines: {} });
  const activity = new Activity(rules);
  const router = new Router({ rules, activity, backends, mode: 'full' });
  const clock = fakeClock();
  const feature = createFeature({ rules, activity, router, machines: router.backends, deps: { clock, hooks } });
  // fresh: each list asks the machine now (HEALTH_LIST_FROM_MAP answers from the map otherwise), as these cases sweep by listing.
  const list = async () => JSON.parse((await feature.tools[0].handler({ fresh: true })).content[0].text);
  return { activity, clock, studios: feature.studios, list };
}

test('HEALTH_FORGET_UNLISTED: a call that times out after its window closed leaves no "unresponsive" Studio behind (home:666cae74, edu:0c7d1c21)', async () => {
  const home = fakeBackend('home', [{ id: '666cae74', name: 'Jungle Base (test copy)' }, { id: 'keep', name: 'Hollow Game' }]);
  const s = studiosOn([home]);
  await s.list();
  home.studios[0].hang = true;
  // An execute_luau is running in the copy when its window closes ("Bound studio … disconnected").
  const call = s.studios.guardCall(s.studios.parse('home:666cae74'), 'execute_luau', 1000, () => home.call('execute_luau', { studio_id: '666cae74' }));
  home.studios = home.studios.filter((x) => x.id !== '666cae74');
  await s.list();
  assert.equal(s.studios.isListed('home:666cae74'), false);
  // Studio MCP answers the call with a timeout only afterwards: before the fix this marked a Studio nobody lists.
  home.timeOutHung();
  await assert.rejects(call, /timed out/);
  // The re-check (due at once) lists the machine, doesn't find it, and forgets it.
  await s.clock.advance(1);
  assert.deepEqual(s.studios.healthSummary(), [], 'nothing left "unresponsive" (gateway_status unresponsiveStudios)');
  assert.equal(s.studios.status('home:666cae74'), 'gone');
  const lists = () => home.calls.filter((c) => c.tool === 'list_roblox_studios').length;
  const before = lists();
  await s.clock.advance(HEALTH_QUARANTINE_RECHECK_MS * 4);
  assert.equal(lists(), before, 'no re-check every 15 s forever');
  assert.equal(home.calls.filter((c) => c.tool === 'get_studio_state').length, 0, 'the closed window is never asked');
  assert.deepEqual(s.studios.healthSummary(), []);
});

test('HEALTH_FORGET_UNLISTED: any list of the machine sweeps a record whose Studio it no longer lists, and says so in Activity', async () => {
  const edu = fakeBackend('edu', [{ id: 'f6541a41', name: 'Jungle Base (test copy)' }]);
  const s = studiosOn([edu]);
  await s.list();
  // The ghost as the live gateway held it: a strike against a Studio that left the list before the timeout came back.
  s.studios.healthMonitor.timedOut('edu:0c7d1c21', { error: 'MCP error -32001: Request timed out', tool: 'execute_luau' });
  assert.equal(s.studios.healthSummary().length, 1);
  await s.list();
  assert.deepEqual(s.studios.healthSummary(), []);
  assert.ok(s.activity.list().some((e) => e.kind === 'event' && e.studio === 'edu:0c7d1c21' && /no longer watched for answers/.test(e.message)));
  // A Studio still listed keeps its record: only the list decides.
  s.studios.healthMonitor.timedOut('edu:f6541a41', { error: 'timed out', tool: 'execute_luau' });
  await s.list();
  assert.equal(s.studios.isUnresponsive('edu:f6541a41'), true);
});

test('HEALTH_MAP_WINDOWS_NEED_LINK: a machine whose link is down shows no windows or copies on the map, and they come back with the link (edu after its reboot)', async (t) => {
  const studios = JSON.stringify([{ id: 'pre-reboot', name: 'Jungle Base' }]);
  const m = await startGateway([mockMachine('win'), mockMachine('edu', { MOCK_STUDIOS: studios })]);
  t.after(() => m.close());
  await m.call('list_roblox_studios', {});
  const ids = async () => (await m.api('GET', '/devices-map')).body.studios.map((/** @type {*} */ s) => s.id).sort();
  assert.ok((await ids()).includes('edu:pre-reboot'));
  const edu = m.gw.backends.get('edu');
  await edu.stop();
  edu.halted = true; // stays down for the test (nothing reconnects it)
  const map = (await m.api('GET', '/devices-map')).body;
  assert.equal(map.machines.find((/** @type {*} */ x) => x.id === 'edu').state, 'down');
  assert.deepEqual(map.studios.filter((/** @type {*} */ s) => s.machine === 'edu'), [], 'what edu listed before the drop is not shown as open');
  assert.equal(map.testCopies.filter((/** @type {*} */ c) => c.machine === 'edu').length, 0);
  assert.deepEqual(map.machines.find((/** @type {*} */ x) => x.id === 'edu').projects, []);
  assert.ok((await ids()).some((id) => id.startsWith('win:')), "the other machines' windows stay");
  assert.equal(map.machines.find((/** @type {*} */ x) => x.id === 'edu').windowsListed, false);
  edu.halted = false;
  assert.equal(await edu.connect(), true);
  // Up again but not listed yet: "Looking for Studios…", never "No Studio open" (right after a deploy or reconnect).
  const early = (await m.api('GET', '/devices-map')).body.machines.find((/** @type {*} */ x) => x.id === 'edu');
  assert.equal(early.windowsListed, false);
  assert.equal(emptyCardText(early, { offline: false }), 'Looking for Studios…');
  await m.call('list_roblox_studios', {});
  const late = (await m.api('GET', '/devices-map')).body.machines.find((/** @type {*} */ x) => x.id === 'edu');
  assert.equal(late.windowsListed, true);
  assert.equal(emptyCardText(late, { offline: false }), 'No Studio open');
  assert.equal(emptyCardText(late, { offline: true }), "Can't see its Studios");
  assert.ok((await ids()).includes('edu:pre-reboot'), 'back once the link is up and lists it');
});

test("HEALTH_STATUS_COPY_NOT_ANSWERING_QUIET: a test copy that stops answering is grey with no health problem; Alex's own window stays red", () => {
  // Devices health (the panel's red line and Restart).
  assert.deepEqual(windowProblems({ id: 'edu:c', machine: 'edu', notAnswering: true, testCopy: true }), []);
  assert.equal(windowProblems({ id: 'win:j', machine: 'win', notAnswering: true })[0]?.reason, 'mcpDisconnected');
  // The row's status word.
  const now = Date.parse('2026-12-07T14:34:00Z');
  const copyRow = windowStatus({ status: 'unresponsive', testCopy: true }, { copy: { state: 'open' }, now });
  assert.deepEqual([copyRow.word, copyRow.tone], ['Not answering', 'idle']);
  const asStudio = windowStatus({ status: 'quarantined', kind: 'testCopy' }, { now });
  assert.equal(asStudio.tone, 'idle');
  const own = windowStatus({ status: 'quarantined', owner: 'user' }, { now });
  assert.deepEqual([own.word, own.tone], ['Not answering', 'crit']);
});

test("DEVICES_LIST_STATE_NOTES: list_devices notes a machine whose Studio link is not up, and a machine whose app was never paired reads not_paired (home, 2026-12-07)", async (t) => {
  // 'lap' is listed but its app never paired, so nothing reaches its Studio.
  const lap = { id: 'lap', label: 'lap', enabled: true, os: /** @type {const} */ ('windows'), transport: { kind: /** @type {const} */ ('device'), command: '', args: [], env: {} } };
  const m = await startGateway([mockMachine('win'), appMachine('home'), appMachine('edu'), lap], { waitConnected: false });
  t.after(() => m.close());
  await waitFor(() => ['win', 'home', 'edu'].every((id) => m.gw.backends.get(id)?.state === 'connected'), 20000, 'machines to connect');
  const edu = m.gw.backends.get('edu');
  await edu.stop();
  edu.halted = true;
  const body = JSON.parse(textOf(await m.call('list_devices', {})));
  const by = (/** @type {string} */ id) => body.devices.find((/** @type {*} */ d) => d.name === id);
  const down = fill(DEVICES_LIST_STATE_NOTES.studioDown, { studio: 'down' });
  assert.deepEqual(['win', 'home'].map((id) => [by(id).state, by(id).studio, by(id).note ?? null]), [['connected', 'connected', null], ['connected', 'connected', null]]);
  assert.deepEqual([by('edu').state, by('edu').studio, by('edu').note], ['connected', 'down', down], 'its app is up, its Studio link is not');
  assert.deepEqual([by('lap').state, by('lap').studio, by('lap').note], ['not_paired', 'down', down]);
  assert.deepEqual([body.connected, body.appsConnected, body.total], [2, 3, 4], 'connected: machines whose Studio works (win, home)');
  assert.equal(JSON.stringify(body).includes('not_installed'), false);
  // What the machine panel's Technical fold showed is list_devices', the same as Devices reads it (the user 2026-12-15:
  // "remove technical stuff. just make sure agents can read it by mcp").
  const map = (await m.api('GET', '/devices-map')).body;
  for (const mm of map.machines) {
    const d = by(mm.id);
    assert.deepEqual([d.problems, d.studioAccount, d.assetWarning, d.accountWarning], [mm.problems, mm.studioAccount, mm.assetWarning, mm.accountWarning], mm.id);
    if (mm.reach?.routes) assert.deepEqual(d.routes, mm.reach.routes, `${mm.id} routes`);
  }
  assert.ok(Array.isArray(by('home').routes), 'a machine reached through its app lists its routes');
  assert.equal(by('win').routes, null, 'the hub has none');
  assert.ok(by('edu').problems.length > 0, "edu's Studio link is down: a problem with the gateway's sentence");
  // machine_screenshot names the app as what is missing.
  const shot = await m.call('machine_screenshot', { machine: 'lap' });
  assert.equal(shot.isError, true);
  assert.match(textOf(shot), /'lap' has no Roblox Agent Gateway app connected \(list_devices says why\)/);
});

for (const [how, machine] of /** @type {const} */ ([['on the hub', mockMachine], ['on a paired machine, whose app passes the line on', appMachine]])) test(`HEALTH_END_CALLS_ON_STUDIO_DISCONNECT: a call to a Studio that disconnects ends at once with "disconnected", not a 35 s timeout (edu:0c7d1c21, 2026-12-07), ${how}`, async (t) => {
  const id = '0c7d1c21-2ece-475a-a379-4af85d7f6f19';
  const studios = JSON.stringify([{ id, name: 'Jungle Base (test copy)', dropsAfterMs: 300, dropsOnCode: 'agent-read' }, { id: 'keep', name: 'Hollow Game' }]);
  const m = await startGateway([mockMachine('win'), machine('edu', { MOCK_STUDIOS: studios })]);
  t.after(() => m.close());
  await m.call('list_roblox_studios', {});
  const started = Date.now();
  const out = await m.call('execute_luau', { target_studio_id: `edu:${id}`, datamodel_type: 'Edit', code: 'return "agent-read"', intent: 'Read a value from the copy' });
  const took = Date.now() - started;
  assert.equal(out.isError, true);
  assert.ok(textOf(out).startsWith(`Studio edu:${id} disconnected from edu's Studio MCP while 'execute_luau' ran (`), textOf(out));
  assert.match(textOf(out), / s in\): it closed, crashed or dropped its connection, so no answer can come\./);
  assert.match(textOf(out), /\(fixed in code: health\.HEALTH_END_CALLS_ON_STUDIO_DISCONNECT\)/);
  assert.ok(took < 10_000, `ended in ${took} ms, not at the call's time limit`);
  const studiosFeature = m.gw.features.studios.studios;
  assert.equal(studiosFeature.isUnresponsive(`edu:${id}`), false, 'no strike: it did not time out');
  // The machine's list is read again at once: the window is gone without waiting for the next map read.
  for (let i = 0; i < 50 && studiosFeature.isListed(`edu:${id}`); i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(studiosFeature.isListed(`edu:${id}`), false);
  assert.equal(studiosFeature.isListed('edu:keep'), true);
  const activity = await m.activity();
  assert.ok(activity.some((/** @type {*} */ e) => e.kind === 'event' && e.type === 'health' && /ended 'execute_luau' at once/.test(e.message)));
  assert.equal(activity.some((/** @type {*} */ e) => e.kind === 'decision' && e.constant === 'health.HEALTH_RETRY_AFTER_TRANSPORT_FAILURE'), false, 'never resent');
});

test('HEALTH_STUDIO_DISCONNECT_PATTERNS: both StudioMCP builds\' drop lines name the Studio; "not connected yet" and late answers do not', () => {
  const id = '0c7d1c21-2ece-475a-a379-4af85d7f6f19';
  const studioOf = (/** @type {string} */ line) => HEALTH_STUDIO_DISCONNECT_PATTERNS.map((p) => p.exec(line)?.[1]).find(Boolean) ?? null;
  // Studio 0.749's StudioMCP (edu), and the older studio_mcp_proxy (the Mac, home): lines from the live log, 2026-12-07.
  assert.equal(studioOf(`2026-12-07T14:32:27.381176Z  WARN StudioMCP::ws_server::server: Bound studio ${id} disconnected for proxy 41626a0f-5362-4d0c-bfac-8056fe3e29c9`), id);
  assert.equal(studioOf(`2026-12-07T14:32:27.380Z ERROR StudioMCP::ws_server::server: WebSocket error from studio ${id}: IO error: An existing connection was forcibly closed by the remote host. (os error 10054)`), id);
  assert.equal(studioOf(`2026-12-07T14:20:01.1Z  WARN studio_mcp_proxy::ws_server::server: WebSocket error from studio ${id}: WebSocket protocol error: Connection reset without closing handshake`), id);
  assert.equal(studioOf(`WARN studio_mcp_proxy::ws_server::server: Proxy 41626a0f-5362-4d0c-bfac-8056fe3e29c9 targeted studio ${id} which is not connected`), null);
  assert.equal(studioOf(`WARN studio_mcp_proxy::ws_server::server: No proxy found waiting for response init-tools-${id}-41626a0f-5362-4d0c-bfac-8056fe3e29c9`), null);
});

test('HEALTH_NO_PLACE_PROBLEM_FOR_COPIES: list_roblox_studios never tells agents to publish a test copy; a user window still gets its place problem', async () => {
  const mac = fakeBackend('agent', [{ id: 'copy', name: 'jungle-base-20261207-142200.v3.rbxl' }, { id: 'mine', name: 'Untitled' }]);
  const s = studiosOn([mac], { testCopyOf: (/** @type {string} */ id) => (id === 'agent:copy' ? { purpose: 'Limb-detach soak', project: 'Jungle Base', placeId: '777' } : null) });
  const rows = (await s.list()).studios;
  const by = Object.fromEntries(rows.map((/** @type {*} */ r) => [r.target_studio_id, r]));
  assert.equal(by['agent:copy'].testCopy, true);
  assert.equal('placeProblem' in by['agent:copy'], false, JSON.stringify(by['agent:copy']));
  assert.ok(by['agent:mine'].placeProblem, 'a window of its own still says why its place is unknown');
});
