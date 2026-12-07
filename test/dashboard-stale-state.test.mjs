// What Devices and gateway_status say must still be true (the user, 2026-12-07: "Can you find all these types of weird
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
import { HEALTH_QUARANTINE_RECHECK_MS } from '../src/constants/health.js';
import { mockMachine, startGateway } from './helpers.mjs';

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

function studiosOn(/** @type {*[]} */ backends) {
  const rules = createRegistry();
  rules.useValues({ global: {}, machines: {} });
  const activity = new Activity(rules);
  const router = new Router({ rules, activity, backends, mode: 'full' });
  const clock = fakeClock();
  const feature = createFeature({ rules, activity, router, machines: router.backends, deps: { clock } });
  const list = async () => JSON.parse((await feature.tools[0].handler({})).content[0].text);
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

test("HEALTH_STATUS_COPY_NOT_ANSWERING_QUIET: a test copy that stops answering is grey with no health problem; the user's own window stays red", () => {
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
