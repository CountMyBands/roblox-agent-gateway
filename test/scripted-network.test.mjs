// run_playtest's network option (src/features/scripted/network.js) and the hosts' access to Studio's settings file
// (IncomingReplicationLag in GlobalSettings_13.xml), against fakes: a machine's settings file is a value in memory,
// a copy's Studio is a fake luau. Covers the argument check, the windows (no multi-client start inside another run's
// window), putting the file back when the copy's Studio fails, the post-run check and repair, and a stopped gateway's
// leftover put back from disk. Nothing touches a real machine or file outside a temp dir.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { createNetwork, parseNetwork } from '../src/features/scripted/network.js';
import { lagLiteral, replicationLagIn, swapLocalReplicationLag, withReplicationLag } from '../src/machines/hosts/common.js';
import { PLAYTESTS_SCRIPTED_MACHINE_FAULT_PATTERN, PLAYTESTS_SCRIPTED_NETWORK_LAG_MAX_SECONDS, PLAYTESTS_SCRIPTED_NETWORK_RESTORE_FILE } from '../src/constants/playtests.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agent-gateway-v3-network-'));
const MACHINE_FAULT_PATTERN = new RegExp(PLAYTESTS_SCRIPTED_MACHINE_FAULT_PATTERN);
const SETTINGS = '<roblox>\n<Item class="NetworkSettings">\n<Properties>\n<double name="IncomingReplicationLag">0</double>\n<bool name="PrintJoinSizeBreakdown">false</bool>\n</Properties>\n</Item>\n</roblox>\n';

/** A machine's settings file (value) and a copy's Studio that writes it when set, as Studio does. */
function fakes({ fileValue = 0, hasSetting = true, luauFails = false } = {}) {
  const machine = { value: fileValue, writes: /** @type {number[]} */ ([]) };
  const host = {
    async replicationLag(/** @type {number|null} */ value = null) {
      if (!hasSetting) return { found: false, value: null };
      const before = machine.value;
      if (value !== null) { machine.value = value; machine.writes.push(value); }
      return { found: true, value: before };
    },
  };
  const copies = new Map();
  const luau = async (/** @type {string} */ target, /** @type {string} */ code) => {
    if (luauFails) return { text: 'the copy stopped answering', isError: true };
    const v = Number(/= ([0-9.]+)/.exec(code)?.[1]);
    copies.set(target, v);
    machine.value = v;
    return { text: String(v), isError: false };
  };
  return { machine, host, copies, luau };
}

function make(o = {}, { dataDir, hostFor } = {}) {
  const f = fakes(o);
  const activity = new Activity(createRegistry());
  const windows = [];
  const network = createNetwork({
    activity,
    hostFor: hostFor ?? (() => ({ host: f.host })),
    quietWindow: async (machine, task, label) => { windows.push({ machine, label }); return task(); },
    luau: f.luau,
    ...(dataDir ? { dataDir } : {}),
  });
  return { ...f, activity, network, windows };
}

test('parseNetwork: {incomingReplicationLag} from 0 to the most Studio takes; anything else answers how to call it', () => {
  assert.deepEqual(parseNetwork({ incomingReplicationLag: 0.1 }), { lag: 0.1 });
  assert.deepEqual(parseNetwork({ incomingReplicationLag: 0 }), { lag: 0 });
  assert.deepEqual(parseNetwork({ incomingReplicationLag: PLAYTESTS_SCRIPTED_NETWORK_LAG_MAX_SECONDS }), { lag: PLAYTESTS_SCRIPTED_NETWORK_LAG_MAX_SECONDS });
  for (const bad of [null, 0.1, [], {}, { incomingReplicationLag: -0.1 }, { incomingReplicationLag: PLAYTESTS_SCRIPTED_NETWORK_LAG_MAX_SECONDS + 1 }, { incomingReplicationLag: '0.1' }, { incomingReplicationLag: Number.NaN }, { incomingReplicationLag: 0.1, packetLoss: 0.05 }]) {
    const r = parseNetwork(bad);
    assert.ok('error' in r, JSON.stringify(bad));
    assert.match(r.error, /network takes \{"incomingReplicationLag": seconds\}/);
  }
  assert.match(/** @type {*} */ (parseNetwork({ incomingReplicationLag: 0.1, packetLoss: 0.05 })).error, /not packetLoss/);
});

test('applySolo: the copy plays with the delay, the machine\'s file is back to its value before the window ends', async () => {
  const s = make({ fileValue: 0.05 });
  const r = await s.network.applySolo({ target: 'edu:c1', machine: 'edu', lag: 0.25, label: 'run_playtest Game' });
  assert.deepEqual(r, { machineValue: 0.05 });
  assert.equal(s.copies.get('edu:c1'), 0.25);
  assert.equal(s.machine.value, 0.05, 'the file holds what it held');
  assert.deepEqual(s.windows, [{ machine: 'edu', label: 'run_playtest Game' }], 'inside the launcher\'s quiet window');
  assert.deepEqual(s.network.pending(), {});
  assert.ok(s.activity.list().some((e) => /edu:c1 plays with 0\.25 s of incoming replication lag; Studio's settings on 'edu' stay at 0\.05 s/.test(e.message ?? '')));
});

test('applySolo: a copy that cannot take it fails the run, and the file is still put back', async () => {
  const s = make({ luauFails: true });
  s.machine.value = 0;
  await assert.rejects(s.network.applySolo({ target: 'edu:c1', machine: 'edu', lag: 0.25, label: 'x' }), (e) => /could not set IncomingReplicationLag in edu:c1/.test(e.message) && e.machineValue === 0);
  assert.equal(s.machine.value, 0);
  assert.deepEqual(s.network.pending(), {});
  assert.deepEqual(s.network.active(), { edu: 0 }, 'the copy may hold the delay: tracked until restore');
  await s.network.restore({ target: 'edu:c1', copy: 'edu:c1', machine: 'edu', value: 0, label: 'x', solo: true });
  assert.deepEqual(s.network.active(), {});
});

test("applySolo: Studio writing the delay to the file again just after it is put back (mac_book 2026-12-10, run_f095fadb) doesn't fail the run or leave the machine lagged", async () => {
  const s = make();
  // The copy's Studio writes its settings a moment late: the first put-back after it took the delay is overwritten.
  const write = s.host.replicationLag.bind(s.host);
  let late = true;
  s.host.replicationLag = async (value = null) => {
    const r = await write(value);
    if (value !== null && late && s.copies.get('mac_book:c1') > 0) { late = false; s.machine.value = s.copies.get('mac_book:c1'); }
    return r;
  };
  const r = await s.network.applySolo({ target: 'mac_book:c1', machine: 'mac_book', lag: 0.2, label: 'run_playtest Game' });
  assert.deepEqual(r, { machineValue: 0 });
  assert.equal(s.copies.get('mac_book:c1'), 0.2, 'the copy plays with the delay');
  assert.equal(s.machine.value, 0.2, 'Studio wrote it again');
  assert.deepEqual(s.network.pending(), { mac_book: 0 }, 'the put-back is still owed');
  assert.ok(s.activity.list().some((e) => /still holds IncomingReplicationLag 0\.2, not 0 \(Studio wrote it again after it was put back\)/.test(e.message ?? '')));
  // A Studio starting there meanwhile finds the file put back.
  await s.network.beforeStart('mac_book');
  assert.equal(s.machine.value, 0);
  assert.deepEqual(s.network.pending(), {});
  // A second run on the machine takes 0 as its value, not a delay the first copy's Studio wrote.
  s.machine.value = 0.2;
  const second = await s.network.applySolo({ target: 'mac_book:c2', machine: 'mac_book', lag: 0.15, label: 'run_playtest Other' });
  assert.deepEqual(second, { machineValue: 0 });
  assert.equal(s.machine.value, 0);
  // After the runs the copies go back and the file is checked.
  await s.network.restore({ target: 'mac_book:c1', copy: 'mac_book:c1', machine: 'mac_book', value: 0, label: 'run_playtest Game', solo: true });
  await s.network.restore({ target: 'mac_book:c2', copy: 'mac_book:c2', machine: 'mac_book', value: 0, label: 'run_playtest Other', solo: true });
  assert.equal(s.machine.value, 0);
  assert.deepEqual([s.copies.get('mac_book:c1'), s.copies.get('mac_book:c2')], [0, 0]);
  assert.deepEqual(s.network.active(), {});
});

test('beforeStart: a put-back still owed (a failed check after a run) is done before the next Studio starts there', async () => {
  const s = make();
  // The post-run put-back could not be confirmed: the file says 0.2, 0 is owed.
  const write = s.host.replicationLag.bind(s.host);
  let stuck = true;
  s.host.replicationLag = async (value = null) => { const r = await write(value); if (value !== null && stuck) { stuck = false; s.machine.value = 0.2; } return r; };
  s.machine.value = 0.2;
  await assert.rejects(s.network.restore({ target: null, copy: 'mac_book:c1', machine: 'mac_book', value: 0, label: 'x', solo: true }), /still holds IncomingReplicationLag 0\.2, not 0/);
  assert.deepEqual(s.network.pending(), { mac_book: 0 });
  assert.deepEqual(s.network.active(), {});
  await s.network.beforeStart('mac_book');
  assert.equal(s.machine.value, 0);
  assert.deepEqual(s.network.pending(), {});
});

test('a machine that cannot change Studio\'s settings file is a machine fault (the share goes elsewhere)', async () => {
  const none = make({}, { hostFor: () => ({ problem: { summary: 'machine is down' } }) });
  await assert.rejects(none.network.ready('de'), (e) => /'de' cannot emulate network delay: machine is down/.test(e.message) && MACHINE_FAULT_PATTERN.test(e.message));
  const old = make({}, { hostFor: () => ({ host: {} }) });
  await assert.rejects(old.network.ready('de'), (e) => /update the app there/.test(e.message) && MACHINE_FAULT_PATTERN.test(e.message));
  const unset = make({ hasSetting: false });
  await assert.rejects(unset.network.ready('de'), (e) => /has no IncomingReplicationLag \(open Studio there once\)/.test(e.message) && MACHINE_FAULT_PATTERN.test(e.message));
});

test('withSpawn: the file holds the delay only while the multi-client test starts; a test without delay never starts inside that window', async () => {
  const s = make({ fileValue: 0 });
  let release = () => {};
  const gate = new Promise((r) => { release = () => r(undefined); });
  const seen = [];
  const lagged = s.network.withSpawn({ machine: 'edu', lag: 0.5, label: 'a', copy: 'edu:m' }, async () => { seen.push(['lagged starts', s.machine.value]); await gate; return 'joined'; });
  await new Promise((r) => setTimeout(r, 5));
  const plain = s.network.starting('edu', async () => { seen.push(['plain starts', s.machine.value]); return 'ok'; });
  const elsewhere = s.network.starting('mac', async () => { seen.push(['other machine starts', null]); });
  await elsewhere;
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(seen, [['lagged starts', 0.5], ['other machine starts', null]], 'the plain start waits for the window');
  release();
  assert.deepEqual(await lagged, { value: 'joined', machineValue: 0 });
  assert.equal(await plain, 'ok');
  assert.deepEqual(seen[2], ['plain starts', 0], 'it starts with the file back');
  assert.equal(s.machine.value, 0);
});

test('windows on one machine take turns; a spawn that throws still puts the file back', async () => {
  const s = make({ fileValue: 0 });
  await assert.rejects(s.network.withSpawn({ machine: 'edu', lag: 1, label: 'a', copy: 'edu:m' }, async () => { throw new Error('the test did not start'); }), /did not start/);
  assert.equal(s.machine.value, 0);
  const order = [];
  await Promise.all([
    s.network.withSpawn({ machine: 'edu', lag: 1, label: 'a', copy: 'edu:m' }, async () => { order.push(['a', s.machine.value]); await new Promise((r) => setTimeout(r, 10)); order.push(['a end', s.machine.value]); }),
    s.network.applySolo({ target: 'edu:c2', machine: 'edu', lag: 2, label: 'b' }).then(() => order.push(['b', s.machine.value])),
  ]);
  assert.deepEqual(order, [['a', 1], ['a end', 1], ['b', 0]]);
  assert.equal(s.copies.get('edu:c2'), 2);
});

test('restore: the copy\'s own value back and the file checked; a file something wrote since is put back as a Decision', async () => {
  const s = make({ fileValue: 0 });
  await s.network.applySolo({ target: 'edu:c1', machine: 'edu', lag: 0.25, label: 'run_playtest Game' });
  assert.deepEqual(await s.network.restore({ target: 'edu:c1', copy: 'edu:c1', machine: 'edu', value: 0, label: 'run_playtest Game', solo: true }), { copy: 0, file: 0, repaired: false });
  assert.equal(s.copies.get('edu:c1'), 0, 'a copy kept open would play without delay');
  // Something (the copy's Studio saving its settings) wrote the delay to the file mid-run.
  s.machine.value = 0.25;
  const r = await s.network.restore({ target: null, copy: 'edu:c1', machine: 'edu', value: 0, label: 'run_playtest Game', solo: false });
  assert.deepEqual(r, { copy: null, file: 0, repaired: true, held: 0.25 });
  assert.equal(s.machine.value, 0);
  const d = s.activity.list().find((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_NETWORK_KEEPS_MACHINE_FILE');
  assert.match(d.summary, /run_playtest Game: Studio's settings on 'edu' held IncomingReplicationLag 0\.25 s after the run; put back to 0 s/);
});

test('a gateway stopped inside a window: the value it was to put back is on disk and goes back when the machine is there again', async () => {
  const dataDir = tmp();
  const s = make({ fileValue: 0 }, { dataDir });
  // The copy's Studio never answers: the gateway stops while the window waits on it, the file holding the delay.
  const stuck = make({ fileValue: 0 }, { dataDir });
  stuck.machine.value = 0;
  let saw;
  const hang = createNetwork({
    activity: stuck.activity,
    hostFor: () => ({ host: stuck.host }),
    quietWindow: async (_m, task) => task(),
    luau: async () => { stuck.machine.value = 0.5; saw = JSON.parse(fs.readFileSync(path.join(dataDir, PLAYTESTS_SCRIPTED_NETWORK_RESTORE_FILE), 'utf8')); return new Promise(() => {}); },
    dataDir,
  });
  void hang.applySolo({ target: 'edu:c1', machine: 'edu', lag: 0.5, label: 'x' });
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(saw, { edu: 0 }, 'on disk before the copy took the delay');
  // The next gateway starts with the machine's file at 0.5 and puts it back.
  const next = make({ fileValue: 0.5 }, { dataDir });
  assert.deepEqual(next.network.pending(), { edu: 0 });
  assert.deepEqual(await next.network.recover(), []);
  assert.equal(next.machine.value, 0);
  assert.equal(fs.existsSync(path.join(dataDir, PLAYTESTS_SCRIPTED_NETWORK_RESTORE_FILE)), false);
  assert.ok(next.activity.list().some((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_NETWORK_KEEPS_MACHINE_FILE' && /back to 0 s: .*the gateway stopped, or the machine could not be reached/.test(e.summary)));
  assert.deepEqual(s.network.pending(), {});
});

test('restore: a machine that dropped as the run ended is put back once it is there again', async () => {
  const dataDir = tmp();
  const f = fakes({ fileValue: 0 });
  let there = true;
  const s = make({}, { dataDir, hostFor: () => (there ? { host: f.host } : { problem: 'down' }) });
  await s.network.applySolo({ target: 'edu:c1', machine: 'edu', lag: 0.25, label: 'run_playtest Game' });
  assert.deepEqual(s.network.pending(), {});
  // The copy's Studio wrote the delay again, then the machine's link dropped before the run could put it back.
  f.machine.value = 0.25;
  there = false;
  await assert.rejects(s.network.restore({ target: null, copy: 'edu:c1', machine: 'edu', value: 0, label: 'run_playtest Game', solo: true }), /cannot emulate network delay/);
  assert.deepEqual(s.network.active(), {}, 'no run plays with the delay there now');
  assert.deepEqual(s.network.pending(), { edu: 0 });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataDir, PLAYTESTS_SCRIPTED_NETWORK_RESTORE_FILE), 'utf8')), { edu: 0 }, 'on disk, for a gateway that restarts first');
  there = true;
  assert.deepEqual(await s.network.recover(), []);
  assert.equal(f.machine.value, 0);
  assert.deepEqual(s.network.pending(), {});
});

test('recover: a machine that is not there keeps its value waiting', async () => {
  const dataDir = tmp();
  fs.writeFileSync(path.join(dataDir, PLAYTESTS_SCRIPTED_NETWORK_RESTORE_FILE), JSON.stringify({ mac_book: 0.1 }));
  const s = make({}, { dataDir, hostFor: () => ({ problem: 'down' }) });
  assert.deepEqual(await s.network.recover(), ['mac_book']);
  assert.ok(fs.existsSync(path.join(dataDir, PLAYTESTS_SCRIPTED_NETWORK_RESTORE_FILE)));
});

test('an unreadable restore file prevents a new delay replacing the saved values', async () => {
  const dataDir = tmp();
  const file = path.join(dataDir, PLAYTESTS_SCRIPTED_NETWORK_RESTORE_FILE);
  fs.writeFileSync(file, '{broken');
  const s = make({}, { dataDir });
  await assert.rejects(s.network.applySolo({ target: 'agent:c', machine: 'agent', lag: 0.25, label: 'test' }), /will not overwrite/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{broken');
  assert.deepEqual(s.machine.writes, []);
});

test('settings file helpers: read the delay, change only its value, write in one move', async () => {
  assert.equal(replicationLagIn(SETTINGS), 0);
  assert.equal(replicationLagIn(SETTINGS.replace('>0<', '>0.12299999999999999822<')), 0.123);
  assert.equal(replicationLagIn('<roblox/>'), null);
  const changed = /** @type {string} */ (withReplicationLag(SETTINGS, 0.25));
  assert.equal(changed, SETTINGS.replace('<double name="IncomingReplicationLag">0</double>', '<double name="IncomingReplicationLag">0.25</double>'));
  assert.equal(withReplicationLag('<roblox/>', 1), null);
  for (const bad of [-1, Number.NaN, '', null, true, 'x']) assert.throws(() => lagLiteral(bad), /not a number of seconds/);
  assert.equal(lagLiteral(0.1), '0.1');

  const dir = tmp();
  const file = path.join(dir, 'GlobalSettings_13.xml');
  fs.writeFileSync(file, SETTINGS);
  const files = fs.promises;
  assert.deepEqual(await swapLocalReplicationLag({ files, file, value: null }), { found: true, value: 0 });
  assert.equal(fs.readFileSync(file, 'utf8'), SETTINGS, 'a read leaves it as it was');
  assert.deepEqual(await swapLocalReplicationLag({ files, file, value: 0.5 }), { found: true, value: 0 });
  assert.equal(fs.readFileSync(file, 'utf8'), changed.replace('0.25', '0.5'));
  assert.equal(fs.existsSync(`${file}.part`), false);
  assert.deepEqual(await swapLocalReplicationLag({ files, file: path.join(dir, 'none.xml'), value: 1 }), { found: false, value: null });

});

test('beforeStart: while a copy plays with the delay on a machine, a Studio start there finds the file put back (a Decision); otherwise it reads nothing', async () => {
  const s = make({ fileValue: 0 });
  let reads = 0;
  const host = s.host;
  const counting = { async replicationLag(v = null) { reads++; return host.replicationLag(v); } };
  const n = createNetwork({ activity: s.activity, hostFor: () => ({ host: counting }), quietWindow: async (_m, t) => t(), luau: s.luau });
  await n.beforeStart('edu');
  assert.equal(reads, 0, 'no run plays with delay: nothing read');
  await n.applySolo({ target: 'edu:c1', machine: 'edu', lag: 0.2, label: 'a' });
  await n.applySolo({ target: 'edu:c2', machine: 'edu', lag: 0.4, label: 'b' });
  assert.deepEqual(n.active(), { edu: 0 });
  // The copy's Studio saves its settings mid-Play (EDU 2026-12-10).
  s.machine.value = 0.2;
  await n.beforeStart('edu');
  assert.equal(s.machine.value, 0);
  assert.ok(s.activity.list().some((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_NETWORK_KEEPS_MACHINE_FILE' && /held IncomingReplicationLag 0\.2 s \(a copy playing with network delay wrote them\); put back to 0 s before a Studio starts there/.test(e.summary)));
  // A multi-client test without delay starting there checks it too.
  s.machine.value = 0.4;
  await n.starting('edu', async () => { assert.equal(s.machine.value, 0, 'put back before its Studios start'); });
  // One copy's run ends: the other still plays with the delay. A restore for a copy that never took it changes nothing.
  await n.restore({ target: 'edu:c1', copy: 'edu:c1', machine: 'edu', value: 0, label: 'a', solo: true });
  await n.restore({ target: null, copy: 'edu:never', machine: 'edu', value: 0, label: 'x', solo: false });
  assert.deepEqual(n.active(), { edu: 0 });
  await n.restore({ target: 'edu:c2', copy: 'edu:c2', machine: 'edu', value: 0, label: 'b', solo: true });
  assert.deepEqual(n.active(), {});
  const before = reads;
  await n.beforeStart('edu');
  assert.equal(reads, before, 'no run left: nothing read');
});

test('beforeStart never stops a start: a file it cannot read is an Activity line', async () => {
  const s = make({ fileValue: 0 });
  await s.network.applySolo({ target: 'edu:c1', machine: 'edu', lag: 0.2, label: 'a' });
  const broken = createNetwork({ activity: s.activity, hostFor: () => ({ problem: 'link down' }), quietWindow: async (_m, t) => t(), luau: s.luau });
  await broken.beforeStart('edu');
  await s.network.beforeStart('mac_book');
  s.host.replicationLag = async () => { throw new Error('link down'); };
  await s.network.beforeStart('edu');
  assert.ok(s.activity.list().some((e) => /could not check Studio's settings on 'edu' before a Studio starts: link down/.test(e.message ?? '')));
});
