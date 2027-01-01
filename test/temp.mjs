// One temp folder per test run, gone when the run ends. Importing this file makes <temp>/rag-tests/<pid>-XXXXXX and
// points TEMP, TMP and TMPDIR at it, for this process and every process it starts; the folder goes when the process
// exits, also after a failed test or Ctrl+C. scripts/run-tests.mjs imports it, so a whole run shares one folder; a test
// file run by itself with `node --test` makes its own. A killed run cannot clean up: the next run removes its folder.
// (2026-12-31: hundreds of thousands of leftover test folders slowed the temp folder down until the dashboard broke.)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PARENT = 'rag-tests';
/** A run's folder: the process id of the run, then mkdtemp's six characters. */
const RUN_FOLDER = /^(\d+)-[A-Za-z0-9]{6}$/;

/** fs.rmSync removes a junction or symlink itself, never what it points to (temp.test.mjs holds it to that). @param {string} dir */
function remove(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* still in use: the next run removes it */ }
}

/** @param {number} pid */
function isRunning(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return /** @type {*} */ (e).code !== 'ESRCH'; }
}

const current = os.tmpdir();
const insideARun = path.basename(path.dirname(current)) === PARENT && RUN_FOLDER.test(path.basename(current));
if (!insideARun) {
  const parent = path.join(current, PARENT);
  fs.mkdirSync(parent, { recursive: true });
  for (const name of fs.readdirSync(parent)) {
    const pid = RUN_FOLDER.exec(name)?.[1];
    if (pid && !isRunning(Number(pid))) remove(path.join(parent, name));
  }
  const dir = fs.mkdtempSync(path.join(parent, `${process.pid}-`));
  for (const name of ['TEMP', 'TMP', 'TMPDIR']) process.env[name] = dir;
  process.on('exit', () => remove(dir));
  // A signal ends a process without its exit event. One with its own handler (run-tests.mjs, bin/demo.mjs) exits by itself.
  for (const [signal, code] of /** @type {[NodeJS.Signals, number][]} */ ([['SIGINT', 130], ['SIGTERM', 143], ['SIGHUP', 129]])) {
    process.on(signal, () => { if (process.listenerCount(signal) === 1) process.exit(code); });
  }
}
