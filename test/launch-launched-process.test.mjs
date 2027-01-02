// Close and the gateway's own restart ask one question of a recorded pid (processMatch.js isLaunchedProcess): is it
// still the Studio launched there? Before, the restart skipped the "OS gave the number to a younger process" check.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { claimsProcess, isLaunchedProcess, launchedProcess } from '../src/features/launch/processMatch.js';
import { resolveStudios } from '../src/features/studios/identity.js';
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

// One matcher for "which process is this Studio" (processMatch.js): close_studio's rules everywhere a launch's pid is
// trusted (the launcher's own closes and never-open-twice, restart, test copies, the window panel, screenshots).
test('launchedProcess: the recorded pid while it is still the launch, else null', () => {
  const launch = { pid: 7, launchedAt, place: { file: 'C:/x/copy.v3.rbxl' } };
  const old = { pid: 7, age: 600, placeId: null, file: 'C:/X/COPY.v3.rbxl' };
  assert.equal(launchedProcess([old], launch, now), old);
  assert.equal(launchedProcess([old], { ...launch, pid: null }, now), null, 'no pid recorded: nothing');
  assert.equal(launchedProcess([old], null, now), null);
  assert.equal(launchedProcess([{ ...old, pid: 8 }], launch, now), null, 'that pid is not listed');
  const young = (600_000 - STUDIO_LAUNCH_PID_REUSE_SLACK_MS) / 1000 - 5;
  assert.equal(launchedProcess([{ ...old, age: young }], launch, now), null, 'the OS gave the number to a younger process');
  assert.equal(launchedProcess([{ ...old, file: 'C:/x/other.rbxl' }], launch, now), null, 'it shows another file');
  const youngOld = { ...old, age: young };
  assert.equal(launchedProcess([youngOld], launch, Number.NaN), youngOld, 'no list time: the age is not judged');
});

test("launchedProcess holdsFile: a test copy's process must still name its file, not merely no other", () => {
  const launch = { pid: 7, launchedAt, place: { file: 'C:/x/copy.v3.rbxl' } };
  const blank = { pid: 7, age: 600, placeId: null, file: null };
  assert.equal(launchedProcess([blank], launch, now), blank, 'shows nothing: not ruled out');
  assert.equal(launchedProcess([blank], launch, now, { holdsFile: true }), null);
  const place = { pid: 7, launchedAt, place: { place_id: 8 } };
  assert.equal(launchedProcess([blank], place, now, { holdsFile: true }), blank, 'a place launch has no file to hold');
});

test('claimsProcess: an Edit window never claims a multi-client server or client process showing the same place', () => {
  const server = { pid: 2, age: 5, placeId: 8, file: null, commandLine: 'RobloxStudioBeta.exe -task StartServer -placeId 8' };
  const client = { pid: 3, age: 5, placeId: 8, file: null, commandLine: 'RobloxStudioBeta.exe -task StartClient -instanceId StudioPlayer_0' };
  const edit = { pid: 1, age: 500, placeId: 8, file: null, commandLine: 'RobloxStudioBeta.exe -task EditPlace -placeId 8' };
  assert.equal(claimsProcess({ placeId: 8 }, edit), true);
  assert.equal(claimsProcess({ placeId: 8 }, server), false);
  assert.equal(claimsProcess({ placeId: 8 }, client), false);
  assert.equal(claimsProcess({ placeId: 8, playSessionRole: 'server' }, server), true);
});

test("the window panel pins a launch's pid only while it is still that launch (resolveStudios listedAt)", () => {
  const young = (600_000 - STUDIO_LAUNCH_PID_REUSE_SLACK_MS) / 1000 - 5;
  const file = '/Users/tester/.rag/places/harbor-20261205-100000.v3.rbxl';
  const studios = [{ target_studio_id: 'mac:copy', listedName: 'harbor-20261205-100000.v3.rbxl', testCopy: { pid: 500, launchedAt, file } }];
  const reused = { pid: 500, age: young, placeId: 9, file: null };
  const copy = { pid: 501, age: 600, placeId: null, file };
  assert.equal(resolveStudios(studios, [reused, copy], { listedAt: now }).get('mac:copy').process?.pid, 501, 'a reused pid is passed over for the process holding the copy');
  assert.notEqual(resolveStudios(studios, [reused], { listedAt: now }).get('mac:copy').process?.pid, 500, 'never pinned to another window that took the number');
  assert.equal(resolveStudios(studios, [{ ...reused, age: 600, placeId: null }], { listedAt: now }).get('mac:copy').process?.pid, 500, 'its own process (as old as the launch) is pinned');
});
