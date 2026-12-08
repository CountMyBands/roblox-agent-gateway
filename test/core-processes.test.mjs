// One way to end a process tree (src/core/processes.js): Windows taskkill /T; elsewhere SIGTERM to the group, then SIGKILL.
import test from 'node:test';
import assert from 'node:assert/strict';
import { killProcessTree } from '../src/core/processes.js';

test('Windows: taskkill /T /F, hidden', async () => {
  /** @type {*[]} */ const calls = [];
  await killProcessTree(42, { platform: 'win32', exec: /** @type {*} */ ((cmd, args, o, cb) => { calls.push([cmd, args, o.windowsHide]); cb(); }) });
  assert.deepEqual(calls, [['taskkill', ['/PID', '42', '/T', '/F'], true]]);
});

test('elsewhere: SIGTERM to the group; SIGKILL only when it outlives the grace', async () => {
  /** @type {*[]} */ let sent = [];
  let gone = false;
  const kill = (pid, sig) => { if (sig === 0) { if (gone) throw Object.assign(new Error('x'), { code: 'ESRCH' }); return true; } sent.push([pid, sig]); return true; };
  await killProcessTree(42, { platform: 'linux', kill, sleep: async () => { gone = true; }, graceMs: 300 });
  assert.deepEqual(sent, [[-42, 'SIGTERM']], 'it went: no SIGKILL');
  sent = []; gone = false;
  await killProcessTree(42, { platform: 'linux', kill, sleep: async () => {}, graceMs: 300 });
  assert.deepEqual(sent, [[-42, 'SIGTERM'], [-42, 'SIGKILL']], 'still there after the grace: forced');
});

test('a pid that leads no group gets the signal itself; a bad pid is ignored', async () => {
  /** @type {*[]} */ const sent = [];
  const kill = (pid, sig) => { if (sig === 0) throw Object.assign(new Error('x'), { code: 'ESRCH' }); if (pid < 0) throw new Error('no group'); sent.push([pid, sig]); };
  await killProcessTree(7, { platform: 'darwin', kill, sleep: async () => {} });
  assert.deepEqual(sent, [[7, 'SIGTERM']]);
  await killProcessTree(0, { platform: 'darwin', kill });
  assert.equal(sent.length, 1);
});

test('pidAlive: signal 0 asks; EPERM means alive (someone else\'s); no pid or a gone one is not', async () => {
  const { pidAlive } = await import('../src/core/processes.js');
  assert.equal(pidAlive(process.pid), true);
  assert.equal(pidAlive(null), false);
  assert.equal(pidAlive(0), false);
  const kill = (/** @type {number} */ _pid) => { throw Object.assign(new Error('x'), { code: 'EPERM' }); };
  assert.equal(pidAlive(42, kill), true);
  assert.equal(pidAlive(42, () => { throw Object.assign(new Error('x'), { code: 'ESRCH' }); }), false);
});
