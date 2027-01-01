// STUDIO_LAUNCH_RESUME_AFTER_RESTART: a launch the previous gateway process
// left unfinished (a restart while a window was still starting) is watched by
// the next process once its machine is ready, so the window is adopted when
// it connects, and a test copy that never connects is closed. Fake world only:
// no processes, no Studio, virtual time.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createFakeWorld } from '../src/machines/placeHostFake.js';
import { createFeature as createLaunch } from '../src/features/launch/index.js';
import { STUDIO_LAUNCH_CONNECT_TIMEOUT_MS } from '../src/constants/launches.js';

async function setup(plan) {
  const w = await createFakeWorld({ plan });
  w.router.mode = 'full';
  const make = () => createLaunch({ ...w, now: w.clock.now, deps: { placeHost: w.placeHost, studios: w.studios, sleep: w.clock.sleep, findUniverse: async (id) => id * 10 } });
  return { ...w, make };
}

/** Opens a test copy on agent and stops the launcher while the window is still starting, as a deploy does. */
async function startThenRestart(s) {
  const copy = `${s.hosts.get('agent').placesDir}/harbor-20261205-094733.v3.rbxl`;
  s.hosts.get('agent').files.set(copy, Buffer.from('x'));
  const first = s.make();
  const r = await first.launcher.open({ machine: 'agent', file: copy, wait_seconds: 0 }, { testCopy: true });
  assert.equal(r.status, 'starting', r.message);
  first.launcher.drain();
  first.stop();
  return { copy, next: s.make() };
}

test('opening and draining a launcher preserves an unreadable launch history', async () => {
  const s = await setup({ connectAfterMs: 60_000 });
  const file = path.join(s.dataDir, 'launches.json');
  fs.writeFileSync(file, '{broken');
  const { next } = await startThenRestart(s);
  next.stop();
  assert.equal(fs.readFileSync(file, 'utf8'), '{broken');
  assert.ok(s.activity.list().some((e) => e.message?.includes(file)));
});

test('a window still starting at a restart is adopted by the next process when it connects', async () => {
  const s = await setup({ connectAfterMs: 60_000 });
  const { copy, next } = await startThenRestart(s);
  await s.clock.sleep(90_000);
  const listed = (await s.studios.listOn('agent'))[0];
  assert.ok(listed, 'the window connected while nobody watched it');
  assert.equal(next.launcher.openedAs(listed.target_studio_id), null, 'unidentified until it is picked up');

  assert.deepEqual(next.launcher.resumeLeftover((m) => m === 'agent').length, 1);
  assert.deepEqual(next.launcher.resumeLeftover(), [], 'picked up once');
  await s.clock.sleep(10_000);
  const opened = next.launcher.openedAs(listed.target_studio_id);
  assert.equal(opened?.outcome, 'connected');
  assert.equal(opened?.testCopy, true);
  assert.equal(next.launcher.stateOf('agent', copy)?.outcome, 'connected');
});

test('a test copy that never connects after the restart is closed and its file deleted', async () => {
  const s = await setup({ connectAfterMs: null });
  const { copy, next } = await startThenRestart(s);
  assert.equal(s.hosts.get('agent').processes.size, 1);
  assert.deepEqual(next.launcher.resumeLeftover((m) => m !== 'agent'), [], 'not before its machine is ready');
  assert.equal(next.launcher.resumeLeftover().length, 1);
  await s.clock.sleep(STUDIO_LAUNCH_CONNECT_TIMEOUT_MS + 10_000);
  assert.equal(s.hosts.get('agent').processes.size, 0, 'the abandoned copy is closed');
  assert.equal(s.hosts.get('agent').files.has(copy), false, 'and its file deleted');
  assert.ok(s.decisions().some((d) => d.constant === 'testCopies.TEST_COPIES_CLOSE_ABANDONED'));
  assert.notEqual(next.launcher.stateOf('agent', copy)?.outcome, 'starting', 'its slot is no longer held');
});

test('a caller coming back after the restart is answered from the adopted watch, with no second launch', async () => {
  const s = await setup({ connectAfterMs: 60_000 });
  const { copy, next } = await startThenRestart(s);
  next.launcher.resumeLeftover();
  const r = await next.launcher.open({ machine: 'agent', file: copy, wait_seconds: 120 }, { testCopy: true });
  assert.equal(r.status, 'connected', r.message);
  assert.equal(s.hosts.get('agent').launches.length, 1, 'never launched twice');
});
