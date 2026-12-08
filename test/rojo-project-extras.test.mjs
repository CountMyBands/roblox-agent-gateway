// The Projects drawer's extras (Alex, 2026-12-07): Open folder (Explorer or Finder on the machine that hosts it), one
// grey line (git branch · last synced, the port only when it failed), and its log in the app (its server log plus its
// lines in logs/rojo-sync.jsonl). Fakes only (createRojoWorld): no Rojo, no Studio, no Explorer.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { branchOf, gitBranch, readLocal, revealCommand, syncLogLines } from '../src/features/rojo/details.js';
import { scripts, createRemoteProcesses } from '../src/features/rojo/remote.js';
import { MARK } from '../src/machines/hosts/common.js';
import { createRojoWorld } from '../src/features/rojo/fakes.js';
import { DATA_LOGS_ROJO_SYNC_FILE } from '../src/constants/data.js';

// The dashboard's modules read location when they load, as in the browser.
globalThis.location = /** @type {*} */ ({ hash: '', pathname: '/', search: '', origin: 'http://127.0.0.1:1', port: '1' });
const { infoLine } = await import('../dashboard/views/projects.js');
const { logRows, serverLine } = await import('../dashboard/views/rojoLog.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rag-extras-'));

test('branchOf: a branch ref, a short id when detached, null otherwise', () => {
  assert.equal(branchOf('ref: refs/heads/main\n'), 'main');
  assert.equal(branchOf('ref: refs/heads/ux/project-extras'), 'ux/project-extras');
  assert.equal(branchOf('8f70f73c0a1b2c3d4e5f60718293a4b5c6d7e8f9\n'), '8f70f73');
  assert.equal(branchOf(''), null);
  assert.equal(branchOf(null), null);
  assert.equal(branchOf('not a head'), null);
});

test('gitBranch: reads .git/HEAD, follows a worktree .git file, null for a plain folder', async () => {
  const root = tmp();
  const repo = path.join(root, 'harbor');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  assert.equal(await gitBranch(repo, readLocal, path), 'main');

  const wt = path.join(root, 'harbor-wt');
  const wtGit = path.join(repo, '.git', 'worktrees', 'harbor-wt');
  fs.mkdirSync(wt); fs.mkdirSync(wtGit, { recursive: true });
  fs.writeFileSync(path.join(wtGit, 'HEAD'), 'ref: refs/heads/feature\n');
  fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${wtGit}\n`);
  assert.equal(await gitBranch(wt, readLocal, path), 'feature');

  const plain = path.join(root, 'plain');
  fs.mkdirSync(plain);
  assert.equal(await gitBranch(plain, readLocal, path), null);
});

test('syncLogLines: only its own entries (id or name), newest last, a cut first line skipped', () => {
  const dir = tmp();
  const file = path.join(dir, DATA_LOGS_ROJO_SYNC_FILE);
  const lines = [
    '"cut":"half a line"}',
    JSON.stringify({ kind: 'event', at: '2026-12-07T04:10:49.408Z', type: 'rojo', machine: 'win', message: 'Jungle Base stopped syncing Jungle Base on its own; reconnecting it' }),
    JSON.stringify({ kind: 'event', at: '2026-12-07T04:10:50.000Z', type: 'rojo', message: 'Hollow Game synced into Hollow' }),
    JSON.stringify({ kind: 'decision', at: '2026-12-07T04:10:51.000Z', summary: 'Moved a sync', detail: { project: 'jb-1' } }),
    JSON.stringify({ kind: 'event', at: '2026-12-07T04:10:52.000Z', type: 'rojo', message: 'reconnected Jungle Base in Jungle Base (try 1)' }),
  ];
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
  const jb = { id: 'jb-1', name: 'Jungle Base' };
  const out = syncLogLines(file, jb, { limit: 10, bytes: 1 << 20 });
  assert.deepEqual(out.map((e) => e.text), [
    'Jungle Base stopped syncing Jungle Base on its own; reconnecting it', 'Moved a sync', 'reconnected Jungle Base in Jungle Base (try 1)',
  ]);
  assert.equal(out[0].machine, 'win');
  assert.deepEqual(syncLogLines(file, jb, { limit: 1, bytes: 1 << 20 }).map((e) => e.at), ['2026-12-07T04:10:52.000Z'], 'the newest within the limit');
  assert.deepEqual(syncLogLines(path.join(dir, 'none.jsonl'), jb, { limit: 10, bytes: 1024 }), [], 'no file: none');
  assert.deepEqual(syncLogLines(null, jb, { limit: 10, bytes: 1024 }), []);
});

test('Open folder commands: Explorer on Windows, open on a Mac, a quoted Finder script over SSH', async () => {
  assert.deepEqual(revealCommand('windows', 'C:\\Games\\harbor'), ['explorer.exe', ['C:\\Games\\harbor']]);
  assert.deepEqual(revealCommand('mac', '/Users/alex/harbor'), ['open', ['/Users/alex/harbor']]);
  const s = scripts.reveal("/Users/alex/it's here");
  assert.match(s, /open "\$f"/);
  assert.ok(s.includes(`'/Users/alex/it'\\''s here'`), s);
  assert.throws(() => scripts.reveal('relative/path'), /absolute path/);

  /** @type {string[]} */ const seen = [];
  const answerWith = (ok) => async (/** @type {string} */ _c, /** @type {string[]} */ a) => { seen.push(String(a.at(-1))); return { code: 0, stdout: `${MARK}{"ok":${ok}}\n`, stderr: '' }; };
  const machine = { id: 'agent', transport: { command: 'ssh', args: ['alex@mac.local', 'true'] } };
  await createRemoteProcesses({ machine: /** @type {*} */ (machine), run: answerWith(true) }).reveal('/Users/alex/harbor');
  await assert.rejects(createRemoteProcesses({ machine: /** @type {*} */ (machine), run: answerWith(false) }).reveal('/Users/alex/gone'), /not there/);
  assert.ok(seen.some((x) => x.includes('rojo-reveal')), 'the script ran over SSH');
});

test('feature: info reads the branch and last sync; reveal opens the folder on the hub; logs carry its sync lines', async () => {
  /** @type {string[]} */ const revealed = [];
  const w = await createRojoWorld({ deps: { reveal: async (/** @type {string} */ f) => { revealed.push(f); } } });
  const file = w.project('jungle-base', { name: 'Jungle Base' });
  const folder = path.dirname(file);
  fs.mkdirSync(path.join(folder, '.git'));
  fs.writeFileSync(path.join(folder, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  const p = w.feature.api.add({ projectPath: file }).project;

  const info = await w.feature.api.info(p.id);
  assert.equal(info.branch, 'main');
  assert.equal(info.lastSyncedAt, null);
  assert.equal(typeof info.port, 'number');

  const out = await w.feature.api.reveal(p.id);
  assert.equal(out.opened, folder);
  assert.deepEqual(revealed, [folder]);

  const failing = await createRojoWorld({ deps: { reveal: async () => { throw new Error('the folder is not there'); } } });
  const q = failing.feature.api.add({ projectPath: failing.project('gone', { name: 'Gone' }) }).project;
  assert.match(String((await failing.feature.api.reveal(q.id)).error), /Could not open Gone's folder/);
  assert.equal((await w.feature.api.info('nope')).notFound, true);

  fs.mkdirSync(path.join(w.dataDir, 'logs'), { recursive: true });
  fs.writeFileSync(path.join(w.dataDir, 'logs', DATA_LOGS_ROJO_SYNC_FILE),
    `${JSON.stringify({ kind: 'event', at: '2026-12-07T04:10:52.000Z', type: 'rojo', message: 'reconnected Jungle Base in Jungle Base (try 1)' })}\n`);
  const logs = w.feature.api.logs(p.id);
  assert.deepEqual(logs.sync.map((/** @type {*} */ e) => e.text), ['reconnected Jungle Base in Jungle Base (try 1)']);
  assert.ok(String(logs.syncLogPath).endsWith(DATA_LOGS_ROJO_SYNC_FILE));
});

test('dashboard: one grey info line, the port only when it failed; the log window rows', () => {
  const now = Date.now();
  const p = { state: 'running', port: 34872, lastSyncedAt: null };
  assert.equal(infoLine(p, { branch: 'main', lastSyncedAt: new Date(now - 4 * 60_000).toISOString(), port: 34872 }), 'main · synced 4 min ago');
  assert.equal(infoLine(p, { branch: null, lastSyncedAt: null, port: 34872 }), 'never synced');
  assert.equal(infoLine({ ...p, state: 'error' }, { branch: 'main', lastSyncedAt: null, port: 34872 }), 'main · never synced · port 34872');
  assert.equal(infoLine({ ...p, state: 'syncing' }, { branch: 'dev', lastSyncedAt: new Date(now).toISOString() }), 'dev', 'syncing now: the row already says so');
  assert.equal(infoLine(p, null), 'never synced', 'before info arrives: from the list');

  assert.deepEqual(serverLine('plain text'), { time: '', text: 'plain text' });
  assert.equal(serverLine('[2026-12-07T04:10:52.000Z] Rojo server listening').text, 'Rojo server listening');
  assert.equal(serverLine('[2026-12-07T04:10:52.000Z] x').time, new Date('2026-12-07T04:10:52.000Z').toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' }), 'local time, with seconds');
  const data = { lines: ['[2026-12-07T04:10:52.000Z] a'], sync: [{ at: '2026-12-07T04:10:52.000Z', text: 'b', machine: 'win' }] };
  assert.deepEqual(logRows(data, 'server').map((r) => r.text), ['a']);
  assert.deepEqual(logRows(data, 'sync').map((r) => r.text), ['b']);
  assert.deepEqual(logRows(null, 'sync'), []);
});
