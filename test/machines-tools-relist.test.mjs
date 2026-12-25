// A machine whose Studio MCP lists no tools when the gateway connects (no Studio has connected to it yet, as right
// after a gateway restart) gets them once Studio MCP says its tools changed (tools/list_changed), without a
// reconnect (MACHINES_EMPTY_TOOLS_RELIST_MS). Mock Studio MCP only: never a real Studio or machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { Backend } from '../src/machines/backend.js';
import { MOCK, waitFor } from './helpers.mjs';

test('MACHINES_EMPTY_TOOLS_RELIST_MS: a link that came up with 0 tools reads them when Studio MCP says they changed; Activity says so (home, 2026-12-07)', async (t) => {
  const rules = createRegistry();
  const activity = new Activity(rules);
  const b = new Backend({ id: 'home', label: 'home', enabled: true, transport: { kind: 'local', command: process.execPath, args: [MOCK], env: { MOCK_NAME: 'home', MOCK_TOOLS_AFTER_MS: '400' } } },
    { rules, activity, studioMcp: null });
  t.after(() => b.stop());
  assert.equal(await b.connect(), true);
  assert.equal(b.state, 'connected');
  assert.equal(b.tools.length, 0, 'Studio MCP had no Studio yet');
  await waitFor(() => b.tools.length > 0, 10000, 'the tool list after tools/list_changed');
  assert.ok(b.tools.some((tool) => tool.name === 'execute_luau'));
  assert.equal(b.summary().toolCount ?? b.summary().tools, b.tools.length);
  assert.ok(activity.list().some((e) => /^tool list now \d+ tools \(was 0\): Studio MCP said its tools changed$/.test(e.message ?? '')));
});

test('MACHINES_EMPTY_TOOLS_RELIST_MS: a Studio MCP that never says its tools changed is asked again until it has some', async (t) => {
  const rules = createRegistry();
  const activity = new Activity(rules);
  const b = new Backend({ id: 'home', label: 'home', enabled: true, transport: { kind: 'local', command: process.execPath, args: [MOCK], env: { MOCK_NAME: 'home', MOCK_TOOLS_AFTER_MS: '400', MOCK_LIST_CHANGED_SILENT: '1' } } },
    { rules, activity, studioMcp: null });
  t.after(() => b.stop());
  assert.equal(await b.connect(), true);
  assert.equal(b.tools.length, 0);
  await waitFor(() => b.tools.length > 0, 30000, 'the tool list after asking again');
  assert.ok(activity.list().some((e) => /^tool list now \d+ tools \(was 0\): it had none at connect$/.test(e.message ?? '')));
});

test('listToolsIfEmpty: a test copy that just connected reads the list at once, without waiting for the next ask (edu, 2026-12-25)', async (t) => {
  const rules = createRegistry();
  const activity = new Activity(rules);
  const b = new Backend({ id: 'home', label: 'home', enabled: true, transport: { kind: 'local', command: process.execPath, args: [MOCK], env: { MOCK_NAME: 'home', MOCK_TOOLS_AFTER_MS: '400', MOCK_LIST_CHANGED_SILENT: '1' } } },
    { rules, activity, studioMcp: null });
  t.after(() => b.stop());
  assert.equal(await b.listToolsIfEmpty(), false, 'no link yet');
  assert.equal(await b.connect(), true);
  assert.equal(b.tools.length, 0);
  await new Promise((resolve) => { setTimeout(resolve, 600); });
  assert.equal(await b.listToolsIfEmpty(), true);
  assert.ok(b.tools.some((tool) => tool.name === 'execute_luau'));
});

test('MACHINES_LINK_DOWN_WORDS: a down link says a few words on why ("Timed out"); a connected one says nothing', () => {
  const rules = createRegistry();
  const local = new Backend({ id: 'edu', label: 'edu', enabled: true, transport: { kind: 'local', command: 'StudioMCP', args: [] } }, { rules, activity: new Activity(rules), studioMcp: null });
  local.state = 'down';
  local.lastError = 'MCP error -32000: Connection closed';
  local.lastStderr = 'connect ETIMEDOUT: Connection timed out';
  assert.equal(local.downReason(), 'Timed out', 'the process\'s own line wins over the generic close');
  local.lastStderr = null;
  assert.equal(local.downReason(), 'Connection closed');
  local.lastError = 'something new';
  assert.equal(local.downReason(), null, 'nothing known: no reason shown');
  const app = new Backend({ id: 'lap', label: 'lap', enabled: true, transport: { kind: 'device' } }, { rules, activity: new Activity(rules), studioMcp: null });
  app.state = 'down';
  app.lastError = 'Request timed out';
  assert.equal(app.downReason(), 'Timed out');
  app.state = 'connected';
  assert.equal(app.downReason(), null);
});
