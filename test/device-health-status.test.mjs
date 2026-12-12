// Devices health status (Alex, 2026-12-06: "Add status in device for not having the right plugin / mcp disconnected /
// relay protocol misconfigured"): one health field per window and machine, with its fix, logged when it starts and clears.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDeviceHealth, machineProblems, machineShown, windowNote, windowProblems } from '../src/features/deviceHealth/index.js';
import { HEALTH_STATUS_CHECK_EVERY_MS, HEALTH_STATUS_WINDOW_NOT_ANSWERING_TEXT } from '../src/constants/health.js';
import { DEVICES_PROTOCOL_VERSION } from '../src/constants/devices.js';

const OLD = { reason: 'oldPlugin', text: 'This window runs an old plugin. Restart it to sync.' };
const INLINE = { mode: 'inline', reason: 'HttpService is disabled', cause: 'http-off', fix: 'Turn on Game Settings > Security > Allow HTTP Requests for this place.' };

test('a window: MCP not answering, then an old plugin, worst first, each with its fix; a relay that fell back is no problem', () => {
  assert.deepEqual(windowProblems({ id: 'win:a', machine: 'win', notAnswering: false }), []);
  const all = windowProblems({ id: 'win:a', machine: 'win', notAnswering: true, pluginProblem: OLD, relay: INLINE });
  assert.deepEqual(all.map((p) => [p.reason, p.fix]), [['mcpDisconnected', 'restart'], ['pluginOld', 'restart']]);
  assert.equal(all[0].text, HEALTH_STATUS_WINDOW_NOT_ANSWERING_TEXT);
  assert.equal(all[1].text, OLD.text);
  assert.deepEqual(windowProblems({ id: 'win:a', machine: 'win', notAnswering: false, relay: INLINE }), [], 'copies still work over the inline path (HEALTH_STATUS_RELAY_INLINE_IS_NOTE)');
  assert.deepEqual(windowNote({ id: 'win:a', machine: 'win', notAnswering: false, relay: INLINE }), { key: 'relaySlow', text: INLINE.fix, cause: 'http-off' }, 'a grey note naming the setting that makes copies fast');
  assert.equal(windowNote({ id: 'win:a', machine: 'win', notAnswering: false, relay: { mode: 'http' } }), null, 'a relay over HTTP is fine');
});

test('a relay that fell back (the user 2026-12-12: "Update the app · 41 min" on a window whose allow list missed the relay): no health, no Activity line, only its note', () => {
  const events = [];
  const allow = { mode: 'inline', reason: 'Inline mode', cause: 'allowlist', fix: 'In this Studio, add 127.0.0.1:4750 under Assistant Settings > MCP Permissions > Connect to the internet.' };
  let windows = [{ id: 'igloo:a', machine: 'igloo', notAnswering: false, relay: allow }];
  const h = createDeviceHealth({ activity: { event: (e) => events.push(e) }, windows: () => windows, machines: () => [] });
  h.refresh();
  assert.equal(h.windowOf('igloo:a'), null, 'no red health, no "needs you"');
  assert.deepEqual(h.noteOf('igloo:a'), { key: 'relaySlow', text: allow.fix, cause: 'allowlist' });
  assert.deepEqual(events, [], 'nothing logged by the health status (the transfer feature logs mode changes itself)');
  windows = [];
  h.refresh();
  assert.equal(h.noteOf('igloo:a'), null, 'a closed window drops its note');
});

test('a machine: an app on another device protocol (why it is down), down, MCP off, copies not connecting; a machine turned off has none', () => {
  const m = { id: 'agent', label: "Alex's Mac", enabled: true, connected: false, protocol: { theirs: '0' }, mcpOff: { text: 'agent: Studio’s MCP server is off for X.' }, copies: { text: "agent: test copies aren't connecting", cause: "Studio's MCP server is off" } };
  const all = machineProblems(m);
  assert.deepEqual(all.map((p) => [p.reason, p.fix]), [['appTooOld', 'updateApp'], ['mcpDisconnected', null], ['mcpOff', 'turnOnMcp'], ['copiesNotConnecting', 'activity']]);
  assert.equal(all[0].text, `This app speaks device protocol 0; the hub speaks ${DEVICES_PROTOCOL_VERSION}. Update the app.`);
  assert.equal(all[1].text, "Alex's Mac isn't connected to the gateway.");
  assert.equal(all[3].text, "agent: test copies aren't connecting");
  assert.equal(all[3].cause, "Studio's MCP server is off");
  assert.deepEqual(machineShown(m, all).map((p) => p.reason), ['appTooOld', 'mcpDisconnected'], 'while down only the link and the app (HEALTH_STATUS_DOWN_SHOWS_ONLY_LINK)');
  assert.deepEqual(machineProblems({ ...m, signedOut: { since: null } }).map((p) => p.reason).includes('signedOut'), false, 'a sign-out read before the drop is not shown');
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

test('one problems list per machine: signed out, MCP off, copies, worst first, each with its own since, cause and fix', () => {
  const t = Date.parse('2026-12-07T10:00:00Z');
  const events = [];
  let machine = {
    id: 'agent', label: 'Mac', enabled: true, connected: true,
    signedOut: { since: Date.parse('2026-12-07T09:00:00Z') },
    mcpOff: { text: 'Mac: MCP off', cause: 'no account signed in', since: Date.parse('2026-12-07T09:30:00Z') },
    copies: { text: "Mac: test copies aren't connecting", cause: "Studio's MCP server is off", since: '2026-12-07T09:45:00.000Z' },
  };
  const h = createDeviceHealth({ activity: { event: (e) => events.push(e) }, now: () => t, windows: () => [], machines: () => [machine] });
  h.refresh();
  assert.deepEqual(h.problemsOf('agent'), [
    { key: 'signedOut', since: '2026-12-07T09:00:00.000Z', text: 'Studio on Mac is signed out: launches there wait until someone signs in.', cause: null, fix: 'recheckSignIn' },
    { key: 'mcpOff', since: '2026-12-07T09:30:00.000Z', text: 'Mac: MCP off', cause: 'no account signed in', fix: 'turnOnMcp' },
    { key: 'copiesNotConnecting', since: '2026-12-07T09:45:00.000Z', text: "Mac: test copies aren't connecting", cause: "Studio's MCP server is off", fix: 'activity' },
  ]);
  assert.deepEqual(h.machineOf('agent'), { reason: 'signedOut', text: 'Studio on Mac is signed out: launches there wait until someone signs in.', fix: 'recheckSignIn', since: '2026-12-07T09:00:00.000Z', also: ['mcpOff', 'copiesNotConnecting'] });
  // The sign-in watch logs sign-outs itself; health logs the others, with their cause.
  assert.deepEqual(events.map((e) => e.message), ['Mac: MCP off: no account signed in', "Mac: test copies aren't connecting: Studio's MCP server is off"]);

  // The link drops: only the link's own problem is shown, and nothing is logged as cleared.
  machine = { ...machine, connected: false };
  h.refresh();
  assert.deepEqual(h.problemsOf('agent').map((p) => [p.key, p.fix]), [['mcpDisconnected', null]]);
  assert.equal(h.problemsOf('agent')[0].since, '2026-12-07T10:00:00.000Z', 'when health first saw it');
  assert.deepEqual(events.slice(2).map((e) => e.message), ["Mac isn't connected to the gateway."]);

  // Back, fine: an empty list; signed out clears without a health line.
  machine = { id: 'agent', label: 'Mac', enabled: true, connected: true };
  h.refresh();
  assert.deepEqual(h.problemsOf('agent'), []);
  assert.deepEqual(events.slice(3).map((e) => e.message).sort(), ['Mac: MCP disconnected cleared', "Mac: Studio's MCP server off cleared", 'Mac: test copies not connecting cleared']);
  assert.deepEqual(h.problemsOf('nobody'), [], 'an unknown machine has none');
});

test('ensureFresh works health out only when the last result is missing, older than the timer interval, or marked stale', () => {
  let t = Date.parse('2026-12-08T10:00:00Z');
  let reads = 0;
  const h = createDeviceHealth({ activity: { event: () => {} }, now: () => t, windows: () => [], machines: () => { reads += 1; return []; } });
  assert.equal(h.ensureFresh(), true, 'nothing worked out yet');
  assert.equal(h.ensureFresh(), false, 'a second read in a row uses it');
  assert.equal(reads, 1);
  t += HEALTH_STATUS_CHECK_EVERY_MS - 1;
  assert.equal(h.ensureFresh(), false, 'still within the interval');
  t += 1;
  assert.equal(h.ensureFresh(), true, 'as old as the interval: worked out again');
  h.refresh(); // the timer's own pass
  assert.equal(h.ensureFresh(), false, "the timer's result counts");
  h.markStale();
  assert.equal(h.ensureFresh(), true, 'marked stale (a dashboard action)');
  assert.equal(reads, 4);
});
