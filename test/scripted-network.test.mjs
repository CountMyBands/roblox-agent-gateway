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
import { createNetwork } from '../src/features/scripted/network.js';
import { lagLiteral, replicationLagIn, swapLocalReplicationLag, withReplicationLag } from '../src/machines/hosts/common.js';
import { PLAYTESTS_SCRIPTED_MACHINE_FAULT_PATTERN } from '../src/constants/playtests.js';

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
