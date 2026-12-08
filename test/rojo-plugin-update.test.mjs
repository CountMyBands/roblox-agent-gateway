// Keeping every machine's Studio plugin current (features/rojo/pluginUpdates.js,
// ROJO_GATEWAY_PLUGIN_AUTO_UPDATE; Alex 2026-12-04 Q14 b), and the launch
// feature's restart of an idle window the gateway opened (launch/restart.js):
//   - an out-of-date report (older version or build) reinstalls the plugin on
//     that machine once per build, kept across restarts; a Decision each;
//   - a connected machine with no copy at all (after the cut-over: Rojo
//     Multiplex, which never reports) gets exactly one install; a second
//     start installs nothing;
//   - nothing installs while the gateway only watches;
//   - a window still on the old plugin after ROJO_GATEWAY_PLUGIN_RELOAD_WAIT_SECONDS:
//     a gateway window is restarted when idle; the user's own is never, and
//     shows ROJO_GATEWAY_PLUGIN_RESTART_TEXT (plugin answer, Devices);
//   - restart.js never restarts the user's own window, one in Play or one
//     with unsaved changes.
// Fakes only: fake Studios, the fake runner, fake place hosts. No real machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRojoWorld } from '../src/features/rojo/fakes.js';
import { createFakeRunner } from '../src/machines/hosts/fakeRun.js';
import { createFakeWorld } from '../src/machines/placeHostFake.js';
import { createFeature as createLaunch } from '../src/features/launch/index.js';
import { PLUGIN_BUILD, buildId, readBuild } from '../src/features/rojo/plugin/model.js';
import { STUDIO_HOST_RESULT_MARK } from '../src/constants/launches.js';
import {
  ROJO_GATEWAY_PLUGIN_FILE_NAME, ROJO_GATEWAY_PLUGIN_RELOAD_WAIT_SECONDS, ROJO_GATEWAY_PLUGIN_RESTART_CHECK_SECONDS,
  ROJO_GATEWAY_PLUGIN_RESTART_QUIET_SECONDS, ROJO_GATEWAY_PLUGIN_RESTART_TEXT, ROJO_GATEWAY_PLUGIN_UPDATES_FILE, ROJO_GATEWAY_PLUGIN_VERSION,
} from '../src/constants/rojo.js';

const BUILD = buildId(readBuild(PLUGIN_BUILD));
const MARK = STUDIO_HOST_RESULT_MARK;
const fromLines = (input) => Buffer.concat(String(input).split('\n').filter(Boolean).map((l) => Buffer.from(l, 'base64')));

/** A fake runner that answers a Mac's and a Windows machine's plugin install. */
function installRunner() {
  return createFakeRunner((call) => {
    if (call.args.includes('alex@igloo')) return `${MARK}${JSON.stringify({ path: `C:\\Users\\igloo\\AppData\\Local\\Roblox\\Plugins\\${ROJO_GATEWAY_PLUGIN_FILE_NAME}`, size: fromLines(call.input).length, removed: [] })}\n`;
    return `${MARK}true\n`; // the Mac's sh script
  });
}

/** Three machines: the hub (this PC), a Mac and a Windows PC over SSH. @param {*} o */
async function threeMachines(o = {}) {
  const fake = o.fake ?? installRunner();
  const w = await createRojoWorld({
    machines: [{ id: 'win' }, { id: 'agent', remote: true }, { id: 'igloo', remote: true }],
    values: { machines: { agent: { 'machines.os': 'mac' }, igloo: { 'machines.os': 'windows' } } },
    dataDir: o.dataDir, mode: o.mode,
    deps: { run: fake.run, installMissing: true, ...o.deps },
  });
  return { ...w, fake };
}

const decisionsOf = (w, constant) => w.decisions().filter((d) => d.constant === `rojo.${constant}`);
const report = (w, body) => w.feature.api.plugin.report({ pinned: true, placeId: 0, ...body });

test('three machines with no plugin get exactly one install each; a second start installs nothing', async () => {
  const w = await threeMachines();
  await w.feature.updates.tick();
  await w.feature.updates.settle();
  assert.ok(fs.existsSync(path.join(w.dataDir, 'plugins', ROJO_GATEWAY_PLUGIN_FILE_NAME)), "the hub's copy is written");
  assert.equal(w.fake.calls.length, 2, 'one ssh install for the Mac, one for the Windows PC');
  const installs = decisionsOf(w, 'ROJO_GATEWAY_PLUGIN_AUTO_UPDATE');
  assert.deepEqual(installs.map((d) => d.machine).sort(), ['agent', 'igloo', 'win']);
  assert.ok(installs.every((d) => /Installed the gateway's Studio plugin/.test(d.summary)));
  const record = JSON.parse(fs.readFileSync(path.join(w.dataDir, ROJO_GATEWAY_PLUGIN_UPDATES_FILE), 'utf8'));
  assert.deepEqual(Object.keys(record.machines).sort(), ['agent', 'igloo', 'win']);
  assert.ok(Object.values(record.machines).every((r) => r.ok && r.build === BUILD && r.version === ROJO_GATEWAY_PLUGIN_VERSION));

  // More passes install nothing more.
  await w.feature.updates.tick();
  await w.feature.updates.settle();
  assert.equal(w.fake.calls.length, 2);

  // A second start (the same data folder) installs nothing.
  const again = await threeMachines({ dataDir: w.dataDir });
  await again.feature.updates.tick();
  await again.feature.updates.settle();
  assert.equal(again.fake.calls.length, 0);
  assert.equal(decisionsOf(again, 'ROJO_GATEWAY_PLUGIN_AUTO_UPDATE').length, 0);
});

test("a new build after a restart updates each machine once, naming the build on record there, never 'it had none'", async () => {
  const w = await threeMachines();
  await w.feature.updates.tick();
  await w.feature.updates.settle();
  // The gateway restarts on a new plugin build (a deploy that changed the plugin): the record names the last one.
  const file = path.join(w.dataDir, ROJO_GATEWAY_PLUGIN_UPDATES_FILE);
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const m of Object.values(record.machines)) m.build = 'ce031b3aa3aaf0d5';
  fs.writeFileSync(file, JSON.stringify(record));
  const again = await threeMachines({ dataDir: w.dataDir });
  await again.feature.updates.tick();
  await again.feature.updates.settle();
  assert.equal(again.fake.calls.length, 2, 'the Mac and the Windows PC get the new build once');
  const updated = decisionsOf(again, 'ROJO_GATEWAY_PLUGIN_AUTO_UPDATE');
  assert.deepEqual(updated.map((d) => d.machine).sort(), ['agent', 'igloo', 'win']);
  for (const d of updated) {
    assert.doesNotMatch(d.summary, /had none/);
    assert.equal(d.summary, `Updated the Studio plugin on '${d.machine}' to this gateway's new build (its last install was version ${ROJO_GATEWAY_PLUGIN_VERSION}, build ce031b3aa3aaf0d5; now ${ROJO_GATEWAY_PLUGIN_VERSION}, build ${BUILD})`);
    assert.equal(d.detail.fromBuild, 'ce031b3aa3aaf0d5');
  }
  // And a restart on the same build installs nothing (the record survives).
  const third = await threeMachines({ dataDir: w.dataDir });
  await third.feature.updates.tick();
  await third.feature.updates.settle();
  assert.equal(third.fake.calls.length, 0);
});

test('a failed install is recorded and not tried again for that build (no loop)', async () => {
  const fake = createFakeRunner((call) => (call.args.includes('alex@agent') ? { code: 255, stderr: 'ssh: connect to host agent: Connection refused' } : `${MARK}true\n`));
  const w = await threeMachines({ fake, deps: { run: fake.run, installMissing: true } });
  await w.feature.updates.tick();
  await w.feature.updates.settle();
  const failed = decisionsOf(w, 'ROJO_GATEWAY_PLUGIN_AUTO_UPDATE').find((d) => d.machine === 'agent');
  assert.equal(failed.action, 'skip');
  assert.match(failed.summary, /Could not update the Studio plugin on 'agent'.*Install it from the Projects page/);
  const calls = fake.calls.length;
  await w.feature.updates.tick();
  await w.feature.updates.settle();
  assert.equal(fake.calls.length, calls, 'not retried');
});

test('observe mode: nothing is installed and nothing restarted', async () => {
  const w = await threeMachines({ mode: 'observe' });
  w.studios.add('win:old', { name: 'Old' });
  await w.feature.updates.tick();
  const answer = report(w, { machine: 'win', studioId: 'win:old', pluginVersion: 1 });
  await w.feature.updates.settle();
  assert.equal(answer.update, true);
  assert.equal(answer.restart, undefined, 'no restart line: nothing new is on the machine');
  assert.equal(w.fake.calls.length, 0);
  assert.equal(fs.existsSync(path.join(w.dataDir, 'plugins', ROJO_GATEWAY_PLUGIN_FILE_NAME)), false);
  assert.equal(decisionsOf(w, 'ROJO_GATEWAY_PLUGIN_AUTO_UPDATE').length, 0);
});

test('an out-of-date report reinstalls once; the window that reloads is done, a gateway window is restarted when idle, the user\'s own shows the restart line', async () => {
  const restarts = [];
  let busy = false;
  const w = await createRojoWorld({
    gatewayWindows: ['win:opened'],
    deps: {
      restartWindow: async (id, o) => { restarts.push({ id, idle: o.stillIdle() }); return { ok: true, restarted: true, status: 'starting', target_studio_id: null }; },
      isBusy: () => busy, lastCallAt: () => null,
    },
  });
  w.studios.add('win:mine', { name: 'Hollow Game', placeId: 555 }).add('win:opened', { name: 'Other', placeId: 777 }).add('win:reloads', { name: 'Third', placeId: 888 });
  const old = { machine: 'win', pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION, pluginBuild: '0123456789abcdef' };

  // A current copy is left alone.
  assert.deepEqual(w.feature.updates.outdated({ version: ROJO_GATEWAY_PLUGIN_VERSION, build: BUILD }), false);
  assert.equal(w.feature.updates.outdated({ version: ROJO_GATEWAY_PLUGIN_VERSION, build: '' }), false, 'no build reported: judged by its version');
  assert.equal(w.feature.updates.outdated({ version: ROJO_GATEWAY_PLUGIN_VERSION - 1 }), true);

  const first = report(w, { ...old, studioId: 'win:mine', session: 's1' });
  assert.equal(first.update, true);
  assert.equal(first.restart, undefined, 'not yet: the install is running');
  report(w, { ...old, studioId: 'win:opened', session: 's2' });
  report(w, { ...old, studioId: 'win:reloads', session: 's3' });
  await w.feature.updates.settle();
  const installed = decisionsOf(w, 'ROJO_GATEWAY_PLUGIN_AUTO_UPDATE');
  assert.equal(installed.length, 1, 'one install for the machine, not one per window');
  assert.match(installed[0].summary, /Updated the Studio plugin on 'win'.*build 0123456789abcdef.*build [0-9a-f]{16}/);
  const file = path.join(w.dataDir, 'plugins', ROJO_GATEWAY_PLUGIN_FILE_NAME);
  assert.match(fs.readFileSync(file, 'utf8'), new RegExp(`BUILD = "${BUILD}",`), 'the copy carries its build id');

  // The new copy is there: the old windows are told to restart; Devices tags them.
  const after = report(w, { ...old, studioId: 'win:mine', session: 's1' });
  assert.deepEqual({ update: after.update, restart: after.restart, message: after.message }, { update: true, restart: true, message: ROJO_GATEWAY_PLUGIN_RESTART_TEXT });
  assert.equal(w.feature.api.pluginRestart('win:mine'), true);

  // Studio reloaded the changed file in one window ("Reload plugins on file changed"): it reports the new build.
  const reloaded = report(w, { machine: 'win', studioId: 'win:reloads', session: 's3', pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION, pluginBuild: BUILD });
  assert.equal(reloaded.update, false);
  assert.equal(w.feature.api.pluginRestart('win:reloads'), false);

  // Another report from the old copy installs nothing more.
  report(w, { ...old, studioId: 'win:opened', session: 's2' });
  await w.feature.updates.settle();
  assert.equal(decisionsOf(w, 'ROJO_GATEWAY_PLUGIN_AUTO_UPDATE').length, 1);

  // Before the reload wait: nobody is restarted.
  await w.feature.updates.tick();
  assert.equal(restarts.length, 0);
  // After it: the gateway's window is restarted when idle; a busy one waits.
  w.clock.advance(ROJO_GATEWAY_PLUGIN_RELOAD_WAIT_SECONDS * 1000);
  busy = true;
  await w.feature.updates.tick();
  assert.equal(restarts.length, 0, 'an agent call in flight: not now');
  busy = false;
  w.clock.advance(ROJO_GATEWAY_PLUGIN_RESTART_CHECK_SECONDS * 1000);
  await w.feature.updates.tick();
  assert.deepEqual(restarts, [{ id: 'win:opened', idle: true }]);
  const restarted = decisionsOf(w, 'ROJO_GATEWAY_PLUGIN_RESTART_GATEWAY_WINDOWS').filter((d) => d.action === 'restart');
  assert.deepEqual(restarted.map((d) => d.studio), ['win:opened']);
  // The user's own window is never restarted: one Decision, and its tag stays.
  const left = decisionsOf(w, 'ROJO_GATEWAY_PLUGIN_RESTART_GATEWAY_WINDOWS').filter((d) => d.action === 'skip');
  assert.deepEqual(left.map((d) => d.studio), ['win:mine']);
  assert.match(left[0].summary, /the user opened it/);
  assert.equal(w.feature.api.pluginRestart('win:mine'), true);
  w.clock.advance(ROJO_GATEWAY_PLUGIN_RESTART_CHECK_SECONDS * 1000);
  await w.feature.updates.tick();
  assert.equal(restarts.length, 1, 'restarted once');
  assert.equal(decisionsOf(w, 'ROJO_GATEWAY_PLUGIN_RESTART_GATEWAY_WINDOWS').length, 2, 'no repeated Decisions');
});

test('ROJO_GATEWAY_PLUGIN_SWAP: a plugin with the loader is told to swap the new build in (no restart, no restart line); a failed swap falls back to the restart rules; one from before the loader still restarts', async () => {
  const restarts = [];
  const w = await createRojoWorld({
    gatewayWindows: ['win:opened'],
    deps: {
      restartWindow: async (id) => { restarts.push(id); return { ok: true, restarted: true, status: 'starting', target_studio_id: null }; },
      isBusy: () => false, lastCallAt: () => null,
    },
  });
  w.studios.add('win:mine', { name: 'Hollow Game', placeId: 555 }).add('win:opened', { name: 'Other', placeId: 777 }).add('win:older', { name: 'Third', placeId: 888 });
  const old = { machine: 'win', pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION, pluginBuild: '0123456789abcdef', swap: 1 };

  // Told at once, while the install for the next Studio start still runs.
  const first = report(w, { ...old, studioId: 'win:mine', session: 's1' });
  assert.deepEqual({ update: first.update, swap: first.swap, restart: first.restart }, { update: true, swap: BUILD, restart: undefined });
  report(w, { ...old, studioId: 'win:opened', session: 's2' });
  await w.feature.updates.settle();
  assert.equal(decisionsOf(w, 'ROJO_GATEWAY_PLUGIN_AUTO_UPDATE').length, 1, 'the file on disk is still updated, for the next start');

  // Installed: still a swap, never the restart line; Devices shows no restart.
  const after = report(w, { ...old, studioId: 'win:mine', session: 's1' });
  assert.deepEqual({ swap: after.swap, restart: after.restart, message: after.message }, { swap: BUILD, restart: undefined, message: undefined });
  assert.equal(w.feature.api.pluginRestart('win:mine'), false);
  // A gateway window swapping is never restarted for it.
  w.clock.advance(ROJO_GATEWAY_PLUGIN_RELOAD_WAIT_SECONDS * 1000);
  await w.feature.updates.tick();
  assert.deepEqual(restarts, []);

  // It swapped: the new build reports, nothing more to do.
  const swapped = report(w, { machine: 'win', studioId: 'win:mine', session: 's1', pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION, pluginBuild: BUILD, swap: 1 });
  assert.deepEqual({ update: swapped.update, swap: swapped.swap }, { update: false, swap: undefined });

  // The swap failed in the gateway's window: the restart rules again (an idle gateway window is restarted).
  const failed = report(w, { ...old, studioId: 'win:opened', session: 's2', swapFailed: BUILD });
  assert.deepEqual({ swap: failed.swap, restart: failed.restart, message: failed.message }, { swap: undefined, restart: true, message: ROJO_GATEWAY_PLUGIN_RESTART_TEXT });
  w.clock.advance(ROJO_GATEWAY_PLUGIN_RESTART_CHECK_SECONDS * 1000);
  await w.feature.updates.tick();
  assert.deepEqual(restarts, ['win:opened']);

  // A plugin from before the loader (no swap): the restart line, as before.
  const older = report(w, { machine: 'win', studioId: 'win:older', session: 's3', pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION, pluginBuild: '0123456789abcdef' });
  assert.deepEqual({ swap: older.swap, restart: older.restart }, { swap: undefined, restart: true });
});

test('ROJO_GATEWAY_PLUGIN_SWAP: observe mode never asks a plugin to swap', async () => {
  const w = await createRojoWorld({ mode: 'observe' });
  w.studios.add('win:mine', { name: 'Hollow Game', placeId: 555 });
  const answer = report(w, { machine: 'win', studioId: 'win:mine', session: 's1', pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION, pluginBuild: '0123456789abcdef', swap: 1 });
  assert.equal(answer.update, true);
  assert.equal(answer.swap, undefined);
});

test('after a first install, windows open since before it that never report the new build are old too (Rojo Multiplex)', async () => {
  const restarts = [];
  const w = await threeMachines({
    deps: {
      run: installRunner().run, installMissing: true,
      isGatewayWindow: (id) => id === 'agent:copy',
      restartWindow: async (id) => { restarts.push(id); return { ok: true, restarted: true, status: 'starting' }; },
      lastCallAt: () => null,
    },
  });
  w.studios.add('agent:copy', { name: 'Copy', placeId: 1, testCopy: true }).add('agent:alexs', { name: 'Hollow', placeId: 2 });
  await w.feature.updates.tick();
  await w.feature.updates.settle();
  // A window opened after the install loads the new copy.
  w.clock.advance(1000);
  w.studios.add('agent:new', { name: 'New', placeId: 3 });
  await w.feature.updates.tick();
  w.clock.advance(ROJO_GATEWAY_PLUGIN_RELOAD_WAIT_SECONDS * 1000);
  await w.feature.updates.tick();
  assert.deepEqual(restarts, ['agent:copy'], 'the test copy restarts on its own');
  assert.equal(w.feature.api.pluginRestart('agent:alexs'), true, "Alex's own window shows the restart line");
  assert.equal(w.feature.api.pluginRestart('agent:new'), false);
});

test('a window used in the last ROJO_GATEWAY_PLUGIN_RESTART_QUIET_SECONDS is not restarted yet', async () => {
  const restarts = [];
  let last = null;
  const w = await createRojoWorld({
    gatewayWindows: ['win:opened'],
    deps: { restartWindow: async (id) => { restarts.push(id); return { ok: false, reason: 'unsaved_changes' }; }, lastCallAt: () => last },
  });
  w.studios.add('win:opened', { name: 'Other', placeId: 777 });
  report(w, { machine: 'win', studioId: 'win:opened', pluginVersion: 1 });
  await w.feature.updates.settle();
  w.clock.advance(ROJO_GATEWAY_PLUGIN_RELOAD_WAIT_SECONDS * 1000);
  last = w.clock.now() - 1000;
  await w.feature.updates.tick();
  assert.equal(restarts.length, 0);
  w.clock.advance(ROJO_GATEWAY_PLUGIN_RESTART_QUIET_SECONDS * 1000);
  await w.feature.updates.tick();
  assert.deepEqual(restarts, ['win:opened']);
  // Unsaved changes: left for the user, the tag stays.
  assert.equal(w.feature.api.pluginRestart('win:opened'), true);
  assert.match(decisionsOf(w, 'ROJO_GATEWAY_PLUGIN_RESTART_GATEWAY_WINDOWS')[0].summary, /unsaved changes/);
});

test('a gateway window that holds a Rojo sync is not restarted for a plugin update (ROJO_GATEWAY_PLUGIN_RESTART_SKIPS_SYNCS); once released it is', async () => {
  const restarts = [];
  const w = await createRojoWorld({
    gatewayWindows: ['win:opened'],
    deps: { restartWindow: async (id) => { restarts.push(id); return { ok: true, restarted: true, status: 'starting' }; }, lastCallAt: () => null },
  });
  w.studios.add('win:opened', { name: 'Hollow Game', placeId: 555 });
  const { project } = w.feature.api.add({ projectPath: w.project('harbor', { name: 'Hollow Game', servePlaceIds: [555] }) });
  assert.equal((await w.call('rojo_connect', { target_studio_id: 'win:opened', project: project.id })).isError, false);
  report(w, { machine: 'win', studioId: 'win:opened', pluginVersion: 1 });
  await w.feature.updates.settle();
  w.clock.advance(ROJO_GATEWAY_PLUGIN_RELOAD_WAIT_SECONDS * 1000);
  await w.feature.updates.tick();
  assert.deepEqual(restarts, [], 'the sync would end in the reopened window');
  const [left] = decisionsOf(w, 'ROJO_GATEWAY_PLUGIN_RESTART_GATEWAY_WINDOWS');
  assert.equal(left.action, 'skip');
  assert.match(left.summary, new RegExp(`it holds the Rojo sync of ${project.id}`));
  assert.equal(w.feature.api.pluginRestart('win:opened'), true, 'it shows the restart line');
  assert.deepEqual(w.feature.rojoProjectsOf('win:opened'), [project.id], 'the sync is untouched');

  // The sync is stopped: the idle window is restarted like any other.
  await w.call('rojo_connect', { target_studio_id: 'win:opened', action: 'disconnect' });
  assert.deepEqual(w.feature.rojoProjectsOf('win:opened'), []);
  w.clock.advance(ROJO_GATEWAY_PLUGIN_RESTART_CHECK_SECONDS * 1000);
  await w.feature.updates.tick();
  assert.deepEqual(restarts, ['win:opened']);
});

// ------------------------------------------------------------ launch/restart.js

async function launchWorld() {
  const w = await createFakeWorld();
  w.router.mode = 'full';
  const holders = new Map();
  const launch = createLaunch({ ...w, now: w.clock.now, deps: { placeHost: w.placeHost, studios: w.studios, sleep: w.clock.sleep, findUniverse: async (id) => id, playtestHolder: (id) => holders.get(id) ?? null } });
  const open = async (args) => (await launch.tools.find((t) => t.name === 'open_place').handler(args)).structuredContent;
  return { ...w, launch, open, holders };
}

test('restart: an idle window the gateway opened is ended and the same place opened again', async () => {
  const s = await launchWorld();
  const opened = await s.open({ machine: 'win', place_id: 8 });
  assert.equal(opened.status, 'connected', JSON.stringify(opened));
  const host = s.hosts.get('win');
  const pid = s.launch.launcher.openedAs(opened.target_studio_id).pid;
  const launches = host.launches.length;
  const out = await s.launch.restart(opened.target_studio_id, { why: 'to load the updated Studio plugin' });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.restarted, true);
  assert.equal(host.processes.has(pid), false, 'the old Studio ended');
  assert.equal(host.launches.length, launches + 1, 'the same place launched again');
  assert.equal(host.launches.at(-1).spec.placeId, 8);
  assert.equal(s.launch.launcher.openedAs(opened.target_studio_id).outcome, 'closed', 'the old id is never handed out again');
});

test("restart: never the user's own window, one in Play, one with unsaved changes, or one that got busy", async () => {
  const s = await launchWorld();
  s.studios.add('win', { id: 'mine', name: 'Hollow (placeId: 5)', placeId: 5 });
  const mine = s.hosts.get('win').addProcess({ placeId: 5 }, 600);
  assert.equal((await s.launch.restart('win:mine')).reason, 'not_opened_by_gateway');
  assert.equal(s.hosts.get('win').processes.has(mine), true);

  const a = await s.open({ machine: 'win', place_id: 8 });
  const pid = s.launch.launcher.openedAs(a.target_studio_id).pid;
  s.studios.get(a.target_studio_id).mode = 'Play';
  const play = await s.launch.restart(a.target_studio_id);
  assert.deepEqual({ wait: play.wait, reason: play.reason }, { wait: true, reason: 'playing' });
  s.studios.get(a.target_studio_id).mode = 'Edit';
  s.holders.set(a.target_studio_id, { state: 'granted' });
  assert.equal((await s.launch.restart(a.target_studio_id)).reason, 'playtest');
  s.holders.delete(a.target_studio_id);
  s.studios.get(a.target_studio_id).undo = 'Insert Part';
  const unsaved = await s.launch.restart(a.target_studio_id);
  assert.equal(unsaved.reason, 'unsaved_changes');
  assert.equal(unsaved.wait, undefined, 'final: left for the user');
  s.studios.get(a.target_studio_id).undo = null;
  const busy = await s.launch.restart(a.target_studio_id, { stillIdle: () => false });
  assert.deepEqual({ wait: busy.wait, reason: busy.reason }, { wait: true, reason: 'busy' });
  assert.equal(s.hosts.get('win').processes.has(pid), true, 'still open');
});

test('restart: observe mode ends nothing', async () => {
  const s = await launchWorld();
  const a = await s.open({ machine: 'win', place_id: 8 });
  const pid = s.launch.launcher.openedAs(a.target_studio_id).pid;
  s.router.mode = 'observe';
  assert.equal((await s.launch.restart(a.target_studio_id)).reason, 'observe_mode');
  assert.equal(s.hosts.get('win').processes.has(pid), true);
});

// 2026-12-08: after a rename every open window on the hub was told to swap on every report (a swap keeps the id the
// window started with), so each one dropped its Rojo sync every few seconds.
test('MACHINES_RENAME_REINSTALLS_PLUGIN: a plugin still saying its machine\'s old id gets the new copy installed, is never told to swap for it, and reports the new id after its next start', async () => {
  const w = await createRojoWorld({});
  w.router.backends.get('win').machine.formerIds = [{ id: 'old_pc', at: new Date(0).toISOString() }];
  w.studios.add('win:mine', { name: 'A Game', placeId: 555 });
  // The old copy: the current build, but the old id written into it.
  const before = report(w, { machine: 'old_pc', studioId: 'win:mine', session: 's1', pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION, pluginBuild: BUILD, swap: 1 });
  assert.deepEqual({ update: before.update, swap: before.swap }, { update: false, swap: undefined }, 'a swap could not change its id');
  // As the plugin port sends it: pinned by its secret to the new id, the old id the plugin said kept as claimed.
  w.studios.add('win:other', { name: 'B Game', placeId: 556 });
  const installs = () => decisionsOf(w, 'ROJO_GATEWAY_PLUGIN_AUTO_UPDATE').length;
  const installed = installs();
  for (let i = 0; i < 3; i++) {
    const pinned = report(w, { machine: 'win', claimed: 'old_pc', studioId: 'win:other', session: 's2', pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION, pluginBuild: BUILD, swap: 1 });
    assert.deepEqual({ update: pinned.update, swap: pinned.swap, restart: pinned.restart }, { update: false, swap: undefined, restart: undefined }, 'pinned: every report, no swap and no restart');
    await w.feature.updates.settle();
  }
  assert.equal(installs(), installed + 1, 'the copy with the new id is installed on its machine, once');
  assert.equal(report(w, { machine: 'win', claimed: 'win', studioId: 'win:other', session: 's2', pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION, pluginBuild: BUILD, swap: 1 }).update, false, 'its own id: nothing to do');
  // An old build with the old id still swaps in the new build, once; after that the old id alone asks nothing.
  const stale = report(w, { machine: 'win', claimed: 'old_pc', studioId: 'win:other', session: 's2', pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION, pluginBuild: 'older', swap: 1 });
  assert.equal(stale.swap, BUILD);
  await w.feature.updates.settle();
  // The new copy says the new id: nothing more to do, and the old id is not needed again.
  const after = report(w, { machine: 'win', studioId: 'win:mine', session: 's1', pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION, pluginBuild: BUILD, swap: 1 });
  assert.deepEqual({ update: after.update, swap: after.swap }, { update: false, swap: undefined });
});
