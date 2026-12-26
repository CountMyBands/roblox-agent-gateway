// A paired device's dashboard offers "Add machine" only once the hub gave it
// devices.canManageMachines (else it led to a window that refuses): the Devices
// top bar and the Settings nav both follow can(), which is always true on the hub.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');

test('Add machine shows only where this dashboard may pair: Devices top bar and Settings nav', () => {
  assert.match(read('../dashboard/views/devices.js'), /can\('devices\.canManageMachines'\) \? h\('button', \{ class: 'btn', onclick: \(\) => ctx\.navigate\('#\/add-machine'\) \}, '\+ Add machine'\) : null/);
  // Settings' nav: only where it may pair, and only once the machine list has loaded (machineNavShows, QA 2026-12-06).
  const settings = read('../dashboard/views/settings.js');
  assert.match(settings, /machineNavShows\(\{ loaded: Boolean\(cache\.settings\), hub: mayMachines \}\)/);
  assert.match(settings, /shows\.add \? item\('#\/add-machine', icon\('plus'\), 'Add a machine', false, null\) : null/);
  assert.match(read('../dashboard/api.js'), /export const can = \(permission\) => isHub\(\) \|\| permissions\.has\(permission\)/);
  assert.match(read('../dashboard/api.js'), /export const isHub = \(\) => session\(\)\?\.kind === 'admin'/);
});
