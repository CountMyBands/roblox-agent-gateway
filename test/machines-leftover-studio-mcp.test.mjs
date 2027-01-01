// Before a Studio link opens, the Studio MCP servers left over from an earlier app are ended (leftoverStudioMcp.js): one
// that hung and outlived its app kept the port every Studio there connects to, so no test copy connected on that machine
// until a person ended it by hand (2026-12-31). Only fake process lists here: no real process is listed or ended.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createEndLeftovers } from '../src/machines/leftoverStudioMcp.js';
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

test('one whose parent still runs is left alone, beside one that is ended', async () => {
  const pc = computer([STUDIO, { pid: 10, ppid: 4, name: 'cmd.exe', at: 90 }, { pid: 20, ppid: 10, name: 'StudioMCP.exe', at: 100 }, { pid: 21, ppid: 11, name: 'StudioMCP.exe', at: 80 }]);
  await pc.look();
  assert.deepEqual(pc.ended, [21]);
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

for (const fail of ['tasklist', 'powershell.exe']) {
  test(`${fail} fails: nothing is ended, and the log says so`, async () => {
    const pc = computer([{ pid: 20, ppid: 10, name: 'StudioMCP.exe', at: 100 }], { fail });
    await pc.look();
    assert.deepEqual(pc.ended, []);
    assert.equal(pc.said.length, 1);
    assert.match(pc.said[0], /^could not look for leftover Studio MCP servers, so none was ended: .*Access denied/);
  });
}
