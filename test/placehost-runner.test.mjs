// The real process runner (src/machines/hosts/run.js), tried only on node
// itself (never PowerShell, ssh, ps, open or kill), and how the real place
// hosts are chosen and wired: realPlaceHosts, the resolver, the stubs when no
// runner is passed, and the Studio process lister for the studios feature.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { createProcessRunner } from '../src/machines/hosts/run.js';
import { createFakeRunner, scriptOf } from '../src/machines/hosts/fakeRun.js';
import { encodePowerShell } from '../src/machines/hosts/common.js';
import { NotYetPorted, createPlaceHost, placeHostResolver, realPlaceHosts, studioProcessLister } from '../src/machines/placeHost.js';
import { createFakeWorld } from '../src/machines/placeHostFake.js';

const node = process.execPath;
const run = createProcessRunner();

test('runner: stdin is delivered whole to a reader that takes it', async () => {
  const bytes = crypto.randomBytes(3 * 1024 * 1024);
  const reader = "let n=0;const h=require('crypto').createHash('sha256');process.stdin.on('data',c=>{n+=c.length;h.update(c)});process.stdin.on('end',()=>console.log('GATEWAY_JSON:'+JSON.stringify({n,sha:h.digest('hex')})))";
  const r = await run(node, ['-e', reader], { input: bytes });
  assert.equal(r.code, 0);
  const result = JSON.parse(String(r.stdout).split('GATEWAY_JSON:')[1]);
  assert.equal(result.n, bytes.length);
  assert.equal(result.sha, crypto.createHash('sha256').update(bytes).digest('hex'));
});

test('runner: a reader that stops taking stdin is killed fast, saying how far it got', async () => {
  const started = Date.now();
  const r = await run(node, ['-e', 'setInterval(()=>{},1000)'], { input: crypto.randomBytes(8 * 1024 * 1024), stallMs: 1500, timeoutMs: 60_000 });
  assert.match(String(r.problem), /the transfer stalled: \d+ of 8388608 bytes sent, nothing more taken for 2s/);
  assert.ok(Date.now() - started < 15_000, 'well before the overall time limit');
});

test('runner: the overall time limit reports progress instead of a bare exit code', async () => {
  const r = await run(node, ['-e', 'process.stdin.resume();setInterval(()=>{},1000)'], { input: Buffer.from('x'), timeoutMs: 1000 });
  assert.equal(r.problem, 'timed out after 1s (1 of 1 bytes sent)');
  const quiet = await run(node, ['-e', 'setInterval(()=>{},1000)'], { timeoutMs: 500 });
  assert.equal(quiet.problem, 'timed out after 1s');
});

test('runner: exit codes, stderr and raw bytes come back; a missing program rejects', async () => {
  const failed = await run(node, ['-e', "process.stderr.write('one\\ntwo\\n');process.stdout.write('out');process.exit(3)"]);
  assert.deepEqual([failed.code, failed.stdout, failed.stderr, failed.problem], [3, 'out', 'one\ntwo\n', undefined]);
  const bytes = await run(node, ['-e', 'process.stdout.write(Buffer.from([0,255,1]))'], { binary: true });
  assert.ok(Buffer.isBuffer(bytes.stdout));
  assert.deepEqual([...bytes.stdout], [0, 255, 1]);
  await assert.rejects(run('rag-no-such-program-for-tests', []), /ENOENT/);
});

test('runner: a detached start is its own process group, unref\'d, answering its pid', async () => {
  /** @type {*[]} */
  const spawned = [];
  const spawnImpl = /** @type {*} */ ((/** @type {string} */ command, /** @type {string[]} */ args, /** @type {*} */ options) => {
    const child = Object.assign(new EventEmitter(), { pid: 4321, unrefed: false, unref() { this.unrefed = true; } });
    spawned.push({ command, args, options, child });
    setImmediate(() => child.emit('spawn'));
    return child;
  });
  const r = await createProcessRunner({ spawnImpl })('C:\\R\\RobloxStudioBeta.exe', ['C:\\Games\\A b.rbxl'], { detached: true });
  assert.equal(r.pid, 4321);
  assert.deepEqual(spawned[0].options, { detached: true, stdio: 'ignore', windowsHide: false });
  assert.equal(spawned[0].child.unrefed, true);
});

test('the fake runner decodes PowerShell scripts, local and remote, and refuses calls it has no answer for', async () => {
  const enc = encodePowerShell("'hi'");
  assert.equal(scriptOf(['-NoProfile', '-EncodedCommand', enc]), "'hi'");
  assert.equal(scriptOf(['-T', 'igloo', `powershell -NoProfile -EncodedCommand ${enc}`]), "'hi'");
  assert.equal(scriptOf(['-c', 'ps']), 'ps');
  const fake = createFakeRunner([]);
  await assert.rejects(fake.run('ssh', ['x']), /no answer/);
});

test('no runner passed: the real hosts are stubs that name the v2 code, and never run anything', async () => {
  const machine = { id: 'agent', transport: { kind: /** @type {const} */ ('ssh'), command: 'ssh', args: ['agent', '/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP'] } };
  const host = createPlaceHost({ machine, os: 'mac', remote: true });
  await assert.rejects(host.listStudioProcesses(), (e) => e instanceof NotYetPorted && /no process runner/.test(e.message) && /lib\/place-hosts\.js:472/.test(e.message));
  await assert.rejects(/** @type {*} */ (host.readCapture)(['a']), NotYetPorted);
  assert.throws(() => realPlaceHosts({ rules: /** @type {*} */ ({}) }), /needs a process runner/);
});

test('realPlaceHosts picks each machine\'s adapter by its OS and reuses its ssh arguments', async () => {
  const w = await createFakeWorld({ machines: [{ id: 'win' }, { id: 'agent', os: 'mac', remote: true }, { id: 'odd', remote: true }] });
  // The fake world's machines carry no ssh arguments; give agent real-looking ones.
  w.router.backends.get('agent').machine.transport = { kind: 'ssh', command: 'ssh.exe', args: ['-T', 'agent', '/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP'] };
  w.rules.useValues({ machines: { win: { 'machines.os': 'windows' } } });
  const fake = createFakeRunner((call) => (call.command === 'ssh.exe' ? '88520 12:34 /Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio -placeId 9' : 'GATEWAY_JSON:[]'));
  const resolve = placeHostResolver({ router: w.router, rules: w.rules, make: realPlaceHosts({ rules: w.rules, run: fake.run }) });

  const win = resolve('win');
  assert.ok('host' in win);
  assert.equal(win.host.os, 'windows');
  assert.equal(win.host.remote, false);
  assert.deepEqual(await win.host.listStudioProcesses(), []);
  assert.equal(fake.calls[0].command, 'powershell.exe');

  const agent = resolve('agent');
  assert.ok('host' in agent);
  assert.equal(agent.host.os, 'mac');
  assert.deepEqual((await agent.host.listStudioProcesses()).map((p) => [p.pid, p.placeId]), [[88520, 9]]);
  assert.deepEqual(fake.calls[1].args, ['-T', 'agent', 'ps -axww -o pid=,etime=,command=']);

  const odd = resolve('odd');
  assert.equal('problem' in odd && odd.problem.rule, 'machines.os', 'an OS it cannot tell is the machines.os problem, as before');

  // The resolver's own fallback takes the runner too.
  const direct = placeHostResolver({ router: w.router, rules: w.rules, run: fake.run });
  const again = direct('win');
  assert.ok('host' in again);
  await again.host.fileExists('C:\\a.rbxl').catch(() => {});
  assert.equal(fake.calls.at(-1)?.command, 'powershell.exe');
});

test('studioProcessLister: a machine\'s Studio processes for the studios feature, null when it cannot be reached', async () => {
  const w = await createFakeWorld();
  /** @type {*} */
  let hostFor = null;
  const list = studioProcessLister(() => hostFor);
  assert.equal(list('win'), null, 'before the launch feature exists');
  hostFor = placeHostResolver({ router: w.router, rules: w.rules, make: (id) => /** @type {*} */ (w.hosts.get(id)) });
  w.hosts.get('win')?.addProcess({ pid: 7, placeId: 9 });
  assert.deepEqual((await list('win'))?.map((p) => p.pid), [7]);
  assert.equal(list('mars'), null);
});
