// Close and the gateway's own restart ask one question of a recorded pid (processMatch.js isLaunchedProcess): is it
// still the Studio launched there? Before, the restart skipped the "OS gave the number to a younger process" check.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isLaunchedProcess } from '../src/features/launch/processMatch.js';
import { STUDIO_LAUNCH_PID_REUSE_SLACK_MS } from '../src/constants/launches.js';

const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const now = 1_000_000_000;
const launchedAt = now - 600_000; // ten minutes ago

test('the process launched then, showing that place, is the one', () => {
  assert.equal(isLaunchedProcess({ pid: 7, age: 600, placeId: 8, file: null }, { launchedAt, place: { place_id: 8 } }, now, same), true);
  assert.equal(isLaunchedProcess({ pid: 7, age: null, placeId: null, file: null }, { launchedAt, place: { place_id: 8 } }, now, same), true, 'no age, no place: not ruled out');
});

test('a process younger than the launch got the number from the OS: not the one', () => {
  const young = (600_000 - STUDIO_LAUNCH_PID_REUSE_SLACK_MS) / 1000 - 5;
  assert.equal(isLaunchedProcess({ pid: 7, age: young, placeId: 8, file: null }, { launchedAt, place: { place_id: 8 } }, now, same), false);
});

test('a process showing another place or file is not the one', () => {
  assert.equal(isLaunchedProcess({ pid: 7, age: 600, placeId: 9, file: null }, { launchedAt, place: { place_id: 8 } }, now, same), false);
  assert.equal(isLaunchedProcess({ pid: 7, age: 600, placeId: null, file: 'C:/b.rbxl' }, { launchedAt, place: { file: 'C:/a.rbxl' } }, now, same), false);
  assert.equal(isLaunchedProcess({ pid: 7, age: 600, placeId: null, file: 'C:/A.rbxl' }, { launchedAt, place: { file: 'c:/a.rbxl' } }, now, same), true);
});
