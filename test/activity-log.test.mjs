// The Rojo sync log (DATA_LOGS_ROJO_SYNC_FILE): every 'rojo' Activity line and rojo.* Decision is kept on disk, one
// JSON object per line, across restarts; nothing else is; a full log moves to one .old copy. A temp folder only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Activity } from '../src/core/activity.js';
import { createActivityLog, isDeviceEntry, isKeptStudioEntry, isRojoEntry } from '../src/core/activityLog.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { DATA_HISTORY_MAX_TEXT_CHARS, DATA_LOGS_ROJO_SYNC_FILE, DATA_LOGS_ROJO_SYNC_MAX_BYTES } from '../src/constants/data.js';

/** @param {*} t */
function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rag-activity-log-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** @param {string} file */
const lines = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

test('the Rojo sync log keeps every rojo line and rojo.* Decision (with its detail), nothing else, and survives a restart', async (t) => {
  const dataDir = tempDir(t);
  const rules = createRegistry();
  const open = () => createActivityLog({ dataDir, file: DATA_LOGS_ROJO_SYNC_FILE, match: isRojoEntry, maxBytes: DATA_LOGS_ROJO_SYNC_MAX_BYTES });
  const log = open();
  assert.equal(log.file, path.join(dataDir, 'logs', DATA_LOGS_ROJO_SYNC_FILE));
  const activity = new Activity(rules, { logs: [log] });
  activity.event({ type: 'rojo', machine: 'win', studio: 'win:jb', message: 'Jungle Base stopped syncing Jungle Base on its own; reconnecting it' });
  activity.event({ type: 'call', tool: 'get_studio_state', message: 'get_studio_state on win:jb' });
  activity.decide({ constant: 'rojo.ROJO_SYNC_REATTACH', action: 'other', machine: 'win', studio: 'win:jb', summary: 'Stopped reconnecting Jungle Base after 4 tries', detail: { project: 'jungle-base', tries: 4 } });
  activity.decide({ constant: 'health.HEALTH_STOP_STEP_TIMEOUT_MS', action: 'skip', summary: 'not a sync' });
  activity.event({ type: 'rojo', message: 'x'.repeat(DATA_HISTORY_MAX_TEXT_CHARS * 2) });
  await log.flush();
  const kept = lines(/** @type {string} */ (log.file));
  assert.equal(kept.length, 3, 'two rojo lines and one rojo.* Decision');
  assert.match(kept[0].message, /stopped syncing Jungle Base on its own/);
  assert.equal(kept[0].studio, 'win:jb');
  assert.match(kept[0].at, /^\d{4}-\d\d-\d\dT/);
  assert.equal(kept[1].kind, 'decision');
  assert.equal(kept[1].constant, 'rojo.ROJO_SYNC_REATTACH');
  assert.deepEqual(kept[1].detail, { project: 'jungle-base', tries: 4 }, 'a Decision keeps its detail');
  assert.ok(kept[2].message.length < DATA_HISTORY_MAX_TEXT_CHARS * 2, 'long text is clipped');

  // A restart: the next gateway appends to the same file.
  const again = open();
  new Activity(rules, { logs: [again] }).event({ type: 'rojo', message: 'Kept 1 Rojo lease from before the restart' });
  await again.flush();
  assert.equal(lines(/** @type {string} */ (again.file)).length, 4);
});

test('a full Rojo sync log moves to one .old copy and the newest lines stay in the live file', async (t) => {
  const dataDir = tempDir(t);
  const log = createActivityLog({ dataDir, file: 'small.jsonl', match: isRojoEntry, maxBytes: 300 }); // not-a-rule: a log a few lines long
  for (let i = 0; i < 10; i += 1) log.record({ kind: 'event', type: 'rojo', at: '2026-12-07T00:27:14.000Z', message: `line ${i} ${'y'.repeat(40)}` }); // not-a-rule: lines enough to fill it
  await log.flush();
  const live = lines(/** @type {string} */ (log.file));
  assert.ok(fs.existsSync(`${log.file}.old`), 'the full log moved aside');
  assert.ok(fs.statSync(/** @type {string} */ (log.file)).size <= 300, 'the live file stays under its cap'); // not-a-rule: the cap above
  assert.match(live.at(-1).message, /^line 9 /, 'the newest line is in the live file');
});

test('isRojoEntry: rojo events and rojo.* Decisions (constants and rules) only', () => {
  assert.equal(isRojoEntry({ kind: 'event', type: 'rojo' }), true);
  assert.equal(isRojoEntry({ kind: 'event', type: 'call' }), false);
  assert.equal(isRojoEntry({ kind: 'decision', constant: 'rojo.ROJO_GATEWAY_PLUGIN_KNOWN_WINDOWS_ONLY' }), true);
  assert.equal(isRojoEntry({ kind: 'decision', rule: 'rojo.maySync' }), true);
  assert.equal(isRojoEntry({ kind: 'decision', constant: 'playtests.PLAYTESTS_SCRIPTED_STRANDED_RETRY_MS' }), false);
});

test('isDeviceEntry (the device log, DATA_LOGS_DEVICES_FILE): device and app-error lines and devices.* Decisions only', () => {
  assert.equal(isDeviceEntry({ kind: 'event', type: 'device', message: "closed a plain connection on the LAN from 'laptop' (192.0.2.7), the device link" }), true);
  assert.equal(isDeviceEntry({ kind: 'event', type: 'app-error' }), true);
  assert.equal(isDeviceEntry({ kind: 'event', type: 'rojo' }), false);
  assert.equal(isDeviceEntry({ kind: 'decision', constant: 'devices.DEVICES_ONE_CONNECTION_PER_DEVICE' }), true);
  assert.equal(isDeviceEntry({ kind: 'decision', constant: 'rojo.ROJO_SYNC_REATTACH' }), false);
});

test('no data folder: nothing is written', async () => {
  const log = createActivityLog({ dataDir: null, file: DATA_LOGS_ROJO_SYNC_FILE, match: isRojoEntry, maxBytes: DATA_LOGS_ROJO_SYNC_MAX_BYTES });
  assert.equal(log.file, null);
  log.record({ kind: 'event', type: 'rojo', message: 'x' });
  await log.flush();
});

test('isKeptStudioEntry (the kept Studio log, DATA_LOGS_KEPT_STUDIOS_FILE): keepStudioOpen Decisions and marked entries only', () => {
  assert.equal(isKeptStudioEntry({ kind: 'decision', rule: 'testCopies.keepStudioOpen' }), true);
  assert.equal(isKeptStudioEntry({ kind: 'event', type: 'open-place', keptStudio: true }), true);
  assert.equal(isKeptStudioEntry({ kind: 'event', type: 'test-copy' }), false);
  assert.equal(isKeptStudioEntry({ kind: 'decision', rule: 'testCopies.idleCloseMinutes' }), false);
});
