// POST /api/studios/close: Devices' Close button (Alex, 2026-12-05), through close_studio's own checks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mockMachine, startGateway, textOf } from './helpers.mjs';
import { FakeClock, FakePlaceHost } from '../src/machines/placeHostFake.js';

const NOW = Date.parse('2026-12-05T07:00:00Z');
const HARBOR = { placeId: 4417301, universeId: 7, creatorId: 9, creatorType: 'Group', name: 'Hollow Game' };

async function gatewayWithUsersWindow(t) {
  const clock = new FakeClock(NOW);
  const host = new FakePlaceHost({ machine: 'win', clock });
  const pid = host.addProcess({ placeId: HARBOR.placeId, title: 'Hollow Game - Roblox Studio' }, 600);
  const m = await startGateway([mockMachine('win', { MOCK_STUDIOS: JSON.stringify([{ id: 'harbor', name: `Hollow Game (placeId: ${HARBOR.placeId})` }]), MOCK_PLACES: JSON.stringify({ harbor: HARBOR }) })], { deps: { placeHost: () => host } });
  t.after(() => m.close());
  await m.call('list_roblox_studios', {});
  return { m, host, pid };
}

test("a window the gateway didn't open asks for the dashboard's confirm first, and closes once confirmed", async (t) => {
  const { m, host, pid } = await gatewayWithUsersWindow(t);
  const first = await m.api('POST', '/studios/close', { target_studio_id: 'win:harbor' });
  assert.equal(first.status, 409);
  assert.equal(first.body.needsConfirm, true);
  assert.equal(first.body.reason, 'not_opened_by_gateway');
  assert.equal(first.body.window.name, 'Hollow Game', 'the confirm names the place cleanly without (placeId: ...)');
  assert.equal(first.body.window.machine, 'win');
  assert.equal(first.body.window.machineLabel, 'win label', "the machine's own label");
  assert.equal(first.body.window.pid, pid);
  assert.equal(host.stops.length, 0, 'nothing closes before the confirm');
  const confirmed = await m.api('POST', '/studios/close', { target_studio_id: 'win:harbor', confirm: true });
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
  assert.equal(confirmed.body.closed, true);
  assert.equal(confirmed.body.pid, pid);
  assert.equal(host.stops.length, 1);
  // HEALTH_CLOSED_WINDOW_HIDE_MS: it leaves the map at once, though the machine's MCP still lists it for a moment.
  const map = await m.api('GET', '/devices-map');
  assert.equal(map.body.studios.some((s) => s.id === 'win:harbor'), false, JSON.stringify(map.body.studios.map((s) => s.id)));
  // Devices health: each machine carries its red alerts (none here) and its Studio account when it can be read.
  const win = map.body.machines.find((x) => x.id === 'win');
  assert.deepEqual(win.alerts, []);
  assert.ok('studioAccount' in win && 'testCopiesOpen' in win);
  // Devices health status: a healthy machine and window carry health: null.
  assert.equal(win.health, null);
  assert.ok(map.body.studios.every((s) => 'health' in s));
  const listed = JSON.parse(textOf(await m.call('list_roblox_studios', {})));
  assert.equal(listed.studios.some((s) => s.target_studio_id === 'win:harbor'), false, 'agents are not handed it either');
});

test('a window in Play: an agent\'s close_studio is refused; the dashboard\'s confirmed Close ends the playtest with it (the user 2027-01-01)', async (t) => {
  const { m, host, pid } = await gatewayWithUsersWindow(t);
  const holderOf = m.gw.features.playtests.playtests.holderOf;
  m.gw.features.playtests.playtests.holderOf = (id) => (id === 'win:harbor' ? { ticket: 'pt_1', state: 'playing', label: 'tester' } : holderOf(id));
  const agent = JSON.parse(textOf(await m.call('close_studio', { target_studio_id: 'win:harbor', user_studio: true, discard_unsaved: true })));
  assert.equal(agent.reason, 'playtest_running');
  assert.equal(host.stops.length, 0);
  const closed = await m.api('POST', '/studios/close', { target_studio_id: 'win:harbor', confirm: true });
  assert.equal(closed.status, 200, JSON.stringify(closed.body));
  assert.equal(closed.body.pid, pid);
});
