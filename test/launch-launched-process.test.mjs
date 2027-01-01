// Close and the gateway's own restart ask one question of a recorded pid (processMatch.js isLaunchedProcess): is it
// still the Studio launched there? Before, the restart skipped the "OS gave the number to a younger process" check.
import test from 'node:test';
import assert from 'node:assert/strict';
import { launchedProcess } from '../src/features/launch/processMatch.js';
import { STUDIO_LAUNCH_PID_REUSE_SLACK_MS } from '../src/constants/launches.js';

const now = 1_000_000_000;
const launchedAt = now - 600_000; // ten minutes ago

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
