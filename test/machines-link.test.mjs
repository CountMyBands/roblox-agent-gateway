// A machine's link to its Studio MCP server (src/machines/backend.js) and the processes behind it: closing one that hangs,
// the servers left over from an earlier app, restarting a silent or outdated one, following Studio's updates, tools that
// come late, and programs started off the main thread. Fake links and process lists, or harmless processes started here:
// never a real Studio or machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { thisPc } from '../app/shell.js';
import { HEALTH_PING_TIMEOUT_MS } from '../src/constants/health.js';
import { STUDIO_HOST_RESULT_MARK } from '../src/constants/launches.js';
import { MACHINES_EMPTY_TOOLS_RELIST_MS } from '../src/constants/machines.js';
import { Activity } from '../src/core/activity.js';
import { runChild } from '../src/core/childRun.js';
import { execFileOffThread, offThreadPending } from '../src/core/offThreadExec.js';
import { killProcessTree, pidAlive } from '../src/core/processes.js';
import { stopStep } from '../src/core/stopStep.js';
import { Backend, studioMcpTransport } from '../src/machines/backend.js';
import { decodePowerShell } from '../src/machines/hosts/common.js';
import { createEndLeftovers } from '../src/machines/leftoverStudioMcp.js';
import { StaleLinks } from '../src/machines/staleLinks.js';
import { createRegistry } from '../src/rules/catalog/index.js';
import { MOCK, tmpDir, waitFor } from './helpers.mjs';

const PROTOCOL = '2025-06-18';
const TOOL = { name: 'list_roblox_studios', inputSchema: { type: 'object' } };

/**
 * A device link that answers the MCP handshake and the tool list.
 * @param {{pid?: number, tools?: () => object[], closes?: boolean}} [o]  closes: false: close() never settles, as with a Studio MCP process that never exits
 */
function fakeLink({ pid, tools = () => [TOOL], closes = true } = {}) {
  /** @type {*} */
  const link = {
    ...(pid ? { pid } : {}),
    closeCalls: 0,
    async start() {},
    /** @param {*} msg */
    async send(msg) {
      if (msg.id === undefined) return;
      const result = msg.method === 'initialize'
        ? { protocolVersion: PROTOCOL, capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } }
        : msg.method === 'tools/list' ? { tools: tools() } : {};
      queueMicrotask(() => link.onmessage?.({ jsonrpc: '2.0', id: msg.id, result }));
    },
    close() {
      link.closeCalls++;
      if (!closes) return new Promise(() => {});
      link.onclose?.();
      return Promise.resolve();
    },
  };
  return link;
}

/** Decisions naming a rule id, or a constant ('area.NAME'). @param {Activity} activity @param {string} reason */
const decisions = (activity, reason) => /** @type {*[]} */ (activity.list()).filter((e) => e.kind === 'decision' && (e.rule === reason || e.constant === reason));

// ------------------------------------------------------------------ closing a link that hangs

test('stop() gives up on a link that never closes and kills its process tree; a step of the gateway\'s stop that hangs is left behind too', async (t) => {
  // A real process that never exits on its own. Without the limit an update would hang with it.
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60_000)'], { stdio: 'ignore', windowsHide: true });
  const exited = new Promise((resolve) => child.once('exit', resolve));
  t.after(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } });
  assert.ok(child.pid);

  const rules = createRegistry();
  const activity = new Activity(rules);
  const link = fakeLink({ pid: child.pid, closes: false });
  /** @type {number[]} */
  const killed = [];
  const b = new Backend({ id: 'dev', transport: { kind: 'device', command: '' } }, { rules, activity, deviceLink: /** @type {*} */ ({ transport: () => link }), studioMcp: null },
    { closeTimeoutMs: 100, killTree: async (pid) => { killed.push(pid); await killProcessTree(pid); } });
  assert.equal(await b.connect(), true, b.lastError ?? '');
  await b.stop({ disabled: true });
  assert.equal(link.closeCalls, 1);
  assert.deepEqual(killed, [child.pid]);
  assert.equal(b.state, 'disabled');
  const closed = decisions(activity, 'health.HEALTH_STOP_CLOSE_TIMEOUT_MS');
  assert.equal(closed.length, 1);
  assert.equal(closed[0].machine, 'dev');
  assert.match(closed[0].summary, new RegExp(`process ${child.pid} and the processes it started were killed`));
  await exited; // the process tree really ended

  assert.equal(await stopStep('the stuck feature', () => new Promise(() => {}), { activity, timeoutMs: 50 }), false);
  assert.match(decisions(activity, 'health.HEALTH_STOP_STEP_TIMEOUT_MS')[0].summary, /the stuck feature did not finish stopping/);
});

// On Windows the server runs under cmd.exe (mcp.bat): one that had stopped answering outlived its link and kept the port
// every Studio there connects to, so no test copy connected on that machine again (2026-12-31).
test('a stuck Studio MCP server ends with its link, on Windows also the one under the .bat', async (t) => {
  const dir = tmpDir();
  const script = path.join(dir, 'server.mjs');
  const noted = path.join(dir, 'pid.txt');
  const pid = () => (fs.existsSync(noted) ? Number(fs.readFileSync(noted, 'utf8')) : 0);
  // It notes its pid and never reads its input, so it never sees it close.
  fs.writeFileSync(script, `import fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(noted)}, String(process.pid));\nsetInterval(() => {}, 60_000);\n`, 'utf8');
  t.after(() => { if (pid() && pidAlive(pid())) process.kill(pid(), 'SIGKILL'); });
  const windows = process.platform === 'win32';
  if (windows) fs.writeFileSync(path.join(dir, 'mcp.bat'), `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`, 'utf8');
  const link = studioMcpTransport(windows
    ? { kind: 'local', command: 'cmd.exe', args: ['/c', `cd /d ${dir} && .\\mcp.bat`], env: {} }
    : { kind: 'local', command: process.execPath, args: [script], env: {} }, { endWaitMs: 300 });
  let closed = 0;
  link.onclose = () => { closed += 1; };
  await link.start();
  await waitFor(() => pid() > 0, undefined, 'the server to note its pid');
  if (windows) assert.notEqual(link.pid, pid(), 'the server runs under cmd.exe');
  await link.close();
  await waitFor(() => !pidAlive(pid()), undefined, 'the stuck server to end');
  await waitFor(() => closed === 1, undefined, 'the link to say once that it closed');
});

// ------------------------------------------------------------------ servers left over from an earlier app (leftoverStudioMcp.js)
// One that hung and outlived its app kept the port every Studio there connects to, so no test copy connected on that
// machine until a person ended it by hand (2026-12-31). Before a link opens they are ended.

// This PC's own link, as the app starts it, and the command line Windows gives the cmd.exe of it.
const LINK = /** @type {import('../src/machines/backend.js').Transport} */ (thisPc('win32', 'pc')?.transport);
const LINK_LINE = `${LINK.command} ${LINK.args?.[0]} "${LINK.args?.[1]}"`;

/**
 * A Windows PC with these processes, as its own programs list and end them. line: the command line, when it can be read.
 * @param {{pid: number, ppid: number, name: string, at?: number, line?: string}[]} processes
 * @param {{fail?: string}} [o]  fail: the program that fails
 */
function computer(processes, { fail } = {}) {
  let running = [...processes];
  /** @type {number[]} */
  const ended = [];
  /** @type {string[]} */
  const said = [];
  const run = async (/** @type {string} */ command, /** @type {string[]} */ args) => {
    const answer = (stdout = '') => ({ code: 0, stdout, stderr: '' });
    if (command === fail) return { code: 1, stdout: '', stderr: 'Access denied' };
    if (command === 'tasklist') {
      const name = args[1].replace('IMAGENAME eq ', '');
      return answer(running.filter((p) => p.name === name).map((p) => `"${p.name}","${p.pid}","Console","1","9,000 K"`).join('\r\n') || 'INFO: No tasks are running which match the specified criteria.');
    }
    if (command === 'taskkill') {
      const pid = Number(args[args.indexOf('/PID') + 1]);
      assert.equal(args[args.indexOf('/FI') + 1], 'IMAGENAME eq StudioMCP.exe', 'only ever a Studio MCP server');
      assert.equal(args.includes('/T'), false, 'never what it started');
      ended.push(pid);
      running = running.filter((p) => p.pid !== pid);
      return answer();
    }
    assert.match(decodePowerShell(args.at(-1) ?? ''), /Win32_Process/);
    return answer(`${STUDIO_HOST_RESULT_MARK}${JSON.stringify(running.map((p) => ({ pid: p.pid, ppid: p.ppid, mcp: p.name === 'StudioMCP.exe', at: p.at ?? 0, line: p.name === 'cmd.exe' ? p.line ?? null : null })))}`);
  };
  const endLeftovers = createEndLeftovers({
    run: /** @type {*} */ (run), platform: 'win32', waitMs: 5_000, sleep: async () => {},
    alive: (pid) => running.some((p) => p.pid === pid),
    kill: () => { throw new Error('taskkill ends them on Windows'); },
  });
  return { ended, said, look: () => endLeftovers((line) => { said.push(line); }, LINK) };
}

test('a leftover Studio MCP server is ended; one whose parent still runs is left alone', async () => {
  const pc = computer([
    { pid: 900, ppid: 4, name: 'RobloxStudioBeta.exe', at: 50 }, { pid: 10, ppid: 4, name: 'cmd.exe', at: 90 },
    { pid: 20, ppid: 10, name: 'StudioMCP.exe', at: 100 }, { pid: 21, ppid: 11, name: 'StudioMCP.exe', at: 80 },
  ]);
  await pc.look();
  assert.deepEqual(pc.ended, [21]);
});

test('a Studio MCP server that may still be used is left alone, and so is every one when the PC cannot be looked at', async () => {
  const server = { pid: 20, ppid: 10, name: 'StudioMCP.exe', at: 100 };
  const app = (/** @type {number} */ pid) => ({ pid, ppid: 4, name: 'Gateway.exe', at: 80 });
  const cmd = (/** @type {number} */ ppid, /** @type {string|undefined} */ line) => ({ pid: 10, ppid, name: 'cmd.exe', at: 90, line });
  for (const [what, processes] of /** @type {[string, Parameters<typeof computer>[0]][]} */ ([
    ['the app above its cmd.exe still runs', [app(5), cmd(5, LINK_LINE), server]],
    ['the app above its cmd.exe is this one', [app(process.pid), cmd(process.pid, LINK_LINE), server]],
    ['its cmd.exe has another command line (a window a person opened)', [cmd(5, '"C:\\Windows\\system32\\cmd.exe"'), server]],
    ["its cmd.exe's command line can't be read", [cmd(5, undefined), server]],
    ["this app's own, whatever the clock said when each started", [{ ...app(process.pid), at: 500 }, { ...server, ppid: process.pid }]],
  ])) {
    const pc = computer(processes);
    await pc.look();
    assert.deepEqual([pc.ended, pc.said], [[], []], what);
  }
  for (const fail of ['tasklist', 'powershell.exe']) {
    const pc = computer([server], { fail });
    await pc.look();
    assert.deepEqual(pc.ended, [], `${fail} fails`);
    assert.equal(pc.said.length, 1);
    assert.match(pc.said[0], /^could not look for leftover Studio MCP servers, so none was ended: .*Access denied/);
  }
});

// ------------------------------------------------------------------ restarting a link

// On 2026-12-11 the hub's network adapter reset itself for 15 s: a call timed out, its ping went over the dead link and
// failed, and the gateway restarted that machine's StudioMCP for nothing.
test('after a timed-out call a paired machine\'s StudioMCP is restarted only when its app answers and it stays silent', async () => {
  for (const [what, { appAnswers, pings, outcome, skipped, says }] of Object.entries({
    'the app does not answer either: the link is down': { appAnswers: false, pings: [], outcome: 'app-silent', skipped: 'health.HEALTH_NO_RESTART_WHILE_APP_SILENT', says: /Did not restart 'edu' after 'execute_luau' on edu:fc1f5db8 timed out: its app did not answer/ },
    'its ping was only held up on the way (a sync filled the link)': { appAnswers: true, pings: [false, true], outcome: 'answers', skipped: 'health.HEALTH_PING_AGAIN_BEFORE_RESTART', says: /its Studio MCP server answered a second ping/ },
    'it stays silent': { appAnswers: true, pings: [], outcome: 'restarted', skipped: null, says: null },
  })) {
    const rules = createRegistry();
    const activity = new Activity(rules);
    /** @type {*[]} */
    const appCalls = [];
    const deviceLink = {
      transport: () => fakeLink(),
      /** @param {string} machine @param {string} method @param {*} _params @param {{timeoutMs?: number}} [o] */
      call: async (machine, method, _params, o = {}) => {
        appCalls.push([machine, method, o.timeoutMs]);
        if (!appAnswers) throw new Error(`'${machine}' did not answer`);
        return { pong: true };
      },
    };
    const b = new Backend({ id: 'edu', transport: { kind: 'device', command: '' } }, { rules, activity, deviceLink: /** @type {*} */ (deviceLink), studioMcp: null });
    assert.equal(await b.connect(), true, b.lastError ?? '');
    const answers = [...pings];
    b.answersPing = async () => answers.shift() ?? false;
    /** @type {string[]} */
    const restarts = [];
    b.restart = /** @type {*} */ (async (/** @type {string} */ reason) => { restarts.push(reason); });
    assert.equal(await b.restartIfSilent('edu:fc1f5db8', 'execute_luau'), outcome, what);
    assert.equal(restarts.length, outcome === 'restarted' ? 1 : 0, what);
    assert.deepEqual(appCalls, [['edu', 'ping', HEALTH_PING_TIMEOUT_MS]], "the app's own ping, with the ping's time limit");
    if (skipped) assert.match(decisions(activity, skipped)[0].summary, /** @type {RegExp} */ (says));
    await b.stop({ disabled: true });
  }
});

test('machines.staleLinkRestart: the link restarts only once nothing runs there, and only that machine\'s link', async (t) => {
  const error = 'MCP error -32603: Client proxy is out of date, restart to update';
  /** A fake machine link: restart() bumps its generation, as a real reconnect does. @param {string} id */
  const backend = (id) => ({
    id, enabled: true, state: 'connected', generation: 1, inFlight: 0, restarts: /** @type {string[]} */ ([]),
    /** @param {string} why */
    async restart(why) { this.restarts.push(why); this.generation += 1; },
  });
  const activity = new Activity(createRegistry());
  const edu = backend('edu');
  const home = backend('home');
  /** @type {string[]} */
  let running = ['run_playtest Jungle Base in edu:copy-2'];
  const links = new StaleLinks({ backends: /** @type {*} */ (new Map([['edu', edu], ['home', home]])), activity, busy: (m) => (m === 'edu' ? running : []), now: () => 1_000_000, everyMs: 60_000 });
  t.after(() => links.stop());
  links.note({ machine: 'edu', studio: 'edu:copy-1', tool: 'execute_luau', error });
  edu.inFlight = 1;
  await links.tick();
  assert.deepEqual(edu.restarts, [], 'a copy in Play and a call in flight hold the restart');
  assert.deepEqual(links.noteOf('edu')?.waitingFor, ['run_playtest Jungle Base in edu:copy-2', '1 call in flight']);
  running = [];
  await links.tick();
  assert.deepEqual(edu.restarts, [], 'still a call in flight');
  edu.inFlight = 0;
  await links.tick();
  assert.equal(edu.restarts.length, 1);
  assert.match(edu.restarts[0], /Client proxy is out of date/);
  assert.deepEqual(home.restarts, [], 'no other machine restarts');
  assert.equal(links.isStale('edu'), false, 'the restart clears the mark');
  const restarted = decisions(activity, 'machines.staleLinkRestart').filter((d) => d.action === 'restart');
  assert.equal(restarted.length, 1);
  assert.match(restarted[0].summary, /^Restarting 'edu''s Studio link: its Studio updated under it .* and nothing runs there now$/);
});

// ------------------------------------------------------------------ connecting

// A command naming an old Roblox\Versions\version-* folder is swapped at every (re)connect for the current Studio's
// StudioMCP.exe (MACHINES_FOLLOW_STUDIO_UPDATES); the resolver is a fake.
test('a local machine runs the current Studio at every connect; Activity records each change once', async (t) => {
  const OLD = 'C:\\Users\\someone\\AppData\\Local\\Roblox\\Versions\\version-old\\StudioMCP.exe';
  const rules = createRegistry();
  const activity = new Activity(rules);
  // The configured command names an old version folder; the resolver answers
  // the node running the mock Studio MCP server, standing in for the current StudioMCP.exe.
  let current = process.execPath;
  /** @type {string[]} */
  const asked = [];
  const studioMcp = async (/** @type {string} */ command) => { asked.push(command); return command === current ? { command, changed: false } : { command: current, changed: true, from: command }; };
  const machine = { id: 'win', transport: { kind: /** @type {const} */ ('local'), command: OLD, args: [MOCK], env: { MOCK_NAME: 'win' } } };
  const b = new Backend(machine, { rules, activity, studioMcp });
  t.after(() => b.stop({ disabled: true }));
  assert.equal(await b.connect(), true, b.lastError ?? '');
  assert.ok(b.tools.length > 0);
  const followed = () => decisions(activity, 'machines.MACHINES_FOLLOW_STUDIO_UPDATES');
  assert.equal(followed().length, 1);
  assert.equal(followed()[0].machine, 'win');
  assert.match(followed()[0].summary, /current Studio's MCP server/);
  assert.equal(followed()[0].detail.configured, OLD);

  // A reconnect that finds the same Studio logs nothing new.
  assert.equal(await b.restart('test'), true);
  assert.equal(followed().length, 1);
  assert.deepEqual(asked, [OLD, OLD]);

  // Studio updates again (the same node under another spelling of its path): one more entry.
  current = `${path.dirname(process.execPath)}${path.sep}.${path.sep}${path.basename(process.execPath)}`;
  assert.equal(await b.restart('test'), true);
  assert.equal(followed().length, 2);
  assert.equal(followed()[1].detail.command, current);
});

// No Studio has connected to it yet, as right after a gateway restart: it lists no tools at first.
test('MACHINES_EMPTY_TOOLS_RELIST_MS: a Studio MCP that never says its tools changed is asked again until it has some', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  /** @type {object[]} */
  let tools = [];
  let asked = 0;
  const activity = new Activity(createRegistry());
  const b = new Backend({ id: 'home', transport: { kind: 'device', command: '' } },
    { rules: createRegistry(), activity, deviceLink: /** @type {*} */ ({ transport: () => fakeLink({ tools: () => { asked += 1; return tools; } }) }), studioMcp: null });
  t.after(() => b.stop({ disabled: true }));
  /** The wait between two looks passes, and what it started is done. */
  const wait = async () => {
    t.mock.timers.tick(MACHINES_EMPTY_TOOLS_RELIST_MS);
    for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
  };
  assert.equal(await b.connect(), true, b.lastError ?? '');
  await wait();
  assert.deepEqual([asked, b.tools.length], [2, 0]);
  tools = [TOOL];
  await wait();
  assert.deepEqual([asked, b.tools.length], [3, 1]);
  assert.ok(activity.list().some((e) => /^tool list now 1 tools \(was 0\): it had none at connect$/.test(/** @type {*} */ (e).message ?? '')));
  await wait();
  assert.equal(asked, 3, 'asked no more once it has some');
});

// ------------------------------------------------------------------ programs the gateway starts (offThreadExec.js, childRun.js)

// Windows' slow process starts held the main thread, and every window and agent's call with it (2026-12-13 hub stalls).
test('APP_EXEC_OFF_MAIN_THREAD: a program is started off the main thread, and answers as with execFile', async () => {
  const children = () => /** @type {*} */ (process)._getActiveHandles().filter((/** @type {*} */ h) => h?.constructor?.name === 'ChildProcess').length;
  const before = children();
  const answer = new Promise((resolve) => {
    execFileOffThread(process.execPath, ['-e', 'process.stdout.write("out"); process.stderr.write("err"); process.exitCode = 3'], {}, (error, stdout, stderr) => resolve([error?.code, stdout, stderr]));
  });
  assert.deepEqual([offThreadPending(), children()], [1, before], 'it waits for the worker; this thread started nothing');
  assert.deepEqual(await answer, [3, 'out', 'err']);
  assert.equal(offThreadPending(), 0);
});

test('whileSilent: the time limit counts from the last output, and output a held thread had not read yet counts', async () => {
  const limits = { timeoutMs: 200, stallMs: 200, outputMaxBytes: 1e6, stderrKeepChars: 1000, inputChunkBytes: 1000 };
  /** A child that prints what it is told to, and ends when killed. */
  const child = (/** @type {(print: (text: string) => void, exit: () => void) => void} */ does, o = {}) => runChild(() => {
    const c = /** @type {*} */ (new EventEmitter());
    Object.assign(c, { stdout: new EventEmitter(), stderr: new EventEmitter(), exitCode: null });
    const end = (/** @type {number|null} */ code) => { if (c.exitCode === null) { c.exitCode = code ?? 1; setImmediate(() => c.emit('close', code)); } };
    c.kill = () => end(null);
    does((text) => c.stdout.emit('data', Buffer.from(text)), () => end(0));
    return c;
  }, limits, 'git', [], { binary: true, ...o });
  /** Eight letters, one every 50 ms: twice the limit in all. */
  const slow = (/** @type {(text: string) => void} */ print, /** @type {() => void} */ exit) => { let n = 0; const timer = setInterval(() => { print('x'); if (++n === 8) { clearInterval(timer); exit(); } }, 50); };
  const [moving, whole, hung] = await Promise.all([child(slow, { whileSilent: true }), child(slow), child(() => {}, { whileSilent: true })]);
  assert.deepEqual([moving.problem, moving.stdout.toString()], [undefined, 'xxxxxxxx'], 'still printing after twice the limit');
  assert.match(String(whole.problem), /^timed out/, 'without it the limit is for the whole of it');
  assert.match(String(hung.problem), /^timed out/, 'one that hangs is still stopped');
  // This thread stands still past the limit, as a slow process start or a PC out of memory holds it: what the program
  // printed meanwhile is read right after the time limit's own timer, and counts.
  const held = child((print, exit) => { setImmediate(() => { setImmediate(() => { print('answer'); exit(); }); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300); }); }, { whileSilent: true });
  const answer = await held;
  assert.deepEqual([answer.problem, answer.code, answer.stdout.toString()], [undefined, 0, 'answer']);
});
