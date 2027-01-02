// Two long checks of the Windows swap script (swapScript in app/updater.js), run for real on temp folders with stand-in
// programs: an old app that hangs while it quits, and files in use. About 20 s, so they are not in `npm run check`
// (it runs test/*.test.mjs only).
//
// Run them whenever app/updater.js changes, and before a release that changes it:
//   node scripts/run-tests.mjs test/slow/updates.test.mjs
// The everyday checks of the same script are in test/app-updates.test.mjs.
import '../temp.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { failedSwap, filesBelow, swapScript } from '../../app/updater.js';
import { OLD_FILES, lay, runPs1, standIn, temp, windowsOnly } from '../swap-stand-in.mjs';

test('the Windows swap ends an old app that hangs while it quits, and leaves what it opened and any other program alone', windowsOnly, async () => {
  const target = temp();
  const exe = path.join(target, 'app.exe');
  fs.copyFileSync(process.execPath, exe);
  const unpacked = lay(temp(), { 'app.exe': 'new' });
  const dir = temp();
  const log = path.join(dir, 'update.log');
  const alive = (/** @type {number} */ pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  /** All of the swap but its last step, which would open the app. @param {number} pid @param {{target: string, exe: string}} app */
  const swap = (pid, app) => {
    const file = path.join(dir, 'swap.ps1');
    fs.writeFileSync(file, swapScript({ platform: 'win32', pid, unpacked, ...app, log, quitWaitMs: 500 }).split('\n').filter((line) => !line.startsWith('Start-Process')).join('\n').replaceAll('/R:5 /W:2', '/R:5 /W:1'));
    runPs1(file);
  };
  // The stuck app, with a helper of its own (the same exe) and a program it opened (another exe), as a Studio is.
  const idle = 'setInterval(() => {}, 1000)';
  const app = spawn(exe, ['-e', `const { spawn } = require('node:child_process');
    const start = (file) => spawn(file, ['-e', ${JSON.stringify(idle)}], { windowsHide: true, stdio: 'ignore', detached: true }).pid;
    console.log(JSON.stringify([start(process.execPath), start(${JSON.stringify(process.execPath)})]));
    ${idle}`], { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] });
  const [helper, opened] = JSON.parse(String((await once(app.stdout, 'data'))[0]));
  try {
    // The pid is another program's by now: not waited for, not ended.
    const other = path.join(temp(), 'other.exe');
    swap(opened, { target: path.dirname(other), exe: other });
    assert.ok(alive(opened), "another program's process is left alone");
    assert.doesNotMatch(fs.readFileSync(log, 'utf8'), /so it was ended/);

    swap(Number(app.pid), { target, exe });
    assert.equal(alive(Number(app.pid)), false);
    assert.equal(alive(helper), false, 'its own helper goes with it');
    assert.ok(alive(opened), 'what it opened stays');
    assert.equal(fs.readFileSync(exe, 'utf8'), 'new', 'and the update went in');
    assert.match(fs.readFileSync(log, 'utf8'), /had not exited after 0\.5 s, so it was ended/);
    assert.equal(failedSwap(log), null);
  } finally {
    for (const pid of [app.pid, helper, opened]) try { process.kill(Number(pid)); } catch { /* gone */ }
  }
});

test('the Windows swap, run for real: a file nothing can replace puts the old app back; a program still running from the folder is replaced and runs on', windowsOnly, async () => {
  const app = standIn();
  const held = path.join(app.target, 'resources', 'held.txt');
  lay(app.target, { 'resources/held.txt': 'old' });
  lay(app.unpacked, { 'resources/held.txt': 'newer' });
  const holder = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$f = [IO.File]::Open('${held}', 'Open', 'Read', 'Read'); 'held'; [void][Console]::In.ReadLine(); $f.Close()`], { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
  const gone = once(holder, 'exit');
  try {
    await once(holder.stdout, 'data');
    await app.swap();
    await app.started(['old']);
    assert.deepEqual(filesBelow(app.target), [...OLD_FILES.slice(0, 4), 'resources/held.txt', 'resources/mine.txt']);
    assert.equal(app.asar(), 'old');
    assert.match(String(failedSwap(app.log)), /in use: resources\\held\.txt .*update failed: 3\.2\.0 could not be copied; putting the old app back/);
  } finally { holder.stdin.end('\n'); await gone; }

  const server = path.join(app.target, 'resources', 'rojo.exe');
  fs.copyFileSync(process.execPath, server);
  lay(app.unpacked, { 'resources/rojo.exe': 'new' });
  const running = spawn(server, ['-e', "console.log('up'); setInterval(() => {}, 1000)"], { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] });
  const ended = once(running, 'exit');
  try {
    await once(running.stdout, 'data');
    await app.swap();
    assert.equal(failedSwap(app.log), null);
    assert.equal(fs.readFileSync(server, 'utf8'), 'new');
    assert.equal(fs.readFileSync(held, 'utf8'), 'newer');
    assert.equal(running.exitCode, null, 'it still runs');
    assert.equal(filesBelow(app.target).filter((f) => f.endsWith('.rag-replaced')).length, 1);
  } finally { running.kill(); await ended; }
  await app.swap();
  assert.deepEqual(filesBelow(app.target).filter((f) => f.endsWith('.rag-replaced')), [], 'gone at the next update');
});
