// @ts-check
// Ends the Studio MCP servers that nobody is left to use, before a machine's own link starts one.
//
// Studio MCP is a stdio server: only the program that started it can talk to it, and it ends when that program closes its
// input. One that hangs never sees its input close. It then outlives its link and keeps the port every Studio on that
// computer connects to, so every later server there lists no tools and no test copy connects, whoever starts it. Closing
// a link ends its own server with everything under it (backend.js StudioMcpTransport); this is for the ones left by an
// app that could not: an older version, or one that crashed.
//
// Left over is only what can be proven: a Studio MCP server whose parent process is gone.
//   - Windows keeps a dead parent's id on its children and gives that id out again, so a parent that started after its
//     child is another process and the real one is gone.
//   - On a Mac the system's first process takes over a child whose parent ended.
// On a Windows PC a paired machine's app runs it under a cmd.exe, which waits for it. Windows ends that cmd.exe with an app
// built on Node, but one that another program started with the same command, as Studio sets it up, can outlive its program.
// So a server under a cmd.exe is left over too when that cmd.exe's own parent is gone by the same proof, and its command
// line is the one this link starts its server with (a window a person opened and ran it from has another). Only the server
// is ended; the cmd.exe then ends by itself. A command line that can't be read proves nothing.
// Any other whose parent still runs belongs to someone else (another AI program there, another gateway) and is never touched,
// nor is anything that is not a Studio MCP server.
import path from 'node:path';
import { HEALTH_LEFTOVER_STUDIO_MCP_WAIT_MS } from '../constants/health.js';
import { STUDIO_HOST_POWERSHELL_ARGS, STUDIO_HOST_POWERSHELL_LOCAL } from '../constants/launches.js';
import { PROCESS_KILL_GRACE_MS, PROCESS_KILL_POLL_MS } from '../constants/machines.js';
import { pidAlive } from '../core/processes.js';
import { sleep as realSleep } from '../core/sleep.js';
import { errorText } from '../core/text.js';
import { MARK, commands, encodePowerShell, extractResult } from './hosts/common.js';

/**
 * @typedef {{pid: number, ppid: number, mcp: boolean, at: number, line?: string|null}} Listed  one process; mcp: a Studio MCP server; at: when it started (epoch ms, 0: not known); line: a cmd.exe's command line, when it can be read
 * @typedef {{pid: number, ppid: number, why: string}} Leftover
 * @typedef {(line: string, ended: Leftover[]) => void} Say  one line for the log; ended: what it says was ended ([]: nothing)
 * @typedef {{command: string, args?: string[]}} Started  what the link starts its server with
 * @typedef {(say: Say, link: Started) => Promise<void>} EndLeftovers  never throws, and never takes longer than its time limit
 */

const WINDOWS_EXE = 'StudioMCP.exe';
const MAC_EXE = 'StudioMCP';
const WINDOWS_SHELL = 'cmd.exe';
const MAC_FIRST_PROCESS = 1; // not-a-rule: launchd's process id

/** Every process's id, parent and start time, whether it is a Studio MCP server, and a cmd.exe's command line. Any failure fails the whole listing. @param {string} exe */
const psTree = (exe) => `$ErrorActionPreference='Stop'
$r=@(Get-CimInstance Win32_Process|%{@{pid=[int]$_.ProcessId;ppid=[int]$_.ParentProcessId;mcp=($_.Name -eq '${exe}');line=$(if($_.Name -eq '${WINDOWS_SHELL}'){$_.CommandLine});at=$(if($_.CreationDate){[long]([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds()}else{0})}})
'${MARK}'+(ConvertTo-Json -Compress -InputObject $r)`;

/** A command line without its quotes: a program is started with some around an argument that has spaces. @param {string} line */
const unquoted = (line) => line.replaceAll('"', '').trim();

/**
 * The Studio MCP servers in a list that nobody is left to use.
 * @param {Listed[]} list
 * @param {{alive: (pid: number) => boolean, link: Started, platform?: string, self?: number}} o  alive: whether a process runs now; self: this app, whose own servers are never left over
 * @returns {Leftover[]}
 */
export function leftoverStudioMcps(list, { alive, link, platform = process.platform, self = process.pid }) {
  const byPid = new Map(list.map((p) => [p.pid, p]));
  const ours = unquoted([link.command, ...(link.args ?? [])].join(' '));
  /** Why the program that started a process is certainly gone, or null. @param {Listed} p @returns {string|null} */
  const parentGone = ({ ppid, at }) => {
    if (!(ppid > 0) || ppid === self) return null;
    if (platform === 'darwin') return ppid === MAC_FIRST_PROCESS ? 'the program that started it is gone' : null;
    if (!alive(ppid)) return `the program that started it (process ${ppid}) is gone`;
    return at > 0 && (byPid.get(ppid)?.at ?? 0) > at ? `the program that started it is gone: process ${ppid} is another one now, started after it` : null;
  };
  /** The same for the app above the cmd.exe it started this one under. @param {Listed} p @returns {string|null} */
  const appGone = (p) => {
    const shell = byPid.get(p.ppid);
    if (!shell?.line || unquoted(shell.line) !== ours || !(shell.at > 0) || shell.at > p.at) return null;
    const why = parentGone(shell);
    return why && `it runs under ${WINDOWS_SHELL} (process ${shell.pid}), and ${why}`;
  };
  /** @type {Leftover[]} */
  const out = [];
  for (const p of list) {
    if (!p.mcp || !(p.pid > 0) || !alive(p.pid)) continue;
    const why = parentGone(p) ?? appGone(p);
    if (why) out.push({ pid: p.pid, ppid: p.ppid, why });
  }
  return out;
}

/**
 * @param {{run: import('./hosts/common.js').Run, platform?: string, alive?: (pid: number) => boolean, kill?: (pid: number, sig: string) => *,
 *   sleep?: (ms: number) => Promise<void>, waitMs?: number, exe?: string}} o  run: the app's process runner; the rest: tests pass their own
 * @returns {EndLeftovers}
 */
export function createEndLeftovers({ run, platform = process.platform, alive = pidAlive, kill = process.kill.bind(process), sleep = realSleep, waitMs = HEALTH_LEFTOVER_STUDIO_MCP_WAIT_MS, exe = platform === 'darwin' ? MAC_EXE : WINDOWS_EXE }) {
  const cmd = commands(run);

  /** @returns {Promise<Listed[]>} */
  async function list() {
    if (platform === 'darwin') {
      return (await cmd.text('/bin/ps', ['-axww', '-o', 'pid=,ppid=,comm='])).split('\n').flatMap((line) => {
        const m = /^\s*(?<pid>\d+)\s+(?<ppid>\d+)\s+(?<file>.+?)\s*$/.exec(line)?.groups;
        return m ? [{ pid: Number(m.pid), ppid: Number(m.ppid), mcp: path.posix.basename(m.file) === exe, at: 0 }] : [];
      });
    }
    // Which processes run is asked first: it is cheap, and mostly there is no Studio MCP server at all.
    if (!(await cmd.text('tasklist', ['/FI', `IMAGENAME eq ${exe}`, '/FO', 'CSV', '/NH'])).toLowerCase().includes(`"${exe.toLowerCase()}"`)) return [];
    const said = extractResult(await cmd.text(STUDIO_HOST_POWERSHELL_LOCAL, [...STUDIO_HOST_POWERSHELL_ARGS, encodePowerShell(psTree(exe))]));
    return (Array.isArray(said) ? said : [said]).map((/** @type {*} */ p) => ({ pid: Number(p?.pid), ppid: Number(p?.ppid), mcp: p?.mcp === true, at: Number(p?.at) || 0, line: typeof p?.line === 'string' ? p.line : null }));
  }

  /** Ends one, by its id and, on Windows, only while that id is still a Studio MCP server's. @param {number} pid @returns {Promise<boolean>} whether it is gone */
  async function end(pid) {
    if (platform === 'darwin') { try { kill(pid, 'SIGKILL'); } catch { /* already gone, or not ours to end */ } }
    else await run('taskkill', ['/PID', String(pid), '/FI', `IMAGENAME eq ${exe}`, '/F']);
    for (let waited = 0; alive(pid) && waited < PROCESS_KILL_GRACE_MS; waited += PROCESS_KILL_POLL_MS) await sleep(PROCESS_KILL_POLL_MS);
    return !alive(pid);
  }

  /** @param {Say} say @param {Started} link */
  async function look(say, link) {
    for (const left of leftoverStudioMcps(await list(), { alive, link, platform })) {
      if (await end(left.pid)) say(`ended a leftover Studio MCP server (process ${left.pid}): ${left.why}`, [left]);
      else say(`could not end a leftover Studio MCP server (process ${left.pid}): ${left.why}. End it by hand there`, []);
    }
  }

  return async (say, link) => {
    /** @type {NodeJS.Timeout|undefined} */
    let timer;
    const done = look(say, link).then(() => true, (e) => { say(`could not look for leftover Studio MCP servers, so none was ended: ${errorText(e)}`, []); return true; });
    const inTime = await Promise.race([done, new Promise((resolve) => { timer = setTimeout(() => resolve(false), waitMs); })]);
    clearTimeout(timer);
    // What it still finds is ended all the same: the server started meanwhile takes the port once it is free.
    if (!inTime) say('still looking for leftover Studio MCP servers; the link opens without waiting for it', []);
  };
}
