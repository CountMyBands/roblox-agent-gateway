// The sign-in watch (src/features/signIn): Studio's own log lines say whether a machine is signed in; and Studio's MCP
// switch on a playtest machine, in the whole gateway with mock Studio MCPs and fake place hosts. Never a real Studio,
// machine or settings file.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createFakeWorld } from '../src/machines/placeHostFake.js';
import { createFeature as createSignIn } from '../src/features/signIn/index.js';
import { mcpServerOn } from '../src/features/signIn/studioMcp.js';
import { SIGN_IN_SIGNED_OUT_CHECK_EVERY_MS } from '../src/constants/signIn.js';
import { appMachine, mockMachine, startGateway, waitFor } from './helpers.mjs';

async function setup(o = {}) {
  const w = await createFakeWorld(o);
  const changes = [];
  const feature = createSignIn({ ...w, now: w.clock.now, deps: { placeHost: w.placeHost, onSignInChange: (c) => changes.push(c), ...o.deps } });
  return { ...w, feature, watch: feature.watch, changes };
}

test('a login dialog marks the machine signed out, records an event and calls the listener; a success clears it', async () => {
  const s = await setup();
  s.hosts.get('agent').logSignIn('dialog');
  assert.equal(await s.watch.problemNow('agent'), 'Studio on agent is signed out: sign in');
  assert.equal(s.watch.stateOf('agent'), 'signed_out');
  assert.equal(s.changes.at(-1).state.state, 'signed_out');
  assert.ok(s.activity.list().some((e) => e.type === 'sign-in' && e.machine === 'agent' && /showed its login dialog/.test(e.message)));
  const out = s.watch.signedOut();
  assert.equal(out[0].machine, 'agent');
  assert.match(out[0].fix, /Open Roblox Studio on agent label and sign in\. The gateway checks again every 30 s/);
  s.clock.advance(1000);
  s.hosts.get('agent').logSignIn('success');
  s.clock.advance(SIGN_IN_SIGNED_OUT_CHECK_EVERY_MS);
  assert.equal(await s.watch.problemNow('agent'), null);
  assert.equal(s.watch.stateOf('agent'), 'signed_in');
  assert.ok(s.activity.list().some((e) => e.type === 'sign-in' && /signed in again/.test(e.message)));
});

// ---------------------------------------------------------------- Studio's MCP switch (studioMcp.js)
// Studio MCP lists its tools with no Studio connected to it, so only its own Studio list says one is
// (SIGN_IN_STUDIO_MCP_WORKING_WINS).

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
