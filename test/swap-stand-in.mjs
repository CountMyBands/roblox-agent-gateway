// What the update tests share (app-updates.test.mjs and slow/updates.test.mjs): temp folders that go after the file's
// tests, files from a list, and a stand-in app that the Windows swap script really replaces, starts and puts back.
import './temp.mjs';
import { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { swapScript } from '../app/updater.js';
import { tmpDir, waitFor } from './helpers.mjs';

const temps = [];
export const temp = () => { const d = tmpDir(); temps.push(d); return d; };
after(() => { for (const d of temps) fs.rmSync(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); });

export const windowsOnly = { skip: process.platform !== 'win32' && 'Windows only' };

/** Files from {"folder/name": text}. @param {string} root @param {Record<string, string>} files */
export function lay(root, files) {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
  return root;
}

/** Runs a PowerShell script file with no window, to its end. @param {string} file @param {NodeJS.ProcessEnv} [env] */
export function runPs1(file, env = process.env) {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], { windowsHide: true, encoding: 'utf8', timeout: 90_000, env });
  assert.equal(r.status, 0, r.stderr);
  return r;
}

/** The swap script's own waits, short: a second for the old app's files, half a second between looks, robocopy's tries. @param {string} script */
const quick = (script) => script.replaceAll('Start-Sleep -Seconds 1', 'Start-Sleep -Milliseconds 50').replaceAll('Start-Sleep -Milliseconds 500', 'Start-Sleep -Milliseconds 50').replaceAll('/R:5 /W:2', '/R:1 /W:1');

/**
 * A device's app folder, data folder and a new version, with a stand-in app: a copy of node.exe that does what the
 * version's app.asar says. Every start is a line in starts.txt. The folder names are not ASCII, as a person's can be.
 */
export function standIn() {
  const root = path.join(temp(), 'Jörg [1]');
  const target = path.join(root, 'app');
  const unpacked = path.join(root, 'new');
  const data = path.join(root, 'data');
  const exe = path.join(target, 'app.exe');
  const version = (/** @type {string} */ name, /** @type {string} */ does) => JSON.stringify({ name, does });
  lay(target, { 'resources/app.asar': version('old', 'ready'), 'gone.dll': 'old', 'Uninstall App.exe': 'installer', 'resources/mine.txt': 'mine' });
  lay(unpacked, { 'resources/app.asar': version('new', 'ready'), 'new.dll': 'new', 'resources/extra/new.txt': 'new' });
  fs.mkdirSync(data);
  fs.copyFileSync(process.execPath, exe);
  fs.copyFileSync(process.execPath, path.join(unpacked, 'app.exe'));
  fs.utimesSync(path.join(unpacked, 'app.exe'), new Date(), new Date());
  const behaviour = path.join(root, 'app.cjs');
  fs.writeFileSync(behaviour, `const fs = require('node:fs'), path = require('node:path');
    if (path.basename(process.execPath) === 'app.exe') {
      const app = JSON.parse(fs.readFileSync(path.join(path.dirname(process.execPath), 'resources', 'app.asar'), 'utf8'));
      const data = process.env.STAND_IN_DATA;
      fs.appendFileSync(path.join(data, 'starts.txt'), app.name + '\\n');
      const run = { pid: process.pid, startedAt: new Date().toISOString() };
      const write = () => fs.writeFileSync(path.join(data, 'app-run.json'), JSON.stringify(run));
      const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
      write();
      if (app.does === 'crash') process.exit(3);
      if (app.does === 'slow') sleep(1000);
      if (app.does === 'stopped') run.stopped = { at: run.startedAt, how: 'quit', by: 'the tray menu' }; else run.readyAt = new Date().toISOString();
      write();
      process.exit(0);
    }`);
  const log = path.join(data, 'update.log');
  const text = (/** @type {string} */ file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
  /** No app runs from the folder any more: a running program's file can't be opened for writing. */
  const ended = () => { try { fs.closeSync(fs.openSync(exe, 'r+')); return true; } catch { return false; } };
  return {
    target, unpacked, data, exe, log, version,
    previous: path.join(data, 'previous'),
    starts: () => text(path.join(data, 'starts.txt')).split('\n').filter(Boolean),
    asar: () => JSON.parse(text(path.join(target, 'resources', 'app.asar'))).name,
    /** The swap, its last step included: the stand-in starts with no window. */
    async swap() {
      await waitFor(ended, undefined, 'the stand-in app to end');
      const script = swapScript({ platform: 'win32', pid: spawnSync(process.execPath, ['-e', ''], { windowsHide: true }).pid, unpacked, target, exe, log, version: '3.2.0', previous: path.join(data, 'previous'), runRecord: path.join(data, 'app-run.json'), remove: ['gone.dll'] });
      const file = path.join(data, 'swap.ps1');
      fs.writeFileSync(file, `\uFEFF${quick(script).replaceAll('Start-Process -FilePath', 'Start-Process -WindowStyle Hidden -FilePath')}`);
      const r = runPs1(file, { ...process.env, STAND_IN_DATA: data, NODE_OPTIONS: `--require "${behaviour.replaceAll('\\', '/')}"` });
      assert.equal(r.stderr, '');
    },
    /** @param {string[]} want */
    async started(want) {
      await waitFor(() => this.starts().length >= want.length, undefined, `the starts ${want.join(', ')}`).catch(() => {});
      assert.deepEqual(this.starts(), want);
    },
  };
}
export const OLD_FILES = ['Uninstall App.exe', 'app.exe', 'gone.dll', 'resources/app.asar', 'resources/mine.txt'];
export const NEW_FILES = ['Uninstall App.exe', 'app.exe', 'new.dll', 'resources/app.asar', 'resources/extra/new.txt', 'resources/mine.txt'];
