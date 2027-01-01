// What Devices and gateway_status say must still be true (Alex, 2026-12-07: "Can you find all these types of weird
// bugs please and figure it all out"). Each test replays one live case from 2026-12-07:
//   - home:666cae74 / edu:0c7d1c21: a call timed out after its window had closed, and the Studio stayed
//     "unresponsive" for good (HEALTH_FORGET_UNLISTED);
//   - edu after its reboot: the map kept the windows its machine listed before the link dropped (HEALTH_MAP_WINDOWS_NEED_LINK);
//   - a busy test copy whose execute_luau ran long turned red "MCP disconnected" with a Restart, though the gateway
//     closes such copies itself (HEALTH_STATUS_COPY_NOT_ANSWERING_QUIET).
// Mock machines and fakes only: nothing reaches a real machine or Studio.
import test from 'node:test';
import assert from 'node:assert/strict';
import { appMachine, mockMachine, startGateway, textOf } from './helpers.mjs';

// The dashboard modules read location/sessionStorage when imported (api.js takes the token from the fragment).
globalThis.location = /** @type {*} */ ({ hash: '', pathname: '/', search: '', origin: 'http://127.0.0.1:1', port: '1' });
globalThis.sessionStorage = /** @type {*} */ ({ getItem: () => null, setItem: () => {} });
globalThis.history = /** @type {*} */ ({ replaceState: () => {} });
const { windowStatus, emptyCardText } = await import('../dashboard/views/devices.js');

for (const [how, machine] of /** @type {const} */ ([['on the hub', mockMachine], ['on a paired machine, whose app passes the line on', appMachine]])) test(`HEALTH_END_CALLS_ON_STUDIO_DISCONNECT: a call to a Studio that disconnects ends at once with "disconnected", not a 35 s timeout (edu:0c7d1c21, 2026-12-07), ${how}`, async (t) => {
  const id = '0c7d1c21-2ece-475a-a379-4af85d7f6f19';
  const studios = JSON.stringify([{ id, name: 'Jungle Base (test copy)', dropsAfterMs: 300, dropsOnCode: 'agent-read' }, { id: 'keep', name: 'Hollow Game' }]);
  const m = await startGateway([mockMachine('win'), machine('edu', { MOCK_STUDIOS: studios })]);
  t.after(() => m.close());
  await m.call('list_roblox_studios', {});
  const started = Date.now();
  const out = await m.call('execute_luau', { target_studio_id: `edu:${id}`, datamodel_type: 'Edit', code: 'return "agent-read"', intent: 'Read a value from the copy' });
  const took = Date.now() - started;
  assert.equal(out.isError, true);
  assert.ok(textOf(out).startsWith(`Studio edu:${id} disconnected from edu's Studio MCP while 'execute_luau' ran (`), textOf(out));
  assert.match(textOf(out), / s in\): it closed, crashed or dropped its connection, so no answer can come\./);
  assert.match(textOf(out), /\(fixed in code: health\.HEALTH_END_CALLS_ON_STUDIO_DISCONNECT\)/);
  assert.ok(took < 10_000, `ended in ${took} ms, not at the call's time limit`);
  const studiosFeature = m.gw.features.studios.studios;
  assert.equal(studiosFeature.isUnresponsive(`edu:${id}`), false, 'no strike: it did not time out');
  // The machine's list is read again at once: the window is gone without waiting for the next map read.
  for (let i = 0; i < 50 && studiosFeature.isListed(`edu:${id}`); i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(studiosFeature.isListed(`edu:${id}`), false);
  assert.equal(studiosFeature.isListed('edu:keep'), true);
  const activity = await m.activity();
  assert.ok(activity.some((/** @type {*} */ e) => e.kind === 'event' && e.type === 'health' && /ended 'execute_luau' at once/.test(e.message)));
  assert.equal(activity.some((/** @type {*} */ e) => e.kind === 'decision' && e.constant === 'health.HEALTH_RETRY_AFTER_TRANSPORT_FAILURE'), false, 'never resent');
});
