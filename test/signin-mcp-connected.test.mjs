// Studio's MCP switch on a playtest machine reached through its app, in the whole gateway: Studio MCP lists its tools
// with no Studio connected to it, so only its own Studio list says one is (SIGN_IN_STUDIO_MCP_WORKING_WINS). Mock
// Studio MCP and fake place hosts only: never a real Studio, machine or settings file.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mcpServerOn } from '../src/features/signIn/studioMcp.js';
import { appMachine, mockMachine, startGateway, waitFor } from './helpers.mjs';

const OFF = '{\n    "AssistantSkillsCloudMigrated": true\n}';
const HOUR_S = 3600;
const stamp = (at) => new Date(at).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

/** A Windows PC where one Studio has been open for an hour and a newer one names an account whose switch is off. */
function pc(userId) {
  const host = {
    os: 'windows', remote: false, writes: [], settings: OFF,
    listStudioProcesses: async () => [{ pid: 4001, age: HOUR_S, session: 1, title: null, commandLine: 'RobloxStudioBeta.exe', placeId: null, universeId: null, file: null }],
    readStudioAccount: async () => ({ userId, log: `0.751.0.1_${stamp(Date.now() - 60_000)}_Studio_ABC12_last.log`, settings: host.settings }),
    writeAssistantSettings: async (id, text) => { host.writes.push({ id, text }); host.settings = text; },
    scanSignIn: async () => '',
  };
  return host;
}

test('a playtest machine whose Studio MCP lists its tools with no Studio connected gets the switch turned on; one with a Studio connected is never written to (2027-01-01)', async (t) => {
  const igloo = pc('10000000021');
  const orchard = pc('10000000022');
  const mode = (target) => ({ rule: 'machines.mode', value: 'playtest', scope: 'machine', target });
  const s = await startGateway([
    mockMachine('harbor'),
    appMachine('igloo', { MOCK_STUDIOS: '[]' }, { os: 'windows', placeHost: igloo }),
    appMachine('orchard', { MOCK_STUDIOS: '[{"id":"alpha","name":"Alpha"}]' }, { os: 'windows', placeHost: orchard }),
  ], { values: [mode('igloo'), mode('orchard')] });
  t.after(() => s.close());
  const watch = s.gw.features.signIn.studioMcp;
  for (const id of ['igloo', 'orchard']) {
    const b = s.gw.backends.get(id);
    assert.ok(b.state === 'connected' && b.toolsFrom === 'live' && b.tools.length > 0, `${id} lists its tools`);
    await watch.check(id, { maxAgeMs: 0 });
  }
  assert.deepEqual(igloo.writes.map((w) => w.id), ['10000000021'], 'no Studio is connected there: turned on');
  assert.equal(mcpServerOn(igloo.settings), true);
  assert.equal(watch.summaryOf('igloo')?.mcpServer, 'on');
  assert.equal(watch.alertOf('igloo'), null);
  assert.deepEqual(orchard.writes, [], 'a Studio is connected there: its settings are left alone');
  assert.equal(watch.alertOf('orchard'), null);
  assert.equal(watch.summaryOf('orchard')?.mcpServer, 'on');
  // Both are in the Studio link log, which a restart keeps.
  const log = () => { try { return fs.readFileSync(path.join(s.dataDir, 'logs', 'studio-link.jsonl'), 'utf8'); } catch { return ''; } };
  await waitFor(() => /Turned on Studio's MCP server for user 10000000021 on igloo label/.test(log()) && /user 10000000022 on orchard label; the file is left alone/.test(log()), undefined, 'the log lines');
});
