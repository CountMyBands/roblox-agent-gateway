// The per-machine row fields built in one place (router.js machineBasics / machineNamed) and the shapes built from
// them: the test-copy pick's machines, the app's tray. Keys and their order are what the dashboard, the tray and the
// agents read, so they must not move. No machines: a fake backend list only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { machineBasics, machineNamed } from '../src/core/router.js';
import { trayStatus } from '../src/core/tray.js';
import { sleep } from '../src/core/sleep.js';

const b = { id: 'win', label: 'Win PC', enabled: true, state: 'connected', remote: null, tools: [] };

test('machineBasics and machineNamed: the same four fields, in order, the id as id or as name', () => {
  assert.deepEqual(Object.entries(machineBasics(b)), [['id', 'win'], ['label', 'Win PC'], ['enabled', true], ['state', 'connected']]);
  assert.deepEqual(Object.entries(machineNamed(b)), [['name', 'win'], ['label', 'Win PC'], ['enabled', true], ['state', 'connected']]);
});

test("the tray's machines keep their shape: {name, label, enabled, state}", () => {
  const router = /** @type {*} */ ({ backends: new Map([['win', b], ['mac', { ...b, id: 'mac', label: 'Mac', enabled: false, state: 'disabled' }]]) });
  const out = trayStatus({ router, signIn: { watch: { signedOut: () => [] } }, uploads: { api: { list: () => ({ needsYou: 0 }) } } });
  assert.equal(JSON.stringify(out.machines), '[{"name":"win","label":"Win PC","enabled":true,"state":"connected"},{"name":"mac","label":"Mac","enabled":false,"state":"disabled"}]');
});

test('core/sleep waits at least the time asked', async () => {
  const start = Date.now();
  await sleep(20); // not-a-rule: a short test wait
  assert.ok(Date.now() - start >= 15); // not-a-rule: timer slack
});
