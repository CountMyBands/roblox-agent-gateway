// Only the hub pairs machines, so a paired device's dashboard offers no
// "Add machine" (it only led to "Only the hub can pair machines"): the Devices
// top bar and the Settings nav both show it for the hub's admin session only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');

test('Add machine shows only on the hub: Devices top bar and Settings nav', () => {
  assert.match(read('../dashboard/views/devices.js'), /isHub\(\) \? h\('button', \{ class: 'btn', onclick: \(\) => ctx\.navigate\('#\/add-machine'\) \}, '\+ Add machine'\) : null/);
  assert.match(read('../dashboard/views/settings.js'), /isHub\(\) \? item\('#\/add-machine', icon\('plus'\), 'Add a machine', false, null\) : null/);
  assert.match(read('../dashboard/api.js'), /export const isHub = \(\) => session\(\)\?\.kind === 'admin'/);
});
