// Devices health status (the user, 2026-12-06: "Add status in device for not having the right plugin / mcp disconnected /
// relay protocol misconfigured"): one health field per window and machine, with its fix, logged when it starts and clears.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDeviceHealth, machineProblems, windowProblems } from '../src/features/deviceHealth/index.js';
import { HEALTH_STATUS_WINDOW_NOT_ANSWERING_TEXT } from '../src/constants/health.js';
import { DEVICES_PROTOCOL_VERSION } from '../src/constants/devices.js';

const OLD = { reason: 'oldPlugin', text: 'This window runs an old plugin. Restart it to sync.' };
const INLINE = { mode: 'inline', reason: 'HttpService is disabled', cause: 'http-off', fix: 'Turn on Game Settings > Security > Allow HTTP Requests for this place.' };

test('a window: MCP not answering, then an old plugin, then a relay that fell back, worst first, each with its fix', () => {
  assert.deepEqual(windowProblems({ id: 'win:a', machine: 'win', notAnswering: false }), []);
  const all = windowProblems({ id: 'win:a', machine: 'win', notAnswering: true, pluginProblem: OLD, relay: INLINE });
  assert.deepEqual(all.map((p) => [p.reason, p.fix]), [['mcpDisconnected', 'restart'], ['pluginOld', 'restart'], ['relayMisconfigured', null]]);
  assert.equal(all[0].text, HEALTH_STATUS_WINDOW_NOT_ANSWERING_TEXT);
  assert.equal(all[1].text, OLD.text);
  assert.equal(all[2].text, INLINE.fix, 'the relay check names the setting that fixes it');
  assert.deepEqual(windowProblems({ id: 'win:a', machine: 'win', notAnswering: false, relay: { mode: 'http' } }), [], 'a relay over HTTP is fine');
});

test('a machine: down, an app on another device protocol, MCP off, copies not connecting; a machine turned off has none', () => {
  const m = { id: 'agent', label: "the user's Mac", enabled: true, connected: false, protocol: { theirs: '0' }, mcpOff: { text: 'agent: Studio’s MCP server is off for X.' }, copies: { text: "agent: test copies aren't connecting", cause: "Studio's MCP server is off" } };
  const all = machineProblems(m);
  assert.deepEqual(all.map((p) => [p.reason, p.fix]), [['mcpDisconnected', null], ['relayMisconfigured', 'updateApp'], ['mcpOff', 'turnOnMcp'], ['copiesNotConnecting', null]]);
  assert.equal(all[0].text, "the user's Mac isn't connected to the gateway.");
  assert.equal(all[1].text, `This app speaks device protocol 0; the hub speaks ${DEVICES_PROTOCOL_VERSION}. Update the app.`);
  assert.equal(all[3].text, "agent: test copies aren't connecting: Studio's MCP server is off");
  assert.deepEqual(machineProblems({ ...m, enabled: false }), []);
  assert.deepEqual(machineProblems({ id: 'win', label: 'win', enabled: true, connected: true }), []);
});

test('each problem is logged once when it starts and once when it clears; a closed window is forgotten quietly', () => {
  let t = Date.parse('2026-12-06T01:00:00Z');
  const events = [];
  const activity = { event: (e) => events.push(e) };
  let window = { id: 'win:a', machine: 'win', notAnswering: false, pluginProblem: OLD };
  let windows = [window];
  let machine = { id: 'agent', label: 'Mac', enabled: true, connected: true, mcpOff: { text: 'Mac: MCP off' } };
  const h = createDeviceHealth({ activity, now: () => t, windows: () => windows, machines: () => [machine] });

  h.refresh();
  assert.deepEqual(h.windowOf('win:a'), { reason: 'pluginOld', text: OLD.text, fix: 'restart', since: '2026-12-06T01:00:00.000Z', also: [] });
  assert.deepEqual(h.machineOf('agent'), { reason: 'mcpOff', text: 'Mac: MCP off', fix: 'turnOnMcp', since: '2026-12-06T01:00:00.000Z', also: [] });
  assert.deepEqual(events.map((e) => [e.type, e.message]), [['health', 'Mac: MCP off'], ['health', `win:a: ${OLD.text}`]]);
  assert.equal(events[1].studio, 'win:a');

  t += 60_000;
  h.refresh();
  assert.equal(events.length, 2, 'nothing new is logged while it holds');
  assert.equal(h.windowOf('win:a').since, '2026-12-06T01:00:00.000Z', 'since stays when it started');

  // The window stops answering too: the worse problem leads, the old plugin stays under also.
  window = { ...window, notAnswering: true };
  windows = [window];
  h.refresh();
  assert.deepEqual([h.windowOf('win:a').reason, h.windowOf('win:a').fix, h.windowOf('win:a').also], ['mcpDisconnected', 'restart', ['pluginOld']]);
  assert.equal(events.at(-1).message, `win:a: ${HEALTH_STATUS_WINDOW_NOT_ANSWERING_TEXT}`);

  // Fixed: each clears with one line.
  windows = [{ id: 'win:a', machine: 'win', notAnswering: false }];
  machine = { ...machine, mcpOff: null };
  h.refresh();
  assert.equal(h.windowOf('win:a'), null);
  assert.equal(h.machineOf('agent'), null);
  assert.deepEqual(events.slice(-3).map((e) => e.message).sort(), ["Mac: Studio's MCP server off cleared", 'win:a: MCP disconnected cleared', 'win:a: old plugin cleared']);

  // A window that closes with a problem leaves without a "cleared" line.
  windows = [{ id: 'win:b', machine: 'win', notAnswering: true }];
  h.refresh();
  const before = events.length;
  windows = [];
  h.refresh();
  assert.equal(events.length, before);
  assert.equal(h.windowOf('win:b'), null);
});
