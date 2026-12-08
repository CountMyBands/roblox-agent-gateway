// The fix buttons beside a machine's Devices health status (Alex, 2026-12-05: "a fix button with each device
// health status"): POST /api/machines/:id/studio-mcp (Turn on MCP). Update app (POST /api/machines/:id/app-update)
// needs a refused device link and is in devices-link.test.mjs. Fake place host only: no Studio, no real settings file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mockMachine, startGateway } from './helpers.mjs';
import { FakeClock, FakePlaceHost } from '../src/machines/placeHostFake.js';
import { mcpServerOn } from '../src/features/signIn/studioMcp.js';

const OFF = '{\n    "integrations": {\n        "integrations": []\n    }\n}';

async function gateway(t) {
  const host = new FakePlaceHost({ machine: 'win', clock: new FakeClock(Date.parse('2026-12-05T07:00:00Z')) });
  const m = await startGateway([mockMachine('win')], { deps: { placeHost: () => host } });
  t.after(() => m.close());
  return { m, host };
}

test("Turn on MCP (health fix turnOnMcp): win, not a playtest machine, gets Studio's MCP server turned on for its account", async (t) => {
  const { m, host } = await gateway(t);
  // The log naming the account began a moment ago on the gateway's own clock (the host's fake clock is days behind it).
  const log = `0.749_${new Date(Date.now() - 1000).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}_Studio_ABC12_last.log`;
  host.account = { userId: '10000003', settings: { 10000003: OFF }, log };
  host.addProcess({ placeId: 5 }, 60); // SIGN_IN_ACCOUNT_ONLY_FROM_OPEN_STUDIO: the account shows while a Studio is open
  const done = await m.api('POST', '/machines/win/studio-mcp', { on: true });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.ok, true);
  assert.equal(done.body.changed, true);
  assert.equal(done.body.studioAccount.mcpServer, 'on');
  assert.equal(host.settingsWrites.length, 1);
  assert.equal(host.settingsWrites[0].userId, '10000003');
  assert.equal(mcpServerOn(host.settingsWrites[0].text), true);
  const map = await m.api('GET', '/devices-map');
  const win = map.body.machines.find((x) => x.id === 'win');
  assert.equal(win.studioAccount.mcpServer, 'on');
  assert.equal(win.health, null, 'nothing left to fix');
  const again = await m.api('POST', '/machines/win/studio-mcp', { on: true });
  assert.deepEqual([again.status, again.body.changed, host.settingsWrites.length], [200, false, 1]);
});

test('Turn on MCP refuses plainly: no {on: true}, an unknown machine, no account signed in, a paired device asking', async (t) => {
  const { m, host } = await gateway(t);
  assert.equal((await m.api('POST', '/machines/win/studio-mcp', {})).status, 400);
  assert.equal((await m.api('POST', '/machines/nope/studio-mcp', { on: true })).status, 404);
  const none = await m.api('POST', '/machines/win/studio-mcp', { on: true });
  assert.equal(none.status, 409);
  assert.match(none.body.error, /No Roblox account shows in Studio's logs/);
  host.account = { userId: '1', settings: { 1: OFF } };
  const device = await m.api('POST', '/machines/win/studio-mcp', { on: true }, { as: 'device' }).catch((e) => ({ status: e.status ?? 'threw' }));
  assert.ok([401, 403].includes(device.status), `a device gets ${device.status}`);
  assert.equal(host.settingsWrites.length, 0);
});

test("Re-check sign-in (QA 2026-12-06): POST /machines/:id/sign-in/check reads Studio's logs now, not the watch's last answer", async (t) => {
  const { m, host } = await gateway(t);
  host.logSignIn('dialog');
  // SIGN_IN_SIGNED_OUT_NEEDS_OPEN_STUDIO: with no Studio running there, the map says it quietly.
  const idle = await m.api('POST', '/machines/win/sign-in/check', {});
  assert.deepEqual([idle.body.state, idle.body.text], ['signed_out', "win label isn't signed in. Open Studio there and sign in."]);
  assert.equal((await m.api('GET', '/devices-map')).body.machines.find((x) => x.id === 'win').signIn, 'notSignedIn');
  assert.ok(!(await m.api('GET', '/devices-map')).body.machines.find((x) => x.id === 'win').problems.some((p) => p.key === 'signedOut'), 'no problem while no Studio is open');
  const pid = host.addProcess({ placeId: 5 }, 60);
  const out = await m.api('POST', '/machines/win/sign-in/check', {});
  assert.equal(out.status, 200, JSON.stringify(out.body));
  assert.equal(out.body.state, 'signed_out');
  assert.match(out.body.text, /still signed out/);
  assert.equal((await m.api('GET', '/devices-map')).body.machines.find((x) => x.id === 'win').signIn, 'signed_out', 'a Studio sitting signed out there is red');
  const signedOut = (await m.api('GET', '/devices-map')).body.machines.find((x) => x.id === 'win').problems.find((p) => p.key === 'signedOut');
  assert.deepEqual([signedOut?.fix, signedOut?.cause], ['recheckSignIn', null], 'its problems list has it, with Re-check sign-in (HEALTH_STATUS_SIGNED_OUT)');
  host.processes.delete(pid);
  host.logSignIn('success', host.clock.now() + 1000);
  const again = await m.api('POST', '/machines/win/sign-in/check', {});
  assert.deepEqual([again.body.state, again.body.text], ['signed_in', 'win label is signed in.'], 'a sign-in seconds ago shows at once');
  const map = await m.api('GET', '/devices-map');
  assert.equal(map.body.machines.find((x) => x.id === 'win').signIn, 'signed_in', 'the map says so on its next read');
  assert.ok(!map.body.machines.find((x) => x.id === 'win').problems.some((p) => p.key === 'signedOut'), 'and its problems list drops it');
  assert.equal((await m.api('POST', '/machines/nope/sign-in/check', {})).status, 404);
});

test("GET /devices-map reads health as its timer last worked it out: two reads in a row don't recompute; a dashboard action makes the next one", async (t) => {
  const { m } = await gateway(t);
  const health = m.gw.features.deviceHealth;
  const ensure = health.ensureFresh;
  /** @type {boolean[]} */
  const worked = [];
  health.ensureFresh = () => { const did = ensure(); worked.push(did); return did; };
  health.markStale();
  await m.api('GET', '/devices-map');
  await m.api('GET', '/devices-map');
  assert.deepEqual(worked, [true, false], "the second read uses the first one's result");
  await m.api('POST', '/machines/nope/sign-in/check', {});
  await m.api('GET', '/devices-map');
  assert.deepEqual(worked, [true, false, true], 'after a dashboard action the map works it out again');
});
