// run_playtest's completion message (src/features/scripted/notify.js): T3's `thread send <thread> -` with the text on
// stdin, hidden, the command path and thread id checked before they reach a command line.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createNotifier } from '../src/features/scripted/notify.js';

/** A fake child process: records stdin, then exits with code (or never, for null). */
function fakeSpawn({ code = 0, stderr = '' } = {}) {
  const calls = [];
  const spawn = (cmd, args, opts) => {
    const child = new EventEmitter();
    let input = '';
    child.stderr = new EventEmitter();
    child.stdin = Object.assign(new EventEmitter(), { end: (t) => { input = t; calls.at(-1).stdin = t; if (code !== null) setImmediate(() => { if (stderr) child.stderr.emit('data', stderr); child.emit('close', code); }); } });
    child.kill = () => { child.killed = true; };
    calls.push({ cmd, args, opts, stdin: input, child });
    return child;
  };
  return { spawn, calls };
}

const HOME = 'C:\\Users\\u';

test('notify: on Windows, sends through cmd /c "t3.cmd" thread send <id> - with the message on stdin, hidden', async () => {
  const f = fakeSpawn();
  const n = createNotifier({ setting: () => '', spawn: f.spawn, home: HOME, platform: 'win32', exists: () => true, env: { ComSpec: 'C:\\Windows\\cmd.exe' } });
  const r = await n.send('mcp:502290a1-d754', 'run_playtest run_1 (Game) finished: passed.');
  assert.deepEqual(r, { ok: true });
  assert.equal(f.calls.length, 1);
  const { cmd, args, opts, stdin } = f.calls[0];
  assert.equal(cmd, 'C:\\Windows\\cmd.exe');
  assert.deepEqual(args, ['/d', '/s', '/c', `""${HOME}\\.t3\\bin\\t3.cmd" thread send mcp:502290a1-d754 -"`]);
  assert.equal(opts.windowsHide, true);
  assert.equal(opts.windowsVerbatimArguments, true);
  assert.equal(stdin, 'run_playtest run_1 (Game) finished: passed.', 'the message goes on stdin, never the command line');
});

test('notify: elsewhere, spawns the t3 command itself; the setting (with ~) picks another command', async () => {
  const f = fakeSpawn();
  const n = createNotifier({ setting: () => '~/bin/t3', spawn: f.spawn, home: '/home/u', platform: 'darwin', exists: () => true, env: {} });
  assert.deepEqual(await n.send('abc', 'hi'), { ok: true });
  assert.match(f.calls[0].cmd, /[\\/]home[\\/]u[\\/]bin[\\/]t3$/);
  assert.deepEqual(f.calls[0].args, ['thread', 'send', 'abc', '-']);
  assert.equal(f.calls[0].opts.windowsHide, true);
});

test('notify: a bad thread id, a missing or unsafe command never spawn; a failing or stuck command answers why, never throws', async () => {
  const f = fakeSpawn();
  const base = { spawn: f.spawn, home: HOME, platform: 'win32', env: {} };
  const ok = createNotifier({ ...base, setting: () => '', exists: () => true });
  assert.equal(ok.validThread('mcp:abc-1.2_3'), true);
  for (const bad of ['a b', 'a&b', '"x', '', ':start', 'a|b', 'x'.repeat(201), 7]) assert.equal(ok.validThread(bad), false, String(bad));
  assert.match((await ok.send('a&calc', 'x')).error, /not a T3 thread id/);

  const missing = createNotifier({ ...base, setting: () => '', exists: () => false });
  assert.equal(missing.cli().ok, false);
  assert.match((await missing.send('abc', 'x')).error, /t3 command is not at .*\.t3\\bin\\t3\.cmd/);

  const unsafe = createNotifier({ ...base, setting: () => 'C:\\a&b\\t3.cmd', exists: () => true });
  assert.match((await unsafe.send('abc', 'x')).error, /can't carry safely/);
  assert.equal(f.calls.length, 0, 'nothing spawned');

  const failing = fakeSpawn({ code: 1, stderr: 'Thread not found\nmore' });
  const r = await createNotifier({ ...base, spawn: failing.spawn, setting: () => '', exists: () => true }).send('abc', 'x');
  assert.deepEqual(r, { ok: false, error: 'the t3 command exited 1: Thread not found' });

  const throwing = createNotifier({ ...base, spawn: () => { throw new Error('EPERM'); }, setting: () => '', exists: () => true });
  assert.deepEqual(await throwing.send('abc', 'x'), { ok: false, error: 'could not start the t3 command: EPERM' });
});

test('notify: a command that never answers is killed after PLAYTESTS_SCRIPTED_NOTIFY_TIMEOUT_MS', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const stuck = fakeSpawn({ code: null });
  const n = createNotifier({ setting: () => '', spawn: stuck.spawn, home: HOME, platform: 'win32', exists: () => true, env: {} });
  const p = n.send('abc', 'x');
  t.mock.timers.tick(60_000);
  const r = await p;
  assert.equal(r.ok, false);
  assert.match(r.error, /no answer in 60 s/);
  assert.equal(stuck.calls[0].child.killed, true);
});
