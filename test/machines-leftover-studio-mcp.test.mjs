// Before a Studio link opens, the Studio MCP servers left over from an earlier app are ended (leftoverStudioMcp.js): one
// that hung and outlived its app kept the port every Studio there connects to, so no test copy connected on that machine
// until a person ended it by hand (2026-12-31). Only fake process lists here: no real process is listed or ended.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createEndLeftovers } from '../src/machines/leftoverStudioMcp.js';
import { studioMcpTransport, Backend } from '../src/machines/backend.js';
import { thisPc } from '../app/shell.js';
import { decodePowerShell } from '../src/machines/hosts/common.js';
import { STUDIO_HOST_RESULT_MARK } from '../src/constants/launches.js';

// This PC's own link, as the app starts it, and the command line Windows gives the cmd.exe of it.
const LINK = /** @type {import('../src/machines/backend.js').Transport} */ (thisPc('win32', 'pc')?.transport);
const LINK_LINE = `${LINK.command} ${LINK.args?.[0]} "${LINK.args?.[1]}"`;

/**
 * A computer with these processes, as its own programs list and end them. line: the command line, when it can be read.
 * @param {{pid: number, ppid: number, name: string, at?: number, line?: string}[]} processes
 * @param {{platform?: string, fail?: string, stuck?: boolean, slow?: Promise<*>, waitMs?: number}} [o]
 *   fail: the program that fails; stuck: nothing ends; slow: what the listing waits for
 */
function computer(processes, { platform = 'win32', fail, stuck = false, slow, waitMs = 5_000 } = {}) {
  let running = [...processes];
  /** @type {number[]} */
  const ended = [];
  /** @type {string[]} */
  const ran = [];
  /** @type {string[]} */
  const said = [];
  const end = (/** @type {number} */ pid) => { ended.push(pid); if (!stuck) running = running.filter((p) => p.pid !== pid); };
  const run = async (/** @type {string} */ command, /** @type {string[]} */ args) => {
    ran.push(command);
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
      end(pid);
      return answer();
    }
    if (slow) await slow;
    if (command === '/bin/ps') return answer(running.map((p) => `  ${p.pid}  ${p.ppid} ${p.name}`).join('\n'));
    assert.match(decodePowerShell(args.at(-1) ?? ''), /Win32_Process/);
    return answer(`${STUDIO_HOST_RESULT_MARK}${JSON.stringify(running.map((p) => ({ pid: p.pid, ppid: p.ppid, mcp: p.name === 'StudioMCP.exe', at: p.at ?? 0, line: p.name === 'cmd.exe' ? p.line ?? null : null })))}`);
  };
  const endLeftovers = createEndLeftovers({
    run: /** @type {*} */ (run), platform, waitMs, sleep: async () => {},
    alive: (pid) => running.some((p) => p.pid === pid),
    kill: (pid, sig) => { assert.equal(sig, 'SIGKILL'); end(pid); },
  });
  return { ended, ran, said, look: () => endLeftovers((line) => { said.push(line); }, LINK) };
}

const STUDIO = { pid: 900, ppid: 4, name: 'RobloxStudioBeta.exe', at: 50 };

test('one whose parent is gone is ended, and the log says which and why', async () => {
  const pc = computer([STUDIO, { pid: 20, ppid: 10, name: 'StudioMCP.exe', at: 100 }]);
  await pc.look();
  assert.deepEqual(pc.ended, [20]);
  assert.deepEqual(pc.said, ['ended a leftover Studio MCP server (process 20): the program that started it (process 10) is gone']);
});

test('one whose parent still runs is left alone, beside one that is ended', async () => {
  const pc = computer([STUDIO, { pid: 10, ppid: 4, name: 'cmd.exe', at: 90 }, { pid: 20, ppid: 10, name: 'StudioMCP.exe', at: 100 }, { pid: 21, ppid: 11, name: 'StudioMCP.exe', at: 80 }]);
  await pc.look();
  assert.deepEqual(pc.ended, [21]);
});

test('a parent id given to a process that started later counts as gone; the same moment or an unknown one does not', async () => {
  const pc = computer([
    { pid: 10, ppid: 4, name: 'notepad.exe', at: 500 }, { pid: 20, ppid: 10, name: 'StudioMCP.exe', at: 100 },
    { pid: 11, ppid: 4, name: 'node.exe', at: 100 }, { pid: 21, ppid: 11, name: 'StudioMCP.exe', at: 100 },
    { pid: 12, ppid: 4, name: 'node.exe', at: 0 }, { pid: 22, ppid: 12, name: 'StudioMCP.exe', at: 100 },
    { pid: 13, ppid: 4, name: 'node.exe', at: 500 }, { pid: 23, ppid: 13, name: 'StudioMCP.exe', at: 0 },
  ]);
  await pc.look();
  assert.deepEqual(pc.ended, [20]);
  assert.match(pc.said[0], /process 10 is another one now, started after it/);
});

test("this app's own server is never left over, whatever the clock said when each started", async () => {
  const pc = computer([{ pid: process.pid, ppid: 4, name: 'node.exe', at: 500 }, { pid: 20, ppid: process.pid, name: 'StudioMCP.exe', at: 100 }]);
  await pc.look();
  assert.deepEqual(pc.ended, []);
});

test('nothing but a Studio MCP server is ever ended, parent or not', async () => {
  const pc = computer([{ ...STUDIO, ppid: 77 }, { pid: 30, ppid: 78, name: 'cmd.exe', at: 10 }, { pid: 10, ppid: 4, name: 'node.exe', at: 1 }, { pid: 20, ppid: 10, name: 'StudioMCP.exe', at: 5 }]);
  await pc.look();
  assert.deepEqual([pc.ended, pc.said], [[], []]);
});

test("under the link's own cmd.exe: ended once the app above it is gone, its id given away or not", async () => {
  for (const other of [[], [{ pid: 5, ppid: 4, name: 'notepad.exe', at: 500 }]]) {
    const pc = computer([...other, { pid: 10, ppid: 5, name: 'cmd.exe', at: 90, line: LINK_LINE }, { pid: 20, ppid: 10, name: 'StudioMCP.exe', at: 100 }]);
    await pc.look();
    assert.deepEqual(pc.ended, [20], 'the server only: its cmd.exe ends by itself');
    assert.match(pc.said[0], /^ended a leftover Studio MCP server \(process 20\): it runs under cmd\.exe \(process 10\), and the program that started it .*gone/);
  }
});

for (const [what, app, line] of /** @type {[string, number|null, string|undefined][]} */ ([
  ['the app above it still runs', 5, LINK_LINE],
  ['the app above it is this one', process.pid, LINK_LINE],
  ['that cmd.exe has another command line (a window a person opened)', null, '"C:\\Windows\\system32\\cmd.exe"'],
  ["that cmd.exe's command line can't be read", null, undefined],
])) {
  test(`under a cmd.exe, left alone: ${what}`, async () => {
    const pc = computer([...(app ? [{ pid: app, ppid: 4, name: 'Gateway.exe', at: 80 }] : []), { pid: 10, ppid: app ?? 5, name: 'cmd.exe', at: 90, line }, { pid: 20, ppid: 10, name: 'StudioMCP.exe', at: 100 }]);
    await pc.look();
    assert.deepEqual([pc.ended, pc.said], [[], []]);
  });
}

test('no Studio MCP server at all: only the cheap list is asked, and nothing is said', async () => {
  const pc = computer([STUDIO]);
  await pc.look();
  assert.deepEqual([pc.ran, pc.said], [['tasklist'], []]);
});

for (const fail of ['tasklist', 'powershell.exe']) {
  test(`${fail} fails: nothing is ended, and the log says so`, async () => {
    const pc = computer([{ pid: 20, ppid: 10, name: 'StudioMCP.exe', at: 100 }], { fail });
    await pc.look();
    assert.deepEqual(pc.ended, []);
    assert.equal(pc.said.length, 1);
    assert.match(pc.said[0], /^could not look for leftover Studio MCP servers, so none was ended: .*Access denied/);
  });
}

test('a slow list does not hold the link up; what it finds is still ended', async () => {
  const slow = Promise.withResolvers();
  const pc = computer([{ pid: 20, ppid: 10, name: 'StudioMCP.exe', at: 100 }], { slow: slow.promise, waitMs: 20 });
  await pc.look();
  assert.deepEqual(pc.ended, []);
  assert.match(pc.said[0], /still looking/);
  slow.resolve(undefined);
  while (pc.said.length < 2) await new Promise((resolve) => { setImmediate(resolve); });
  assert.deepEqual(pc.ended, [20]);
});

test('one that does not end is said to need a person', async () => {
  const pc = computer([{ pid: 20, ppid: 10, name: 'StudioMCP.exe', at: 100 }], { stuck: true });
  await pc.look();
  assert.equal(pc.said.length, 1);
  assert.match(pc.said[0], /^could not end .*process 20.*End it by hand/);
});

test('Mac: one the first process took over is ended; one with its own parent is not', async () => {
  const exe = '/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP';
  const mac = computer([{ pid: 1, ppid: 0, name: '/sbin/launchd' }, { pid: 20, ppid: 1, name: exe }, { pid: 10, ppid: 1, name: '/Applications/Some App' }, { pid: 21, ppid: 10, name: exe }], { platform: 'darwin' });
  await mac.look();
  assert.deepEqual([mac.ended, mac.ran], [[20], ['/bin/ps']]);
});

test('the server starts only after the look, and never once its link was closed meanwhile', async () => {
  const looked = Promise.withResolvers();
  const link = studioMcpTransport({ kind: 'local', command: process.execPath, args: ['-e', ''], env: {} }, { before: () => /** @type {Promise<void>} */ (looked.promise) });
  const started = link.start();
  assert.equal(link.pid, null);
  await link.close();
  looked.resolve(undefined);
  await assert.rejects(started, /closed before its server started/);
  assert.equal(link.pid, null);
});

test("the hub's own link looks first, and Activity says what was ended and what was not looked at", async () => {
  /** @type {*[]} */
  const log = [];
  const left = { pid: 20, ppid: 10, why: 'gone' };
  /** @type {*} */
  let asked = null;
  const backend = new Backend(/** @type {*} */ ({ id: 'win', transport: { kind: 'local', command: process.execPath, args: ['-e', ''] } }), {
    rules: /** @type {*} */ ({ get: () => undefined }), activity: /** @type {*} */ ({ event: (/** @type {*} */ e) => log.push(e), decide: (/** @type {*} */ d) => log.push(d) }), studioMcp: null,
    endLeftovers: async (say, link) => { asked = link; say('ended one', [left]); say('could not look', []); },
  });
  await backend.connect();
  await backend.stop({ disabled: true });
  assert.deepEqual([asked.command, asked.args], [process.execPath, ['-e', '']]);
  assert.deepEqual(log[0], { constant: 'health.HEALTH_LEFTOVER_STUDIO_MCP_WAIT_MS', action: 'close', machine: 'win', summary: "Machine 'win': ended one", detail: { ended: [left] } });
  assert.deepEqual(log[1], { type: 'machine', machine: 'win', message: 'could not look' });
});
