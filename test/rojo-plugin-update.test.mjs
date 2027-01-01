// Keeping every machine's Studio plugin current (features/rojo/pluginUpdates.js,
// ROJO_GATEWAY_PLUGIN_AUTO_UPDATE; Alex 2026-12-04 Q14 b), and the launch
// feature's restart of a window the gateway opened (launch/restart.js, the person's Restart):
//   - an out-of-date report (older version or build) reinstalls the plugin on
//     that machine once per build, kept across restarts; a Decision each;
//   - a connected machine with no copy at all (after the cut-over: Rojo
//     Multiplex, which never reports) gets exactly one install; a second
//     start installs nothing;
//   - nothing installs while the gateway only watches;
//   - a window still on the old plugin after ROJO_GATEWAY_PLUGIN_RELOAD_WAIT_SECONDS
//     is never restarted by the gateway (the user, 2026-12-08): it shows
//     ROJO_GATEWAY_PLUGIN_RESTART_TEXT (plugin answer, Devices);
//   - restart.js never restarts the user's own window, one in Play or one
//     with unsaved changes.
// Fakes only: fake Studios, a fake device link, fake place hosts. No real machine.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRojoWorld, FakeAppTunnels } from '../src/features/rojo/fakes.js';
import { createFakeWorld } from '../src/machines/placeHostFake.js';
import { createFeature as createLaunch } from '../src/features/launch/index.js';
import { PLUGIN_BUILD, buildId, readBuild } from '../src/features/rojo/plugin/model.js';
import {
  ROJO_GATEWAY_PLUGIN_FILE_NAME, ROJO_GATEWAY_PLUGIN_RELOAD_WAIT_SECONDS, ROJO_GATEWAY_PLUGIN_RESTART_TEXT, ROJO_GATEWAY_PLUGIN_UPDATES_FILE, ROJO_GATEWAY_PLUGIN_VERSION,
} from '../src/constants/rojo.js';

const BUILD = buildId(readBuild(PLUGIN_BUILD));
/** Where each app says it wrote the plugin. */
const INSTALLED = { agent: `/Users/alex/Documents/Roblox/Plugins/${ROJO_GATEWAY_PLUGIN_FILE_NAME}`, igloo: `C:\\Users\\igloo\\AppData\\Local\\Roblox\\Plugins\\${ROJO_GATEWAY_PLUGIN_FILE_NAME}` };

/**
 * The device link to the Mac's and the Windows PC's apps: each plugin install through an app is recorded in attempts
 * (its machine, at its first piece) and answered with where that app wrote it, or fails with fail(machine) when that
 * gives a reason; the rest is a FakeAppTunnels.
 * @param {{fail?: (machine: string) => string|null}} [o]
 */
function appLink({ fail = () => null } = {}) {
  const tunnels = new FakeAppTunnels();
  /** @type {string[]} */
  const attempts = [];
  const devices = {
    canTunnel: tunnels.canTunnel, tunnel: tunnels.tunnel, describe: tunnels.describe,
    call: async (/** @type {string} */ machine, /** @type {string} */ method, /** @type {*} */ params) => {
      if (method === 'plugin.installChunk') {
        if (params.index === 0) attempts.push(machine);
        const why = fail(machine);
        if (why) throw new Error(why);
        return {};
      }
      if (method === 'plugin.install') return { installed: INSTALLED[machine] };
      return tunnels.call(machine, method, params);
    },
  };
  return { devices, attempts };
}

/** Three machines: the hub (this PC), a Mac and a Windows PC paired by code. @param {*} o */
async function threeMachines(o = {}) {
  const link = o.link ?? appLink();
  const w = await createRojoWorld({
    machines: [{ id: 'win' }, { id: 'agent', remote: true, os: 'mac' }, { id: 'igloo', remote: true, os: 'windows' }],
    dataDir: o.dataDir, mode: o.mode,
    deps: { devices: link.devices, installMissing: true, ...o.deps },
  });
  return { ...w, link };
}

const decisionsOf = (w, constant) => w.decisions().filter((d) => d.constant === `rojo.${constant}`);
const report = (w, body) => w.feature.api.plugin.report({ pinned: true, placeId: 0, ...body });

test('three machines with no plugin get exactly one install each; a second start installs nothing', async () => {
  const w = await threeMachines();
  await w.feature.updates.tick();
  await w.feature.updates.settle();
  assert.ok(fs.existsSync(path.join(w.dataDir, 'plugins', ROJO_GATEWAY_PLUGIN_FILE_NAME)), "the hub's copy is written");
  assert.deepEqual(w.link.attempts.sort(), ['agent', 'igloo'], "one install through the Mac's app, one through the Windows PC's");
  const installs = decisionsOf(w, 'ROJO_GATEWAY_PLUGIN_AUTO_UPDATE');
  assert.deepEqual(installs.map((d) => d.machine).sort(), ['agent', 'igloo', 'win']);
  assert.ok(installs.every((d) => /Installed the gateway's Studio plugin/.test(d.summary)));
  const record = JSON.parse(fs.readFileSync(path.join(w.dataDir, ROJO_GATEWAY_PLUGIN_UPDATES_FILE), 'utf8'));
  assert.deepEqual(Object.keys(record.machines).sort(), ['agent', 'igloo', 'win']);
  assert.ok(Object.values(record.machines).every((r) => r.ok && r.build === BUILD && r.version === ROJO_GATEWAY_PLUGIN_VERSION));

  // More passes install nothing more.
  await w.feature.updates.tick();
  await w.feature.updates.settle();
  assert.equal(w.link.attempts.length, 2);

  // A second start (the same data folder) installs nothing.
  const again = await threeMachines({ dataDir: w.dataDir });
  await again.feature.updates.tick();
  await again.feature.updates.settle();
  assert.equal(again.link.attempts.length, 0);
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
  assert.deepEqual(again.link.attempts.sort(), ['agent', 'igloo'], 'the Mac and the Windows PC get the new build once');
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
  assert.equal(third.link.attempts.length, 0);
});

test('a failed install is recorded and not tried again for that build (no loop)', async () => {
  const link = appLink({ fail: (machine) => (machine === 'agent' ? "the app on 'agent' could not write the plugin: permission denied" : null) });
  const w = await threeMachines({ link });
  await w.feature.updates.tick();
  await w.feature.updates.settle();
  const failed = decisionsOf(w, 'ROJO_GATEWAY_PLUGIN_AUTO_UPDATE').find((d) => d.machine === 'agent');
  assert.equal(failed.action, 'skip');
  assert.match(failed.summary, /Could not update the Studio plugin on 'agent'.*permission denied.*Install it from the Projects page/);
  const attempts = link.attempts.length;
  await w.feature.updates.tick();
  await w.feature.updates.settle();
  assert.equal(link.attempts.length, attempts, 'not retried');
});

test('observe mode: nothing is installed', async () => {
  const w = await threeMachines({ mode: 'observe' });
  w.studios.add('win:old', { name: 'Old' });
  await w.feature.updates.tick();
  const answer = report(w, { machine: 'win', studioId: 'win:old', pluginVersion: 1 });
  await w.feature.updates.settle();
  assert.equal(answer.update, true);
  assert.equal(answer.restart, undefined, 'no restart line: nothing new is on the machine');
  assert.equal(w.link.attempts.length, 0);
  assert.equal(fs.existsSync(path.join(w.dataDir, 'plugins', ROJO_GATEWAY_PLUGIN_FILE_NAME)), false);
  assert.equal(decisionsOf(w, 'ROJO_GATEWAY_PLUGIN_AUTO_UPDATE').length, 0);
});

test('an out-of-date report reinstalls once; the window that reloads is done; the others, the gateway\'s own too, show the restart line and are never restarted', async () => {
  const w = await createRojoWorld({ gatewayWindows: ['win:opened'] });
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

  // After the reload wait, and long after: nothing is restarted, nothing closed; both old windows show the restart line.
  const listed = () => w.studios.snapshot().map((r) => r.target_studio_id).sort();
  const before = listed();
  for (let i = 0; i < 3; i++) {
    w.clock.advance(ROJO_GATEWAY_PLUGIN_RELOAD_WAIT_SECONDS * 1000);
    await w.feature.updates.tick();
  }
  assert.deepEqual(listed(), before, 'every window still open');
  assert.equal(w.feature.api.pluginRestart('win:mine'), true);
  assert.equal(w.feature.api.pluginRestart('win:opened'), true, 'the gateway\'s own window too');
  assert.equal(w.decisions().filter((d) => d.action === 'restart').length, 0);
});

test('ROJO_GATEWAY_PLUGIN_SWAP: a plugin with the loader is told to swap the new build in (no restart line); a failed swap, or one from before the loader, shows the restart line', async () => {
  const w = await createRojoWorld({ gatewayWindows: ['win:opened'] });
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

  // It swapped: the new build reports, nothing more to do.
  const swapped = report(w, { machine: 'win', studioId: 'win:mine', session: 's1', pluginVersion: ROJO_GATEWAY_PLUGIN_VERSION, pluginBuild: BUILD, swap: 1 });
  assert.deepEqual({ update: swapped.update, swap: swapped.swap }, { update: false, swap: undefined });

  // The swap failed in the gateway's window: the restart line, left for the person.
  const failed = report(w, { ...old, studioId: 'win:opened', session: 's2', swapFailed: BUILD });
  assert.deepEqual({ swap: failed.swap, restart: failed.restart, message: failed.message }, { swap: undefined, restart: true, message: ROJO_GATEWAY_PLUGIN_RESTART_TEXT });
  assert.equal(w.feature.api.pluginRestart('win:opened'), true);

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

test('after a first install, windows open since before it that never report the new build are old too', async () => {
  const w = await threeMachines({ deps: { isGatewayWindow: (id) => id === 'agent:copy' } });
  w.studios.add('agent:copy', { name: 'Copy', placeId: 1, testCopy: true }).add('agent:alexs', { name: 'Hollow', placeId: 2 });
  await w.feature.updates.tick();
  await w.feature.updates.settle();
  // A window opened after the install loads the new copy.
  w.clock.advance(1000);
  w.studios.add('agent:new', { name: 'New', placeId: 3 });
  await w.feature.updates.tick();
  w.clock.advance(ROJO_GATEWAY_PLUGIN_RELOAD_WAIT_SECONDS * 1000);
  await w.feature.updates.tick();
  assert.equal(w.feature.api.pluginRestart('agent:copy'), true, 'the test copy shows the restart line too, never restarted');
  assert.equal(w.feature.api.pluginRestart('agent:alexs'), true, "Alex's own window shows the restart line");
  assert.equal(w.feature.api.pluginRestart('agent:new'), false);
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
  const out = await s.launch.restart(opened.target_studio_id, { why: 'from the dashboard' });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.restarted, true);
  assert.equal(host.processes.has(pid), false, 'the old Studio ended');
  assert.equal(host.launches.length, launches + 1, 'the same place launched again');
  assert.equal(host.launches.at(-1).spec.placeId, 8);
  assert.equal(s.launch.launcher.openedAs(opened.target_studio_id).outcome, 'closed', 'the old id is never handed out again');
});

test("restart: never the user's own window, one in Play, or one with unsaved changes", async () => {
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
