// Devices health (2026-12-05): Studio's MCP server switch per Roblox account
// (src/features/signIn/studioMcp.js, the hosts' account read and settings
// write), and the plugin API's "old plugin" reason (rojo manager.js). Fakes
// and temp folders only: no Studio, no machine, no network.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFakeWorld } from '../src/machines/placeHostFake.js';
import { StudioMcpWatch, mcpServerOn, withMcpServerOn } from '../src/features/signIn/studioMcp.js';
import { readLocalAccount, writeLocalSettings } from '../src/machines/hosts/common.js';
import { SIGN_IN_ASSISTANT_SETTINGS_BACKUP_SUFFIX } from '../src/constants/signIn.js';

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
