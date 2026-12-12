// The sign-in watch (src/features/signIn): Studio's own log lines say whether
// a machine is signed in; the state persists and a restart checks it again.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createFakeWorld } from '../src/machines/placeHostFake.js';
import { createFeature as createSignIn } from '../src/features/signIn/index.js';
import { parseSignInScan, signInStateFrom, signedOutMessage } from '../src/features/signIn/scan.js';
import { SIGN_IN_CHECK_EVERY_MS, SIGN_IN_LOG_READ_EVERY_MS, SIGN_IN_SIGNED_OUT_CHECK_EVERY_MS, SIGN_IN_STUDIO_MCP_CHECK_EVERY_MS } from '../src/constants/signIn.js';

async function setup(o = {}) {
  const w = await createFakeWorld(o);
  const changes = [];
  const feature = createSignIn({ ...w, now: w.clock.now, deps: { placeHost: w.placeHost, onSignInChange: (c) => changes.push(c), ...o.deps } });
  return { ...w, feature, watch: feature.watch, changes };
}

test('the scan output is parsed into events; the newest wins and a success wins a tie', () => {
  const out = [
    'LOG 0.700_2_Studio_X_last.log',
    'PLACE -localPlaceFile /Users/t/.rag/places/harbor-20261204-120000.rbxl',
    '2026-12-04T03:07:00.100Z,1 [FLog::StudioKeyEvents] show login dialog [start]',
    'LOG 0.700_1_Studio_Y_last.log',
    '2026-12-04T03:00:00Z,1 [FLog::StudioKeyEvents] login [end][success]',
    'noise without a time',
  ].join('\r\n');
  const logs = parseSignInScan(out);
  assert.equal(logs.length, 2);
  assert.equal(logs[0].place, '/Users/t/.rag/places/harbor-20261204-120000.rbxl');
  const state = signInStateFrom(logs);
  assert.equal(state.state, 'signed_out');
  assert.equal(state.log, '0.700_2_Studio_X_last.log');
  const tie = signInStateFrom([{ log: 'a', place: null, events: [{ at: 5, kind: 'dialog' }] }, { log: 'b', place: null, events: [{ at: 5, kind: 'success' }] }]);
  assert.equal(tie.state, 'signed_in');
  assert.equal(signInStateFrom([]).state, 'unknown');
  assert.equal(signedOutMessage('agent'), 'Studio on agent is signed out: sign in');
});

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

test('SIGN_IN_SIGNED_OUT_NEEDS_OPEN_STUDIO: a sign-out says whether a Studio is running there; launches are refused either way (edu, 2026-12-07)', async () => {
  const s = await setup();
  const host = s.hosts.get('agent');
  host.logSignIn('dialog');
  await s.watch.check('agent', { maxAgeMs: 0 });
  assert.equal(s.watch.summary().agent.studioOpen, false, 'the login dialog was in the log of a Studio that has closed');
  assert.equal(await s.watch.problemNow('agent'), 'Studio on agent is signed out: sign in', 'the next Studio would open on the login dialog');
  host.addProcess({ placeId: 5 }, 60);
  await s.watch.check('agent', { maxAgeMs: 0 });
  assert.equal(s.watch.summary().agent.studioOpen, true);
});

test('a check that finds no sign-in events keeps a known state; a failed scan keeps it too', async () => {
  const s = await setup();
  s.hosts.get('agent').logSignIn('dialog');
  await s.watch.check('agent', { maxAgeMs: 0 });
  s.hosts.get('agent').logs = [];
  await s.watch.check('agent', { maxAgeMs: 0 });
  assert.equal(s.watch.stateOf('agent'), 'signed_out');
  s.hosts.get('agent').failures.scanSignIn = new Error('ssh down');
  const st = await s.watch.check('agent', { maxAgeMs: 0 });
  assert.equal(st.state, 'signed_out');
  assert.equal(st.error, 'ssh down');
});

test('state persists; after a restart a signed-out machine stays refused until checked again', async () => {
  const s = await setup();
  s.hosts.get('agent').logSignIn('dialog');
  await s.watch.check('agent', { maxAgeMs: 0 });
  const saved = JSON.parse(fs.readFileSync(path.join(s.dataDir, 'sign-in.json'), 'utf8'));
  assert.equal(saved.machines.agent.state, 'signed_out');
  const again = createSignIn({ ...s, now: s.clock.now, deps: { placeHost: s.placeHost } }).watch;
  assert.equal(again.problem('agent'), 'Studio on agent is signed out: sign in', 'loaded state refuses at once');
  assert.equal(again.states.get('agent').checkedAt, 0, 'loaded as never checked');
  s.hosts.get('agent').logs = [];
  s.clock.advance(1000);
  s.hosts.get('agent').logSignIn('success');
  assert.equal(await again.problemNow('agent'), null, 'checked again before a launch');
});

test('the v2 import seeds the state when there is no file yet', async () => {
  const s = await setup({ deps: { signInSeed: [{ machine: 'agent', state: 'signed_out', since: '2026-12-03T04:06:00Z', at: '2026-12-03T04:06:00Z' }] } });
  assert.equal(s.watch.problem('agent'), 'Studio on agent is signed out: sign in');
  assert.equal(s.watch.summary().agent.since, '2026-12-03T04:06:00.000Z');
});

test('the routine round checks connected machines on their own schedule', async () => {
  const s = await setup({ machines: [{ id: 'win' }, { id: 'agent', os: 'mac', remote: true }, { id: 'igloo', state: 'down' }] });
  const scans = { win: 0, agent: 0, igloo: 0 };
  for (const [id, host] of s.hosts) { const orig = host.scanSignIn.bind(host); host.scanSignIn = async () => { scans[id]++; return orig(); }; }
  s.hosts.get('agent').logSignIn('dialog');
  s.hosts.get('win').logSignIn('success');
  await s.watch.tick();
  assert.deepEqual(scans, { win: 1, agent: 1, igloo: 0 }, 'a down machine is not checked');
  s.clock.advance(SIGN_IN_SIGNED_OUT_CHECK_EVERY_MS);
  await s.watch.tick();
  assert.deepEqual(scans, { win: 1, agent: 2, igloo: 0 }, 'a signed-out machine is checked sooner');
  s.clock.advance(SIGN_IN_CHECK_EVERY_MS);
  await s.watch.tick();
  assert.deepEqual(scans, { win: 2, agent: 3, igloo: 0 });
});

test('there is always a watch (SIGN_IN_ENABLED), and the feature adds no agent tools', async () => {
  const s = await setup();
  assert.ok(s.watch);
  assert.deepEqual(s.feature.tools, []);
});

test('playtests.robloxAccount: wrong() compares the account Studio last ran as with the one set; empty or not read yet is no problem; wrongNow reads first', async () => {
  const s = await setup({ values: { machines: { agent: { 'playtests.robloxAccount': 'right' } } } });
  const { account, studioMcp } = s.feature;
  assert.equal(account.wrong('agent'), null, 'nothing read yet');
  studioMcp.states.set('agent', { userId: '42', account: 'Other (@other)' });
  assert.deepEqual(account.wrong('agent'), { account: 'Other (@other)', expected: 'right', userId: '42' });
  assert.equal(account.wrong('win'), null, 'no account set there');
  let reads = 0;
  studioMcp.check = async () => { reads += 1; studioMcp.states.set('agent', { userId: '7', account: '@Right' }); return null; };
  assert.equal(await account.wrongNow('agent', { fresh: true }), null, 'read again: now the right account');
  assert.equal(reads, 1);
  assert.equal(await account.wrongNow('win'), null);
  assert.equal(reads, 1, 'no account set: nothing read');
  assert.equal(s.watch.wrongAccountNow !== null, true, 'launches read it first (problemNow)');
});

// ---------------------------------------------------------------- one Studio-log reader (logReader.js)

/** Counts each machine's host reads. */
function countReads(hosts) {
  const counts = {};
  for (const [id, host] of hosts) {
    counts[id] = { scanSignIn: 0, readStudioAccount: 0, listStudioProcesses: 0 };
    for (const method of Object.keys(counts[id])) {
      const orig = host[method].bind(host);
      host[method] = async (...args) => { counts[id][method]++; return orig(...args); };
    }
  }
  return counts;
}

test('one Studio-log reader: a round reads each machine once and hands it to both watches (sign-in and the MCP switch)', async () => {
  const s = await setup({ machines: [{ id: 'win' }, { id: 'agent', os: 'mac', remote: true }], deps: { fetch: null } });
  const mac = s.hosts.get('agent');
  mac.logSignIn('dialog');
  mac.addProcess({ placeId: 5 }, 60);
  mac.account = { userId: '10000000001', settings: { 10000000001: '{"mcp-server": {"enabled": true}}' } };
  const counts = countReads(s.hosts);
  await s.feature.reader.round();
  assert.deepEqual(counts.agent, { scanSignIn: 1, readStudioAccount: 1, listStudioProcesses: 1 }, 'the Studio list both use is read once');
  assert.equal(s.watch.stateOf('agent'), 'signed_out');
  assert.equal(s.watch.summary().agent.studioOpen, true, 'sign-in had the shared Studio list');
  assert.equal(s.feature.studioMcp.summaryOf('agent').mcpServer, 'on', 'the MCP switch had the same round');
  assert.ok(s.activity.list().some((e) => e.type === 'sign-in' && e.machine === 'agent' && /showed its login dialog/.test(e.message)), 'the same Activity entry as before');
  // A check outside a round reads fresh.
  await s.watch.check('agent', { maxAgeMs: 0 });
  assert.equal(counts.agent.scanSignIn, 2);
  assert.equal(counts.agent.listStudioProcesses, 2);
});

test('one Studio-log reader: one timer; each watch keeps its own cadence (SIGN_IN_LOG_READ_EVERY_MS rounds, the MCP switch every SIGN_IN_STUDIO_MCP_CHECK_EVERY_MS)', async () => {
  const s = await setup({ machines: [{ id: 'win' }], deps: { fetch: null } });
  const win = s.hosts.get('win');
  win.logSignIn('dialog');
  win.addProcess({ placeId: 5 }, 60);
  win.account = { userId: '10000000002', settings: { 10000000002: '{"mcp-server": {"enabled": true}}' } };
  const counts = countReads(s.hosts);
  assert.equal(s.watch.everyMs, SIGN_IN_LOG_READ_EVERY_MS, 'sign-in comes every round');
  assert.equal(s.feature.studioMcp.everyMs, SIGN_IN_STUDIO_MCP_CHECK_EVERY_MS);
  const rounds = SIGN_IN_STUDIO_MCP_CHECK_EVERY_MS / SIGN_IN_LOG_READ_EVERY_MS;
  for (let i = 1; i <= rounds * 2; i++) {
    s.clock.advance(SIGN_IN_LOG_READ_EVERY_MS);
    await s.feature.reader.tick();
    assert.equal(counts.win.scanSignIn, i, `round ${i}: the signed-out machine is read every round`);
    assert.equal(counts.win.readStudioAccount, Math.floor(i / rounds), `round ${i}: the MCP switch only every ${rounds} rounds`);
  }
  s.feature.start();
  assert.ok(s.feature.reader.timer, 'the reader holds the one timer');
  assert.ok(!('timer' in s.watch) && !('timer' in s.feature.studioMcp), 'the watches have none');
  s.feature.stop();
  assert.equal(s.feature.reader.timer, null);
  await s.feature.reader.tick();
  assert.equal(counts.win.scanSignIn, rounds * 2, 'stopped: no more rounds');
});
