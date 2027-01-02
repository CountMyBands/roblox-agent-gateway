// The Studio link log (src/machines/linkLog.js, linkSnapshot.js): what happened to each machine's Studio MCP server and
// what the machine looked like then is on the hub's disk. On 2026-12-31 one crashed when its PC ran out of memory, kept the
// port for over seven hours, and the hub had no line that said so. Fake processes only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Activity } from '../src/core/activity.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Backend } from '../src/machines/backend.js';
import { SNAPSHOT_METHOD, createLinkLog, isLinkEntry } from '../src/machines/linkLog.js';
import { createLineKeeper, createLinkSnapshot, listenersOn } from '../src/machines/linkSnapshot.js';
import { createFeature as createDeviceLoad } from '../src/features/deviceLoad/index.js';
import { createCopyStreaks } from '../src/features/launch/copyStreaks.js';
import { TEST_COPIES_NOT_CONNECTING_AFTER } from '../src/constants/testCopies.js';
import { HEALTH_LINK_LINES_KEPT, HEALTH_SNAPSHOT_LOADS } from '../src/constants/health.js';
import { STUDIO_HOST_RESULT_MARK } from '../src/constants/launches.js';
import { mockMachine, startGateway, tmpDir, waitFor } from './helpers.mjs';

const CRASH = "thread 'tokio-rt-worker' (35144) panicked at tokio/src/runtime/io/driver.rs:207:23:";
const REASON = 'unexpected error when polling the I/O driver: Os { code: 1450, kind: Uncategorized, message: "Insufficient system resources exist to complete the requested service." }';
const NETSTAT = ['', 'Active Connections', '', '  Proto  Local Address          Foreign Address        State           PID',
  '  TCP    127.0.0.1:13469        0.0.0.0:0              ABHOEREN        48072', '  TCP    127.0.0.1:13469        127.0.0.1:50444        HERGESTELLT     48072',
  '  TCP    127.0.0.1:50444        127.0.0.1:13469        HERGESTELLT     59396', '  TCP    0.0.0.0:135            0.0.0.0:0              ABHOEREN        1200'].join('\r\n');

/** @param {{file: string|null, flush: () => Promise<void>}} log */
const lines = async (log) => { await log.flush(); return fs.existsSync(log.file ?? '') ? fs.readFileSync(log.file ?? '', 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []; };

test('the log keeps what happened to a Studio MCP server, and nothing else', () => {
  for (const type of ['machine', 'stderr', 'health', 'sign-in']) assert.equal(isLinkEntry({ kind: 'event', type }), true, type);
  for (const type of ['call', 'rojo', 'device']) assert.equal(isLinkEntry({ kind: 'event', type }), false, type);
  for (const constant of ['health.HEALTH_PING_TIMEOUT_MS', 'testCopies.TEST_COPIES_NOT_CONNECTING_AFTER', 'signIn.SIGN_IN_STUDIO_MCP_OFF', 'signIn.SIGN_IN_STUDIO_MCP_TURN_ON', 'signIn.SIGN_IN_STUDIO_MCP_TURN_ON_BY_HAND']) assert.equal(isLinkEntry({ kind: 'decision', constant }), true, constant);
  assert.equal(isLinkEntry({ kind: 'decision', rule: 'playtests.takeOutFailingMachines' }), true);
  assert.equal(isLinkEntry({ kind: 'decision', rule: 'playtests.order' }), false);
});

test('a crash line and the two after it are told from the rest, and only the last lines are kept', () => {
  const k = createLineKeeper();
  assert.deepEqual(['WARN rmcp::service: response error', CRASH, REASON, 'note: run with', 'WARN later'].map((l) => k.add(l)), [null, 'crash', 'more', 'more', null]);
  for (let i = 0; i < HEALTH_LINK_LINES_KEPT; i += 1) k.add(`line ${i}`);
  assert.equal(k.lines().length, HEALTH_LINK_LINES_KEPT);
  assert.equal(k.lines()[0], 'line 0');
});

test('who listens on the Studio MCP port is read on a Windows of any language', () => {
  assert.deepEqual(listenersOn(NETSTAT, 13469), [48072]);
  assert.deepEqual(listenersOn(NETSTAT, 4747), []);
});

/** @param {*} said what PowerShell answers; an Error: it could not start */
const windows = (said) => createLinkSnapshot({ platform: 'win32', run: /** @type {*} */ (async (/** @type {string} */ command) => {
  if (command === 'netstat') return { code: 0, stdout: NETSTAT, stderr: '' };
  if (said instanceof Error) throw said;
  return { code: 0, stdout: `${STUDIO_HOST_RESULT_MARK}${JSON.stringify(said)}`, stderr: '' };
}) });

test('a snapshot of a Windows PC: memory, who holds the port, the Studios, and no name of any other program', async () => {
  const MB = 1024;
  const said = await windows({
    memory: { freeKb: 554 * MB, totalKb: 32604 * MB, commitFreeKb: 900 * MB, commitLimitKb: 90000 * MB, nonpagedPool: 2900 * MB * MB, pagedPool: 1700 * MB * MB },
    processes: [
      { name: 'RobloxStudioBeta', pid: 10, mb: 19155, handles: 1500, threads: 150, cpuSeconds: 90, startedAt: Date.parse('2026-12-31T12:29:40Z') },
      { name: 'StudioMCP', pid: 48072, ppid: 8168, mb: 20, handles: 300, threads: 27 }, { name: 'StudioMCP', pid: 59396, ppid: 64392, mb: 20, handles: 300, threads: 27 },
      { name: 'cmd', pid: 64392, mb: 5, handles: 60 }, { name: 'SecretProject', pid: 77, mb: 800, handles: 40 },
    ],
  })();
  assert.deepEqual(said.memory, { freeMb: 554, totalMb: 32604, commitFreeMb: 900, commitLimitMb: 90000, nonpagedPoolMb: 2900, pagedPoolMb: 1700 });
  assert.deepEqual(said.portHeldBy, [48072]);
  assert.deepEqual(said.programs?.studioMcp.map((p) => [p.pid, p.parentRuns]), [[48072, false], [59396, true]], 'the one holding the port has no parent');
  assert.equal(said.programs?.studio[0].startedAt, '2026-12-31T12:29:40.000Z');
  assert.deepEqual(said.others, { count: 2, mb: 805, biggestMb: 800 });
  assert.equal(said.handles, 2200);
  assert.doesNotMatch(JSON.stringify(said), /SecretProject/);
});

test('a PC too full to start PowerShell still says who holds the port, and why the rest is missing', async () => {
  assert.deepEqual(await windows(new Error('spawn ENOMEM'))(), { portHeldBy: [48072], problem: 'spawn ENOMEM' });
});

test('a snapshot of a Mac', async () => {
  const ran = /** @type {string[]} */ ([]);
  const said = await createLinkSnapshot({ platform: 'darwin', run: /** @type {*} */ (async (/** @type {string} */ command) => {
    ran.push(command);
    return command === '/bin/ps' ? { code: 0, stdout: '    1     0  2048 /sbin/launchd\n  500     1 20480 /Applications/RobloxStudio.app/Contents/MacOS/StudioMCP\n  600     1 4194304 /Applications/RobloxStudio.app/Contents/MacOS/RobloxStudio\n', stderr: '' } : { code: 0, stdout: '500\n', stderr: '' };
  }) })();
  assert.deepEqual(ran, ['/bin/ps', '/usr/sbin/lsof']);
  assert.deepEqual(said, { processes: 3, programs: { studioMcp: [{ pid: 500, mb: 20, ppid: 1, parentRuns: true }], studio: [{ pid: 600, mb: 4096 }] }, others: { count: 1, mb: 2, biggestMb: 2 }, portHeldBy: [500] });
});

/** A paired machine's Backend on a link log of its own. @param {(method: string) => Promise<*>} call what its app answers @param {{offers?: boolean, waitMs?: number}} [o] */
function paired(call, { offers = true, waitMs = 5_000 } = {}) {
  const devices = { offers: () => (offers ? { ok: true, connected: true, problem: '' } : { ok: false, connected: true, problem: "the app on 'pc' is too old" }), call: (/** @type {*} */ _m, /** @type {string} */ method) => call(method) };
  const log = createLinkLog({ dataDir: tmpDir(), waitMs, devices: () => /** @type {*} */ (devices), loads: () => [{ at: 'then', cpuPercent: 9, memoryPercent: 98 }] });
  const activity = new Activity(createRegistry(), { logs: [log] });
  const b = new Backend({ id: 'pc', transport: { kind: 'device', command: '' } }, { rules: createRegistry(), activity, studioMcp: null, snapshot: log.snapshot, deviceLink: { transport: () => null } });
  return { log, b };
}

test("a paired machine's server that crashed: both its lines and one snapshot of that machine are on the hub's disk", async () => {
  const asked = /** @type {string[]} */ ([]);
  const { log, b } = paired(async (method) => { asked.push(method); return { portHeldBy: [48072], lines: [CRASH, REASON] }; });
  b.noteStderrLine(CRASH);
  b.noteStderrLine(REASON);
  await waitFor(async () => (await lines(log)).some((l) => l.kind === 'snapshot'), 5000, 'the snapshot');
  const kept = await lines(log);
  assert.deepEqual(kept.filter((l) => l.type === 'stderr').map((l) => [l.machine, l.message]), [['pc', CRASH], ['pc', REASON]]);
  const shots = kept.filter((l) => l.kind === 'snapshot');
  assert.equal(shots.length, 1);
  assert.deepEqual(asked, [SNAPSHOT_METHOD]);
  assert.match(shots[0].why, /crashed: thread 'tokio-rt-worker'/);
  assert.deepEqual([shots[0].machine, shots[0].portHeldBy, shots[0].lines, shots[0].loads[0].memoryPercent], ['pc', [48072], [CRASH, REASON], 98]);
});

test('a restart takes the snapshot first, while the old server still runs', async () => {
  const order = /** @type {string[]} */ ([]);
  const { log, b } = paired(async () => { order.push('snapshot'); return {}; });
  b.stop = async () => { order.push('stop'); };
  b.connect = async () => { order.push('connect'); return true; };
  assert.equal(await b.restart('no ping answer'), true);
  assert.deepEqual(order, ['snapshot', 'stop', 'connect']);
  assert.equal((await lines(log)).find((l) => l.kind === 'snapshot').why, 'restarting: no ping answer');
});

test('a machine too slow for its snapshot is restarted all the same, and the snapshot is written when it comes', async () => {
  const slow = Promise.withResolvers();
  const { log, b } = paired(() => slow.promise, { waitMs: 20 });
  b.stop = async () => {};
  b.connect = async () => true;
  assert.equal(await b.restart('no ping answer'), true);
  assert.equal((await lines(log)).some((l) => l.kind === 'snapshot'), false);
  slow.resolve({ portHeldBy: [1] });
  await waitFor(async () => (await lines(log)).some((l) => l.kind === 'snapshot'), 5000, 'the late snapshot');
});

test('a link replaced while the snapshot was taken is not replaced again, and a machine turned off meanwhile stays off', async () => {
  let meanwhile = () => {};
  const { b } = paired(async () => { meanwhile(); return {}; });
  let stops = 0;
  const stop = b.stop.bind(b);
  b.stop = async (o) => { stops += 1; await stop(o); };
  b.connect = async () => true;
  meanwhile = () => { b.generation += 1; };
  assert.equal(await b.restart('one'), true);
  assert.equal(stops, 0);
  meanwhile = () => { b.halted = true; };
  await assert.rejects(b.restart('two'), /is stopped/);
  assert.equal(stops, 0);
});

test('an app from before snapshots, or one that fails, leaves a line that says so and fails nobody', async () => {
  const old = paired(async () => assert.fail('not asked'), { offers: false });
  await old.log.snapshot(old.b, 'why');
  assert.equal((await lines(old.log))[0].problem, "the app on 'pc' is too old");
  const broken = paired(async () => { throw new Error("'pc' did not answer"); });
  await broken.log.snapshot(broken.b, 'why');
  assert.equal((await lines(broken.log))[0].problem, "'pc' did not answer");
});

test('copies that stop connecting are told once per streak', () => {
  const raised = /** @type {string[]} */ ([]);
  const s = createCopyStreaks({ activity: new Activity(createRegistry()), onRaised: (m) => raised.push(m) });
  const fail = () => s.settled(/** @type {*} */ ({ testCopy: true, launched: true, machine: 'pc', outcome: 'failed', key: 'k' }));
  for (let i = 0; i < TEST_COPIES_NOT_CONNECTING_AFTER + 2; i += 1) fail();
  assert.deepEqual(raised, ['pc']);
});

test("a machine's last load readings are kept, the newest ones", async () => {
  let at = 0;
  const f = createDeviceLoad({
    rules: createRegistry(), router: { enabled: () => [{ id: 'hub' }] }, now: () => at,
    deps: { devices: /** @type {*} */ ({}), meter: /** @type {*} */ ({ read: async () => ({ cpuPercent: 1, memoryPercent: at, memoryCritical: false }) }) },
  });
  for (at = 1; at <= HEALTH_SNAPSHOT_LOADS + 1; at += 1) await f.readAll();
  assert.equal(f.recentOf('hub').length, HEALTH_SNAPSHOT_LOADS);
  assert.equal(f.recentOf('hub').at(-1)?.memoryPercent, HEALTH_SNAPSHOT_LOADS + 1);
  assert.deepEqual(f.recentOf('other'), []);
});

test('a real gateway: a connect and a restart of its own machine are in the log, with a snapshot line', async (t) => {
  const dataDir = tmpDir();
  const g = await startGateway([mockMachine('win')], { dataDir });
  t.after(() => g.close());
  await g.gw.backends.get('win')?.restart('gateway_restart tool');
  const file = `${dataDir}/logs/studio-link.jsonl`;
  const kept = () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  await waitFor(() => kept().filter((l) => /^connected \(/.test(l.message ?? '')).length === 2, 10000, 'both connects');
  assert.ok(kept().some((l) => l.message === 'restarting: gateway_restart tool'));
  assert.equal(kept().find((l) => l.kind === 'snapshot').why, 'restarting: gateway_restart tool');
});
