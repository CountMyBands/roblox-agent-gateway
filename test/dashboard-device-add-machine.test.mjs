// Only the hub pairs machines, so a paired device's dashboard offers no
// "Add machine" (it only led to "Only the hub can pair machines"): the Devices
// top bar and the Settings nav both show it for the hub's admin session only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');

test('Add machine shows only on the hub: Devices top bar and Settings nav', () => {
  assert.match(read('../dashboard/views/devices.js'), /isHub\(\) \? h\('button', \{ class: 'btn', onclick: \(\) => ctx\.navigate\('#\/add-machine'\) \}, '\+ Add machine'\) : null/);
  // Settings' nav: only on the hub, and only once the machine list has loaded (machineNavShows, QA 2026-12-06).
  const settings = read('../dashboard/views/settings.js');
  assert.match(settings, /machineNavShows\(\{ loaded: Boolean\(cache\.settings\), hub: isHub\(\) \}\)/);
  assert.match(settings, /shows\.add \? item\('#\/add-machine', icon\('plus'\), 'Add a machine', false, null\) : null/);
  assert.match(read('../dashboard/api.js'), /export const isHub = \(\) => session\(\)\?\.kind === 'admin'/);
});
