// Devices health (2026-12-05): Studio's MCP server switch per Roblox account
// (src/features/signIn/studioMcp.js, the hosts' account read and settings
// write), and the plugin API's "old plugin" reason (rojo manager.js). Fakes
// and temp folders only: no Studio, no machine, no network.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createFakeWorld } from '../src/machines/placeHostFake.js';
import { StudioMcpWatch, accountIsLive, logStartedAt, mcpServerOn, withMcpServerOn } from '../src/features/signIn/studioMcp.js';
import { readLocalAccount, writeLocalSettings } from '../src/machines/hosts/common.js';
import { SIGN_IN_ACCOUNT_LOG_SLACK_MS, SIGN_IN_ASSISTANT_SETTINGS_BACKUP_SUFFIX, SIGN_IN_STUDIO_MCP_ALERT_RECHECK_MS, SIGN_IN_STUDIO_MCP_TURN_ON_PER_HOUR } from '../src/constants/signIn.js';
import { createRojoWorld } from '../src/features/rojo/fakes.js';
import { ROJO_PLUGIN_OLD_WINDOW_SEEN_MS, ROJO_PLUGIN_SECRET_HEADER } from '../src/constants/rojo.js';

const OFF = '{\n    "integrations": {\n        "integrations": []\n    },\n    "AssistantSkillsCloudMigrated": true\n}';
const ON = '{\n    "mcp-server": {\n        "enabled": true\n    }\n}';

async function watchWorld({ playtest = ['agent'], fetch = null, working = new Set(), studioOpen = true, ask = null } = {}) {
  const w = await createFakeWorld();
  // SIGN_IN_ACCOUNT_ONLY_FROM_OPEN_STUDIO: an account counts while a Studio is open there.
  if (studioOpen) for (const m of ['win', 'agent']) w.hosts.get(m).addProcess({ placeId: 5 }, 60);
  const watch = new StudioMcpWatch({
    hostFor: (machine) => ({ host: /** @type {*} */ (w.hosts.get(machine)), label: `${machine} label` }),
    machines: () => ['win', 'agent'], playtestMachine: (m) => playtest.includes(m), activity: w.activity,
    file: path.join(w.dataDir, 'studio-mcp.json'), now: w.clock.now, fetch, studioListed: (m) => working.has(m), ...(ask ? { studioConnected: ask } : {}),
  });
  return { ...w, watch, mac: w.hosts.get('agent'), events: () => w.activity.list().filter((e) => e.kind !== 'decision') };
}

test('SIGN_IN_STUDIO_MCP_WORKING_WINS: a machine with a Studio on its Studio MCP list is never "MCP off", and the old account settings file is left alone (edu, 2026-12-07)', async () => {
  const working = new Set();
  const s = await watchWorld({ playtest: [], working });
  // The newest log naming an account is months old: its settings file has no mcp-server key.
  s.hosts.get('win').account = { userId: '10000000005', settings: { 10000000005: OFF } };
  await s.watch.check('win', { maxAgeMs: 0 });
  assert.match(String(s.watch.problem('win')), /off/, 'no Studio connected to Studio MCP: the file is all there is');
  // A Studio connects and is on the list: the alert clears on the next read, and the machine is read again.
  working.add('win');
  assert.equal(s.watch.problem('win'), null);
  assert.equal(s.watch.alertOf('win'), null);
  assert.equal(s.watch.summaryOf('win')?.mcpServer, 'on');
  await s.watch.running.get('win');
  assert.equal(s.watch.states.get('win')?.problem, null, 'the read it started agrees');
  assert.ok(s.events().some((e) => /MCP server is on for .* on win label again/.test(e.message ?? '')));
  // On a playtest machine the working switch is never "turned on" in that old account's file.
  const p = await watchWorld({ working: new Set(['agent']) });
  p.mac.account = { userId: '10000000006', settings: { 10000000006: OFF } };
  await p.watch.check('agent', { maxAgeMs: 0 });
  assert.equal(p.mac.settingsWrites.length, 0);
  assert.equal(p.watch.problem('agent'), null);
});

test('SIGN_IN_STUDIO_MCP_WORKING_WINS: the Studio list is asked before a write; one that does not come back writes nothing and the alert says why', async () => {
  /** @type {*} */
  let said = { connected: null, why: 'no answer within 30 s' };
  const s = await watchWorld({ ask: async () => said });
  s.mac.account = { userId: '10000000011', settings: { 10000000011: OFF } };
  const alerts = () => s.decisions().filter((d) => d.constant === 'signIn.SIGN_IN_STUDIO_MCP_OFF').map((d) => d.summary);
  await s.watch.check('agent', { maxAgeMs: 0 });
  assert.equal(s.mac.settingsWrites.length, 0, 'a Studio may be connected there');
  assert.match(String(s.watch.alertOf('agent')?.why), /can't tell whether a Studio there is connected to Studio MCP \(no answer within 30 s\)/);
  assert.equal(alerts().length, 1);
  // A Studio the last list did not have yet: left alone, and the log says so once.
  said = { connected: true };
  await s.watch.check('agent', { maxAgeMs: 0 });
  await s.watch.check('agent', { maxAgeMs: 0 });
  assert.equal(s.mac.settingsWrites.length, 0);
  assert.equal(s.watch.alertOf('agent'), null);
  assert.equal(s.events().filter((e) => /the file is left alone, because a Studio there is connected/.test(e.message ?? '')).length, 1);
  // None connected: turned on.
  said = { connected: false };
  await s.watch.check('agent', { maxAgeMs: 0 });
  assert.equal(s.mac.settingsWrites.length, 1);
  assert.equal(s.watch.alertOf('agent'), null);
});

test('an account or settings file that cannot be read is logged once, and is an alert while a Studio open there is not connected', async () => {
  const working = new Set();
  const s = await watchWorld({ working });
  s.mac.account = { userId: '10000000012', settings: { 10000000012: ON } };
  s.mac.failures.readStudioAccount = new Error('Could not read the settings (EBUSY)');
  await s.watch.check('agent', { maxAgeMs: 0 });
  await s.watch.check('agent', { maxAgeMs: 0 });
  assert.match(String(s.watch.alertOf('agent')?.text), /can't read whether Studio's MCP server is on for the account signed in there/);
  assert.match(String(s.watch.alertOf('agent')?.why), /EBUSY/);
  assert.match(String(s.watch.causeOf('agent')), /can't read whether Studio's MCP server is on .*EBUSY/);
  assert.equal(s.decisions().filter((d) => d.constant === 'signIn.SIGN_IN_STUDIO_MCP_OFF').length, 1, 'said once');
  delete s.mac.failures.readStudioAccount;
  await s.watch.check('agent', { maxAgeMs: 0 });
  assert.equal(s.watch.alertOf('agent'), null);
  assert.equal(s.watch.causeOf('agent'), null);
  // With a Studio connected, or none open, a failed read is only logged.
  const calm = await watchWorld({ working: new Set(['agent']) });
  calm.mac.failures.readStudioAccount = new Error('timed out');
  await calm.watch.check('agent', { maxAgeMs: 0 });
  await calm.watch.check('agent', { maxAgeMs: 0 });
  assert.equal(calm.watch.alertOf('agent'), null);
  assert.equal(calm.events().filter((e) => /could not be read: timed out/.test(e.message ?? '')).length, 1);
  // A damaged settings file is never written over, and the alert does not claim the switch is off.
  const bad = await watchWorld();
  bad.mac.account = { userId: '10000000013', settings: { 10000000013: '{not json' } };
  await bad.watch.check('agent', { maxAgeMs: 0 });
  assert.equal(bad.mac.settingsWrites.length, 0);
  assert.match(String(bad.watch.alertOf('agent')?.text), /can't read whether/);
});

test('causeOf: the switch that stopped the copies is still named once they have closed; a new reason is logged again', async () => {
  const s = await watchWorld({ playtest: [] });
  s.mac.account = { userId: '10000000014', settings: { 10000000014: OFF } };
  await s.watch.check('agent', { maxAgeMs: 0 });
  assert.equal(s.watch.causeOf('agent'), "Studio's MCP server is off for the signed-in account; not turned on: agent label is not a playtest machine, so its Studio settings are left to its owner");
  s.mac.processes.clear();
  await s.watch.check('agent', { maxAgeMs: 0 });
  assert.equal(s.watch.alertOf('agent'), null, 'no Studio open: no alert');
  assert.match(String(s.watch.causeOf('agent')), /is off for the signed-in account/);
  // It becomes a playtest machine and the write fails: the alert has a new reason, so the log has it too.
  s.mac.addProcess({ placeId: 5 }, 60);
  s.watch.playtestMachine = () => true;
  s.mac.failures.writeAssistantSettings = new Error('Permission denied');
  await s.watch.check('agent', { maxAgeMs: 0 });
  assert.deepEqual(s.decisions().filter((d) => d.constant === 'signIn.SIGN_IN_STUDIO_MCP_OFF').map((d) => /Permission denied/.test(d.summary)), [false, true]);
});

/** A Studio log name for a time, as Studio writes it (the machine's UTC clock). @param {number} at */
const logAt = (at) => `0.749.0.1_${new Date(at).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}_Studio_ABC12_last.log`;

test('logStartedAt and accountIsLive: a log counts when it began no earlier than the oldest open Studio (less the slack); when that cannot be read the account is unknown, never the newest log one', () => {
  assert.equal(logStartedAt('0.749.0.7491426_20261207T185759Z_Studio_27AB0_last.log'), Date.parse('2026-12-07T18:57:59Z'));
  assert.equal(logStartedAt('fake_Studio_last.log'), null);
  const now = Date.parse('2026-12-07T19:00:00Z');
  const open = [{ age: 120 }, { age: 30 }]; // the oldest began 18:58:00
  assert.equal(accountIsLive({ name: logAt(now - 60_000), processes: open, now }), true, 'a log from an open Studio');
  assert.equal(accountIsLive({ name: logAt(now - 120_000 - SIGN_IN_ACCOUNT_LOG_SLACK_MS + 1000), processes: open, now }), true, 'within the slack');
  assert.equal(accountIsLive({ name: logAt(Date.parse('2026-09-01T10:00:00Z')), processes: open, now }), false, 'a months-old log');
  assert.equal(accountIsLive({ name: logAt(now - 60_000), processes: [], now }), false, 'no Studio open');
  assert.equal(accountIsLive({ name: logAt(now - 60_000), processes: null, now }), false, 'processes unknown: account unknown');
  assert.equal(accountIsLive({ name: logAt(0), processes: [{ age: null }], now }), false, 'ages unknown: account unknown, never from a months-old log');
  assert.equal(accountIsLive({ name: 'fake_Studio_last.log', processes: open, now }), false, 'a log name without a time: account unknown');
});

test('SIGN_IN_ACCOUNT_ONLY_FROM_OPEN_STUDIO: an old log\'s account is never shown, alerted, logged or turned on; the open Studio\'s own log is (edu, 2026-12-07)', async () => {
  const s = await watchWorld({ studioOpen: false, playtest: ['agent'] });
  const fetch = /** @type {*} */ (async (url) => ({ ok: true, json: async () => (String(url).endsWith('/10000000008') ? { name: 'owner_acct', displayName: 'Owner' } : { name: 'copy_acct' }) }));
  s.watch.fetch = fetch;
  // A playtest machine whose Studio runs as the copy account: it shows (the first account read is not a change).
  s.mac.addProcess({ placeId: 5 }, 60);
  s.mac.account = { userId: '10000000009', settings: { 10000000009: ON }, log: logAt(s.clock.now() - 50_000) };
  await s.watch.check('agent', { maxAgeMs: 0 });
  assert.equal(s.watch.summaryOf('agent')?.account, '@copy_acct');
  // It reboots: no Studio open, and the newest log naming an account is a months-old one, the owner's, switch off.
  s.mac.processes.clear();
  s.mac.account = { userId: '10000000008', settings: { 10000000008: OFF, 10000000009: ON }, log: logAt(Date.parse('2026-09-01T10:00:00Z')) };
  assert.equal((await s.watch.check('agent', { maxAgeMs: 0 }))?.live, false);
  assert.equal(s.watch.summaryOf('agent'), null, 'no Studio open: nothing rather than a guess');
  assert.equal(s.watch.problem('agent'), null);
  assert.equal(s.watch.alertOf('agent'), null);
  // A Studio opens but has not logged its account yet, so that old log is still the newest naming one.
  s.mac.addProcess({ placeId: 5 }, 20);
  await s.watch.check('agent', { maxAgeMs: 0 });
  assert.equal(s.watch.summaryOf('agent'), null, 'the open Studio is newer than that log');
  assert.equal(s.watch.problem('agent'), null, 'no "MCP off" for an account no open Studio runs as');
  assert.equal(s.mac.settingsWrites.length, 0, "the old account's settings are left alone");
  assert.ok(!s.events().some((e) => /now signed in as/.test(e.message ?? '')), 'no account change from a guess');
  // The open Studio logs its account: the copy account again, so no change line either.
  s.mac.account = { userId: '10000000009', settings: { 10000000008: OFF, 10000000009: ON }, log: logAt(s.clock.now() - 10_000) };
  await s.watch.check('agent', { maxAgeMs: 0 });
  assert.equal(s.watch.summaryOf('agent')?.account, '@copy_acct');
  assert.ok(!s.events().some((e) => /now signed in as/.test(e.message ?? '')));
  // Signed into the owner's account for real: that shows, is logged once, and its switch is turned on.
  s.mac.account = { ...s.mac.account, userId: '10000000008', log: logAt(s.clock.now()) };
  await s.watch.check('agent', { maxAgeMs: 0 });
  assert.equal(s.watch.summaryOf('agent')?.account, 'Owner (@owner_acct)');
  assert.deepEqual(s.events().filter((e) => /now signed in as Owner/.test(e.message ?? '')).map((e) => e.message), ['Studio on agent label is now signed in as Owner (@owner_acct) (was @copy_acct)']);
  assert.deepEqual(s.mac.settingsWrites.map((w) => w.userId), ['10000000008']);
});

test('settings text: a missing key or file is off; turning it on keeps the other keys and adds prompt sharing off', () => {
  assert.equal(mcpServerOn(null), false);
  assert.equal(mcpServerOn(OFF), false);
  assert.equal(mcpServerOn(ON), true);
  const on = withMcpServerOn(OFF);
  assert.equal(mcpServerOn(on), true);
  const parsed = JSON.parse(on);
  assert.deepEqual(Object.keys(parsed), ['integrations', 'AssistantSkillsCloudMigrated', 'mcp-server', 'mcp-prompt-sharing']);
  assert.deepEqual(parsed['mcp-prompt-sharing'], { enabled: false });
  assert.match(on, /^\{\n {4}"integrations"/, "Studio's four-space layout");
  assert.deepEqual(JSON.parse(withMcpServerOn('{"mcp-prompt-sharing":{"enabled":true},"mcp-server":{"enabled":false}}'))['mcp-prompt-sharing'], { enabled: true }, 'an existing choice is kept');
  assert.throws(() => withMcpServerOn('[1]'), /not a JSON object/);
  assert.throws(() => withMcpServerOn(' '), SyntaxError);
  assert.throws(() => mcpServerOn(''), SyntaxError);
});

test("SIGN_IN_STUDIO_MCP_TURN_ON: a playtest machine's new account with MCP off is turned on and logged; the account change is logged", async () => {
  const s = await watchWorld({ fetch: /** @type {*} */ (async (url) => ({ ok: true, json: async () => (String(url).endsWith('/10000000002') ? { name: 'qa_tester', displayName: 'Tester' } : { name: 'alex' }) })) });
  s.mac.account = { userId: '10000000001', settings: { 10000000001: ON } };
  const first = await s.watch.check('agent', { maxAgeMs: 0 });
  assert.equal(first.enabled, true);
  assert.equal(s.mac.settingsWrites.length, 0, 'nothing changes while it is on');
  // 2026-12-05 23:23Z: Studio signs into a new account whose switch is off.
  s.mac.account.userId = '10000000002';
  s.mac.account.settings['10000000002'] = OFF;
  const after = await s.watch.check('agent', { maxAgeMs: 0 });
  assert.equal(after.enabled, true);
  assert.equal(after.problem, null);
  assert.equal(s.mac.settingsWrites.length, 1);
  assert.equal(s.mac.settingsWrites[0].userId, '10000000002');
  assert.equal(mcpServerOn(s.mac.settingsWrites[0].text), true);
  assert.deepEqual(s.events().filter((e) => /now signed in as Tester/.test(e.message ?? '')).map((e) => e.message), ['Studio on agent label is now signed in as Tester (@qa_tester) (was @alex)']);
  // Devices shows since when, as information only; the account before is Activity's alone (the user 2026-12-12: "remove was not needed").
  assert.equal(s.watch.summaryOf('agent')?.previous, undefined);
  assert.equal(s.watch.summaryOf('agent')?.changedAt, new Date(s.clock.now()).toISOString());
  const turned = s.decisions().find((d) => d.constant === 'signIn.SIGN_IN_STUDIO_MCP_TURN_ON');
  assert.equal(turned.summary, "Turned on Studio's MCP server for Tester (@qa_tester) on agent label");
  assert.deepEqual(s.watch.summaryOf('agent'), { userId: '10000000002', account: 'Tester (@qa_tester)', changedAt: new Date(s.clock.now()).toISOString(), mcpServer: 'on', checkedAt: new Date(s.clock.now()).toISOString() });
  // A restart remembers the last account, so it does not announce it again.
  const again = new StudioMcpWatch({ hostFor: () => ({ host: /** @type {*} */ (s.mac), label: 'agent label' }), machines: () => ['agent'], playtestMachine: () => true, activity: s.activity, file: path.join(s.dataDir, 'studio-mcp.json'), now: s.clock.now });
  const before = s.events().length;
  await again.check('agent', { maxAgeMs: 0 });
  assert.equal(s.events().length, before);
});

test('SIGN_IN_STUDIO_MCP_OFF: off on a machine that is not a playtest machine, or when the write fails, is a red alert and is never written there', async () => {
  const s = await watchWorld({ playtest: [] });
  s.mac.account = { userId: '42', settings: { 42: OFF } };
  const st = await s.watch.check('agent', { maxAgeMs: 0 });
  assert.equal(st.enabled, false);
  assert.equal(s.mac.settingsWrites.length, 0, 'someone else\u2019s Studio settings are left alone');
  assert.equal(s.watch.problem('agent'), "agent label: Studio's MCP server is off for user 42. In Studio there, open Assistant settings and turn on Studio as MCP server, or sign in with an account that has it on.");
  assert.match(st.why, /not a playtest machine/);
  assert.equal(s.decisions().filter((d) => d.constant === 'signIn.SIGN_IN_STUDIO_MCP_OFF').length, 1);
  await s.watch.check('agent', { maxAgeMs: 0 });
  assert.equal(s.decisions().filter((d) => d.constant === 'signIn.SIGN_IN_STUDIO_MCP_OFF').length, 1, 'one alert, not one per check');
  // Turned on by hand: the alert clears.
  s.mac.account.settings[42] = ON;
  await s.watch.check('agent', { maxAgeMs: 0 });
  assert.equal(s.watch.problem('agent'), null);

  const w = await watchWorld();
  w.mac.account = { userId: '7', settings: { 7: OFF } };
  w.mac.failures.writeAssistantSettings = new Error('Permission denied');
  const failed = await w.watch.check('agent', { maxAgeMs: 0 });
  assert.ok(failed.problem);
  assert.match(failed.why, /Permission denied/);
});

test('SIGN_IN_STUDIO_MCP_OFF_NEEDS_OPEN_STUDIO: the alert shows only while a Studio is known to be open, and goes soon after the last one closes', async () => {
  const s = await watchWorld({ playtest: [] });
  s.mac.account = { userId: '42', settings: { 42: OFF } };
  await s.watch.check('agent', { maxAgeMs: 0 });
  assert.ok(s.watch.problem('agent'), 'a Studio is open there: the alert shows');
  // The last Studio closes: the next look after SIGN_IN_STUDIO_MCP_ALERT_RECHECK_MS reads again, and the alert goes.
  for (const pid of [...s.mac.processes.keys()]) s.mac.processes.delete(pid);
  s.clock.advance(SIGN_IN_STUDIO_MCP_ALERT_RECHECK_MS - 1);
  assert.ok(s.watch.problem('agent'), 'not read again yet');
  assert.equal(s.watch.running.has('agent'), false);
  s.clock.advance(1);
  assert.ok(s.watch.problem('agent'), 'this look starts the read');
  await s.watch.running.get('agent');
  assert.equal(s.watch.problem('agent'), null);
  assert.equal(s.watch.alertOf('agent'), null);
  // A machine whose Studios can't be listed: its account is unknown, so no alert, no account and nothing turned on.
  const u = await watchWorld();
  u.mac.account = { userId: '43', settings: { 43: OFF } };
  u.mac.listStudioProcesses = undefined;
  await u.watch.check('agent', { maxAgeMs: 0 });
  assert.equal(u.watch.problem('agent'), null);
  assert.equal(u.watch.summaryOf('agent'), null, 'no account shown');
  assert.equal(u.mac.settingsWrites.length, 0, 'never written for an account it cannot place');
});

test('SIGN_IN_STUDIO_MCP_TURN_ON_PER_HOUR: when something keeps turning it off, the gateway stops writing and raises the alert', async () => {
  const s = await watchWorld();
  s.mac.account = { userId: '7', settings: { 7: OFF } };
  for (let i = 0; i < SIGN_IN_STUDIO_MCP_TURN_ON_PER_HOUR; i++) {
    s.mac.account.settings[7] = OFF;
    assert.equal((await s.watch.check('agent', { maxAgeMs: 0 })).enabled, true);
  }
  s.mac.account.settings[7] = OFF;
  const st = await s.watch.check('agent', { maxAgeMs: 0 });
  assert.equal(s.mac.settingsWrites.length, SIGN_IN_STUDIO_MCP_TURN_ON_PER_HOUR);
  assert.ok(st.problem);
  assert.match(st.why, /keeps turning it off/);
});

test("SIGN_IN_STUDIO_MCP_TURN_ON_BY_HAND: Devices' Turn on button writes it on any machine, playtest machine or not, the same safe way, and says plainly when it can't", async () => {
  const s = await watchWorld({ playtest: [] });
  s.mac.account = { userId: '42', settings: { 42: OFF } };
  await s.watch.check('agent', { maxAgeMs: 0 });
  assert.ok(s.watch.problem('agent'), 'not a playtest machine: only the alert');
  assert.equal(s.mac.settingsWrites.length, 0);
  const done = await s.watch.turnOnByHand('agent');
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.equal(done.changed, true);
  assert.equal(s.mac.settingsWrites.length, 1);
  assert.equal(s.mac.settingsWrites[0].userId, '42');
  assert.deepEqual(Object.keys(JSON.parse(s.mac.settingsWrites[0].text)), ['integrations', 'AssistantSkillsCloudMigrated', 'mcp-server', 'mcp-prompt-sharing'], 'other keys kept');
  assert.equal(s.watch.problem('agent'), null, 'read again: the alert clears');
  assert.equal(done.studioAccount.mcpServer, 'on');
  assert.match(done.text, /^Turned on Studio's MCP server for user 42 on agent label/);
  assert.equal(s.decisions().filter((d) => d.constant === 'signIn.SIGN_IN_STUDIO_MCP_TURN_ON_BY_HAND').length, 1);
  // Already on: nothing is written.
  const again = await s.watch.turnOnByHand('agent');
  assert.deepEqual([again.ok, again.changed, s.mac.settingsWrites.length], [true, false, 1]);
  assert.match(again.text, /already on/);
  // The hourly limit is for the automatic turn-on only: a person's click always writes.
  for (let i = 0; i < SIGN_IN_STUDIO_MCP_TURN_ON_PER_HOUR + 1; i++) {
    s.mac.account.settings[42] = OFF;
    assert.equal((await s.watch.turnOnByHand('agent')).changed, true);
  }

  // Plain refusals, nothing written.
  const writes = s.mac.settingsWrites.length;
  s.mac.account.settings[42] = '{not json';
  assert.match((await s.watch.turnOnByHand('agent')).error, /isn't readable JSON, so it was left alone/);
  s.mac.account = null;
  assert.match((await s.watch.turnOnByHand('agent')).error, /No Roblox account shows in Studio's logs on agent label/);
  s.mac.account = { userId: '42', settings: { 42: OFF } };
  s.mac.failures.writeAssistantSettings = new Error('Permission denied');
  assert.match((await s.watch.turnOnByHand('agent')).error, /Writing Studio's settings file on agent label failed: Permission denied/);
  assert.equal(s.mac.settingsWrites.length, writes);
  const bare = new StudioMcpWatch({ hostFor: () => ({ host: /** @type {*} */ ({}), label: 'Kim PC' }), machines: () => [], playtestMachine: () => false, activity: s.activity });
  assert.match((await bare.turnOnByHand('igloo')).error, /can't change Studio's settings on Kim PC/);
  const away = new StudioMcpWatch({ hostFor: () => ({ problem: { summary: "Machine 'x' is not enabled", agentText: "Machine 'x' is not enabled in the gateway." } }), machines: () => [], playtestMachine: () => false, activity: s.activity });
  assert.equal((await away.turnOnByHand('x')).error, "Machine 'x' is not enabled in the gateway.");
});

test('a machine whose account cannot be read (a remote Windows PC, a paired device) is skipped', async () => {
  const s = await watchWorld();
  assert.equal(await s.watch.check('win', { maxAgeMs: 0 }), null, 'the fake has no account: unknown');
  assert.equal(s.watch.summaryOf('win'), null);
  const bare = new StudioMcpWatch({ hostFor: () => ({ host: /** @type {*} */ ({}), label: 'x' }), machines: () => ['x'], playtestMachine: () => true, activity: s.activity });
  assert.equal(await bare.check('x'), null);
});

test("the hosts' account read and settings write: local files, with a backup", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-account-'));
  const logs = path.join(dir, 'logs');
  const settings = path.join(dir, 'AssistantSettings');
  fs.mkdirSync(logs);
  fs.mkdirSync(settings);
  fs.writeFileSync(path.join(logs, '0.749_20261205T100000Z_Studio_AAAAA_last.log'), '2026 [FLog::Output] Filepath found: C:\\x\\AssetImporterConfigs/111.ini\n');
  fs.writeFileSync(path.join(logs, '0.749_20261205T110000Z_Studio_BBBBB_last.log'), 'Reading from key https://www.roblox.com/RobloxStudioAuth/accessToken222.\nWebView2 created with user profile ID: 333\n');
  fs.writeFileSync(path.join(logs, '0.749_20261205T120000Z_Studio_CCCCC_last.log'), 'nothing yet\n');
  fs.writeFileSync(path.join(logs, 'player_last.log'), 'user profile ID: 999\n');
  const old = new Date('2026-12-05T10:00:00Z');
  fs.utimesSync(path.join(logs, '0.749_20261205T100000Z_Studio_AAAAA_last.log'), old, old);
  fs.writeFileSync(path.join(settings, '333.json'), OFF);
  const found = await readLocalAccount({ files: fs.promises, logs, settings, logName: /_Studio_[A-Za-z0-9]+_last\.log$/ });
  assert.equal(found.userId, '333', 'the newest log that names an account, its last match');
  assert.equal(found.settings, OFF);
  const busy = { ...fs.promises, readFile: async () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); } };
  await assert.rejects(readLocalAccount({ files: busy, logs, settings, logName: /_Studio_.*_last\.log$/ }), /Assistant settings.*EBUSY/);
  await writeLocalSettings({ files: fs.promises, folder: settings, userId: '333', text: withMcpServerOn(OFF) });
  assert.equal(mcpServerOn(fs.readFileSync(path.join(settings, '333.json'), 'utf8')), true);
  assert.equal(fs.readFileSync(path.join(settings, `333.json${SIGN_IN_ASSISTANT_SETTINGS_BACKUP_SUFFIX}`), 'utf8'), OFF, 'the old file is kept beside it');
  assert.equal(fs.existsSync(path.join(settings, '333.json.part')), false);
  await assert.rejects(writeLocalSettings({ files: fs.promises, folder: settings, userId: '../x', text: '{}' }), /not a Roblox user id/);
  fs.rmSync(dir, { recursive: true, force: true });
});

/** @param {number} port @param {string} route @param {*} body @param {Record<string, string>} headers */
function post(port, route, body, headers) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: route, headers: { 'content-type': 'application/json', ...headers } }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(text || 'null') }));
    });
    req.on('error', reject);
    req.end(data);
  });
}

test("ROJO_PLUGIN_OLD_WINDOW_SEEN_MS: an old plugin's refusal says reason oldPlugin and marks its window for Restart until its requests pass", async (t) => {
  const w = await createRojoWorld({ managerPort: 0 });
  w.studios.add('win:harbor', { name: 'Hollow Game', placeId: 555 }).add('win:obby', { name: 'Obby', placeId: 777 });
  await w.feature.start();
  t.after(() => w.feature.stop());
  const port = w.feature.manager.port();
  const secret = await w.feature.pluginSecrets.issue('win');

  const refused = await post(port, '/api/plugin/report', { studioId: 'win:harbor', placeId: 555 }, {});
  assert.equal(refused.status, 401);
  assert.equal(refused.body.reason, 'oldPlugin');
  assert.equal(refused.body.text, 'This window runs an old plugin. Restart it to sync.');
  assert.equal(refused.body.studioId, 'win:harbor');
  assert.match(refused.body.error, /not one the gateway installed/);
  assert.deepEqual(w.feature.api.pluginProblem('win:harbor'), { reason: 'oldPlugin', text: 'This window runs an old plugin. Restart it to sync.' });
  assert.equal(w.feature.api.pluginProblem('win:obby'), null);
  // No studioId: the one window on its placeId.
  await post(port, '/api/plugin/report', { placeId: 777 }, {});
  assert.ok(w.feature.api.pluginProblem('win:obby'));
  // The picker will not move a sync into it.
  const { project } = w.feature.api.add({ projectPath: w.project('harbor', { name: 'Hollow Game', servePlaceIds: [555] }) });
  const pick = await w.feature.api.pick(project.id, { action: 'move', target_studio_id: 'win:harbor' });
  assert.equal(pick.ok, false);
  assert.equal(pick.reason, 'oldPlugin');
  // Its requests pass once it restarts on the gateway's plugin.
  await post(port, '/api/plugin/report', { studioId: 'win:harbor', placeId: 555 }, { [ROJO_PLUGIN_SECRET_HEADER]: secret });
  assert.equal(w.feature.api.pluginProblem('win:harbor'), null);
  w.clock.advance(ROJO_PLUGIN_OLD_WINDOW_SEEN_MS + 1);
  assert.equal(w.feature.api.pluginProblem('win:obby'), null, 'a window that stopped asking is not marked for good');
});
