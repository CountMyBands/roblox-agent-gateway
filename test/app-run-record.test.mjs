// The app's run record (app/runRecord.js, APP_RUN_RECORD) and the launcher that keeps the app out of the starting
// shell's job object (scripts/start-app.mjs, APP_START_WINDOWS_VIA_WMI). No process starts: the runners are fakes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRunRecord, lastRunFailure, lastRunLine, memoryNow } from '../app/runRecord.js';
import { APP_RUN_RECORD_HEAP_NEAR_LIMIT } from '../src/constants/app.js';
import { decodePowerShell } from '../src/machines/hosts/common.js';
import { START_MARK, cleanEnv, commandLine, psStartApp, startApp, startResult, startVerdict, startedText, waitForStart } from '../scripts/start-app.mjs';

/** An in-memory file for the record. */
function memFile() {
  const files = { text: /** @type {string|null} */ (null), readFileSync() { if (this.text === null) throw new Error('ENOENT'); return this.text; }, writeFileSync(_f, t) { this.text = String(t); } };
  return files;
}

test('run record: begin, alive, end; an ended run is not reported; begin after end starts over', () => {
  let t = Date.parse('2026-12-12T17:00:00.000Z');
  const files = memFile();
  const r = createRunRecord({ file: 'x', pid: 42, version: '3.0.213', now: () => t, memory: () => ({ rssMb: 500, heapUsedMb: 200, heapLimitMb: 4096 }), files });
  assert.equal(r.previous(), null, 'nothing yet');
  r.begin('hub');
  t += 60_000;
  r.alive();
  const run = JSON.parse(files.text);
  assert.equal(run.startedAt, '2026-12-12T17:00:00.000Z');
  assert.equal(run.aliveAt, '2026-12-12T17:01:00.000Z');
  r.ready();
  assert.equal(JSON.parse(files.text).readyAt, '2026-12-12T17:01:00.000Z', 'the start finished');
  r.end('stop', 'npm run update');
  r.exit(0);
  const ended = JSON.parse(files.text);
  assert.deepEqual(ended.stopped, { at: '2026-12-12T17:01:00.000Z', how: 'stop', by: 'npm run update' });
  assert.equal(ended.exited, undefined, 'the exit after a stop changes nothing');
  assert.equal(lastRunLine(ended), null);
  t += 60_000;
  r.alive();
  assert.equal(JSON.parse(files.text).aliveAt, '2026-12-12T17:01:00.000Z', 'no sign of life after the stop');
});

test('run record: a write that fails and a memory read that throws never stop the app', () => {
  const r = createRunRecord({ file: 'x', pid: 1, version: 'v', memory: () => { throw new Error('no'); }, files: { readFileSync: () => '{not json', writeFileSync: () => { throw new Error('EPERM'); } } });
  assert.equal(r.previous(), null, 'a broken file reads as none');
  r.begin('device'); r.alive(); r.end('quit', 'the tray menu'); r.exit(1);
});

test('lastRunLine: killed from outside, out of memory, exited by itself', () => {
  const base = { pid: 13352, version: '3.0.213', mode: 'hub', startedAt: '2026-12-12T16:06:14.359Z', aliveAt: '2026-12-12T17:24:14.000Z' };
  const killed = lastRunLine({ ...base, memory: { rssMb: 610, heapUsedMb: 380, heapLimitMb: 4096 } });
  assert.match(killed, /^The app before this one \(pid 13352, 3\.0\.213, started 2026-12-12T16:06:14\.359Z\) ended without stopping\. Its last sign of life was at 2026-12-12T17:24:14\.000Z \(610 MB in use, JS heap 380 of 4096 MB\); /);
  assert.match(killed, /something outside it ended the process/);
  assert.match(killed, /job/);
  const limit = 4096;
  const full = lastRunLine({ ...base, memory: { rssMb: 4800, heapUsedMb: Math.ceil(limit * APP_RUN_RECORD_HEAP_NEAR_LIMIT), heapLimitMb: limit } });
  assert.match(full, /nearly full, so it most likely ran out of memory/);
  assert.match(lastRunLine({ ...base }), /memory not read/);
  const rebooted = lastRunLine({ ...base }, { bootedAt: new Date(Date.parse(base.aliveAt) + 37_000) });
  assert.match(rebooted ?? '', /ended when Windows restarted/);
  assert.doesNotMatch(lastRunLine({ ...base }, { bootedAt: new Date(Date.parse(base.aliveAt) - 37_000) }) ?? '', /Windows restarted/, 'booted before the run: not the cause');
  assert.match(lastRunLine({ ...base, exited: { at: '2026-12-12T17:00:00.000Z', code: 3 } }), /exited by itself with code 3 at 2026-12-12T17:00:00\.000Z/);
  assert.equal(lastRunLine(null), null);
});

test('lastRunFailure: ended or out of memory; nothing when it was stopped, or went with the session it ran in', () => {
  const base = { pid: 1, version: '3.0.213', mode: 'hub', startedAt: '2026-12-12T16:00:00.000Z', aliveAt: '2026-12-12T17:00:00.000Z' };
  const full = { rssMb: 4800, heapUsedMb: 95, heapLimitMb: 100 };
  assert.deepEqual(lastRunFailure(base), { kind: 'ended', id: base.startedAt });
  assert.deepEqual(lastRunFailure({ ...base, memory: full }), { kind: 'memory', id: base.startedAt });
  assert.deepEqual(lastRunFailure({ ...base, exited: { at: base.aliveAt, code: 3 } }), { kind: 'ended', id: base.startedAt });
  assert.equal(lastRunFailure({ ...base, stopped: { at: base.aliveAt, how: 'quit', by: 'the tray menu' } }), null);
  assert.equal(lastRunFailure(base, { sessionAt: new Date('2026-12-12T18:00:00.000Z') }), null, 'the user signed in after it was last alive');
  assert.ok(lastRunFailure(base, { sessionAt: new Date('2026-12-12T15:00:00.000Z') }), 'signed in all along');
  assert.equal(lastRunFailure(null), null);
});

test('memoryNow reads MB', () => {
  const MB = 1024 * 1024;
  assert.deepEqual(memoryNow({ memoryUsage: () => ({ rss: 300 * MB, heapUsed: 120 * MB }) }, () => ({ heap_size_limit: 4096 * MB })), { rssMb: 300, heapUsedMb: 120, heapLimitMb: 4096 });
});

test('start-app: WMI first, with the command line and folder decoded inside the script, never parsed', () => {
  const calls = [];
  const exe = 'C:\\Apps\\Roblox Agent Gateway\\dist\\win-unpacked\\Roblox Agent Gateway.exe';
  const started = startApp({
    exe, cwd: 'C:\\Apps\\Roblox Agent Gateway', viaWmi: true,
    runSync: (cmd, args, o) => { calls.push({ cmd, args, o }); return { status: 0, stdout: `noise\r\n${START_MARK}{"code":0,"pid":777}\r\n` }; },
    spawnDetached: () => { throw new Error('no detached start when WMI works'); },
  });
  assert.deepEqual(started, { how: 'wmi', pid: 777 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, 'powershell.exe');
  assert.equal(calls[0].o.windowsHide, true, 'no console window on the desktop');
  const script = decodePowerShell(calls[0].args.at(-1));
  assert.match(script, /Invoke-CimMethod -ClassName Win32_Process -MethodName Create/);
  assert.ok(!script.includes('Roblox Agent Gateway.exe'), 'the path is base64 inside the script, not code');
  assert.equal(script, psStartApp(commandLine(exe, ['--hidden']), 'C:\\Apps\\Roblox Agent Gateway'));
  assert.equal(commandLine(exe, ['--hidden']), `"${exe}" --hidden`);
  assert.match(startedText(started), /through WMI \(pid 777\); it is in no job of this shell/);
});

test('start-app: a failed WMI start falls back to a detached start, without ELECTRON_RUN_AS_NODE, and says the app ends with this shell', () => {
  const spawned = [];
  const fallback = (stdout, error) => startApp({
    exe: 'C:\\a\\app.exe', viaWmi: true, env: { ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '--x', PATH: 'p' },
    runSync: () => ({ status: 1, stdout, error }),
    spawnDetached: (exe, args, o) => { spawned.push({ exe, args, o }); return { pid: 99, unref() {} }; },
  });
  const coded = fallback(`${START_MARK}{"code":9,"pid":0}`);
  assert.deepEqual(coded, { how: 'child', pid: 99, why: 'WMI answered code 9' });
  assert.equal(fallback('', new Error('spawn powershell.exe ENOENT')).why, 'WMI gave no answer (spawn powershell.exe ENOENT)');
  assert.deepEqual(spawned[0].args, ['--hidden']);
  assert.equal(spawned[0].o.detached, true);
  assert.equal(spawned[0].o.windowsHide, false, 'a hidden show state would swallow the reopened window (2026-12-07)');
  assert.deepEqual(spawned[0].o.env, { PATH: 'p' });
  assert.match(startedText(coded), /as this shell's child \(pid 99; WMI answered code 9\): it ends when the program that ran this closes/);
  const off = startApp({ exe: 'x', viaWmi: false, runSync: () => { throw new Error('no WMI when off'); }, spawnDetached: () => ({ pid: 5, unref() {} }) });
  assert.equal(off.how, 'child');
  assert.equal(startResult('nothing'), null);
  assert.deepEqual(cleanEnv({ ELECTRON_NO_ATTACH_CONSOLE: '1', A: 'b' }), { A: 'b' });
});

test('startVerdict: up only when the app that was started says its start finished and still runs (2026-12-13 17:02Z)', () => {
  const since = '2026-12-13T17:02:24.000Z';
  const rec = { pid: 50456, version: '3.0.217', mode: 'hub', startedAt: '2026-12-13T17:02:25.782Z', aliveAt: '2026-12-13T17:02:25.782Z' };
  const v = (record, alive = true, pid = 50456) => startVerdict(record, { pid, since, alive });
  assert.equal(v(rec).state, 'starting', 'begun, not finished');
  assert.deepEqual(v({ ...rec, exited: { at: '2026-12-13T17:02:41.397Z', code: 0 } }, false), { state: 'failed', text: 'the new app (pid 50456) exited with code 0 at 2026-12-13T17:02:41.397Z, while starting' });
  assert.equal(v({ ...rec, readyAt: '2026-12-13T17:02:31.000Z' }).state, 'ready');
  assert.match(v({ ...rec, readyAt: '2026-12-13T17:02:31.000Z' }, false).text, /process is gone with no exit in its run record: it was killed or crashed/);
  assert.match(v({ ...rec, stopped: { at: 'x', how: 'stop', by: 'the tray menu' } }).text, /stopped at x \(stop, asked by the tray menu\)/);
  assert.equal(v({ ...rec, startedAt: '2026-12-13T16:06:00.000Z', readyAt: '2026-12-13T16:06:05.000Z' }).state, 'starting', 'the run before is not this start');
  assert.equal(v({ ...rec, readyAt: 'x' }, true, 777).state, 'starting', 'another pid is not this start');
  assert.match(v(null, false).text, /ended before it began its start/);
  assert.equal(v({ ...rec, readyAt: 'x' }, true, 0).state, 'ready', 'no pid known: the record alone');
});

test('waitForStart: polls until ready or failed, and gives up at the wait limit', async () => {
  let t = 0;
  const clock = { now: () => t, sleep: async (ms) => { t += ms; } };
  const since = '2026-12-13T17:00:00.000Z';
  const base = { pid: 9, startedAt: '2026-12-13T17:00:01.000Z', aliveAt: '2026-12-13T17:00:01.000Z' };
  let reads = 0;
  const ready = await waitForStart({ pid: 9, since, dir: 'd', ...clock, alive: () => true, read: () => (++reads < 4 ? base : { ...base, readyAt: '2026-12-13T17:00:05.000Z' }) });
  assert.equal(ready.state, 'ready');
  assert.equal(reads, 4);
  const died = await waitForStart({ pid: 9, since, dir: 'd', ...clock, alive: () => false, read: () => ({ ...base, exited: { at: 'y', code: 0 } }) });
  assert.equal(died.state, 'failed');
  t = 0;
  const slow = await waitForStart({ pid: 9, since, dir: 'd', waitMs: 3000, pollMs: 500, ...clock, alive: () => true, read: () => base });
  assert.equal(slow.state, 'failed');
  assert.match(slow.text, /is starting .* and did not finish it within 3 s$/);
});
