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
import { PLUGIN_BUILD, buildId, readBuild } from '../src/features/rojo/plugin/model.js';
import { ROJO_GATEWAY_PLUGIN_FILE_NAME, ROJO_GATEWAY_PLUGIN_UPDATES_FILE, ROJO_GATEWAY_PLUGIN_VERSION } from '../src/constants/rojo.js';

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

// ------------------------------------------------------------ launch/restart.js
