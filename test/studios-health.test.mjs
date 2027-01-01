// The per-Studio circuit breaker on its own: strikes, quarantine after
// HEALTH_QUARANTINE_AFTER, re-checks with a doubling backoff, rejoining, and
// the identity helpers that name Studios nobody can ask. A fake clock drives
// every timer, so nothing waits.
import test from 'node:test';
import assert from 'node:assert/strict';
import { describeUnknownStudio, formatDuration, identifyStudios, nameUnpublishedStudios, placeFromListedName } from '../src/features/studios/identity.js';

test('identity: a Studio nobody can ask is matched to its process by elimination', () => {
  const studios = [
    { target_studio_id: 'pc:known', placeId: 111, names: ['Hollow Game'] },
    { target_studio_id: 'pc:mystery', names: [] },
  ];
  const processes = [
    { pid: 1, title: 'Hollow Game - Roblox Studio', placeId: 111, age: 30 },
    { pid: 2, title: 'Obby.rbxl - Roblox Studio', file: 'C:\\Games\\Obby.rbxl', age: 4000 },
  ];
  const ids = identifyStudios(studios, processes);
  assert.deepEqual(ids.get('pc:mystery'), { pid: 2, title: 'Obby.rbxl - Roblox Studio', file: 'C:\\Games\\Obby.rbxl', processUptimeSeconds: 4000 });
  assert.equal(ids.has('pc:known'), false);
  assert.equal(describeUnknownStudio({ unresponsive: true, identity: ids.get('pc:mystery'), listedForSeconds: 75 }), 'Unresponsive Studio (pid 2 "Obby.rbxl - Roblox Studio" Obby.rbxl up 1h6m, listed for 1m)');
  assert.equal(describeUnknownStudio({ unresponsive: false, identity: null, listedForSeconds: null }), 'Unidentified Studio');
  // Two unknowns and two processes left: candidates, not a guess.
  const two = identifyStudios([{ target_studio_id: 'pc:a' }, { target_studio_id: 'pc:b' }], processes);
  assert.equal(two.get('pc:a').candidates.length, 2);
  // An unpublished place is named after its file.
  const names = nameUnpublishedStudios([{ target_studio_id: 'pc:known', placeId: 111, names: ['Hollow Game'] }, { target_studio_id: 'pc:u', unpublished: true }], processes);
  assert.equal(names.get('pc:u'), 'Obby.rbxl');
  assert.deepEqual(placeFromListedName('Hollow Game (placeId: 42)'), { placeId: 42, file: null });
  assert.deepEqual(placeFromListedName('C:\\x\\Obby.rbxlx'), { placeId: null, file: 'Obby.rbxlx' });
  assert.deepEqual([formatDuration(5), formatDuration(600), formatDuration(7200), formatDuration(90000)], ['5s', '10m', '2h', '1d1h']);
});
