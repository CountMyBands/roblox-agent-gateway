// A local Windows machine follows Studio updates (MACHINES_FOLLOW_STUDIO_UPDATES):
// a command naming an old Roblox\Versions\version-* folder is swapped at every
// (re)connect for the current Studio's StudioMCP.exe. The registry is only
// ever read through a fake runner and the folders through a fake fs.
import test from 'node:test';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { Backend } from '../src/machines/backend.js';
import { MOCK } from './helpers.mjs';

const VERSIONS = 'C:\\Users\\someone\\AppData\\Local\\Roblox\\Versions';
const OLD = `${VERSIONS}\\version-old\\StudioMCP.exe`;

test('a local machine runs the current Studio at every connect; Activity records each change once', async (t) => {
  const rules = createRegistry();
  const activity = new Activity(rules);
  // The configured command names an old version folder; the resolver answers
  // the node running the mock Studio MCP server, standing in for the current StudioMCP.exe.
  let current = process.execPath;
  /** @type {string[]} */
  const asked = [];
  const studioMcp = async (/** @type {string} */ command) => { asked.push(command); return command === current ? { command, changed: false } : { command: current, changed: true, from: command }; };
  const machine = { id: 'win', transport: { kind: /** @type {const} */ ('local'), command: OLD, args: [MOCK], env: { MOCK_NAME: 'win' } } };
  const b = new Backend(machine, { rules, activity, studioMcp });
  t.after(() => b.stop({ disabled: true }));
  assert.equal(await b.connect(), true, b.lastError ?? '');
  assert.ok(b.tools.length > 0);
  const followed = () => activity.list().filter((e) => e.kind === 'decision' && e.constant === 'machines.MACHINES_FOLLOW_STUDIO_UPDATES');
  assert.equal(followed().length, 1);
  assert.equal(followed()[0].machine, 'win');
  assert.match(followed()[0].summary, /current Studio's MCP server/);
  assert.equal(followed()[0].detail.configured, OLD);

  // A reconnect that finds the same Studio logs nothing new.
  assert.equal(await b.restart('test'), true);
  assert.equal(followed().length, 1);
  assert.deepEqual(asked, [OLD, OLD]);

  // Studio updates again: one more entry.
  // Studio updates again (the same node under another spelling of its path): one more entry.
  current = `${path.dirname(process.execPath)}${path.sep}.${path.sep}${path.basename(process.execPath)}`;
  assert.equal(await b.restart('test'), true);
  assert.equal(followed().length, 2);
  assert.equal(followed()[1].detail.command, current);
});
