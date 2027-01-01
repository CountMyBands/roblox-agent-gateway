// @ts-check
// What a computer looks like when its Studio MCP server stops working: how full its memory is, who holds the port every
// Studio there connects to, each Studio MCP server and Studio running, and the last lines the server wrote.
//
// On 2026-12-31 a playtest machine ran out of memory, its Studio MCP server's network thread crashed (Windows error 1450)
// and the process lived on with the port. The one line that said so was in that machine's own log, and what had filled its
// memory was written nowhere. A snapshot is taken on the machine itself (the hub, or a paired machine's app) and kept in
// the hub's Studio link log (linkLog.js).
//
// It only looks: nothing is ended or changed. Of other people's programs it says how many run and how much memory they
// hold together, never a name.
import path from 'node:path';
import { HEALTH_LINK_LINES_KEPT, HEALTH_STUDIO_MCP_CRASH_LINES, HEALTH_STUDIO_MCP_CRASH_PATTERNS, HEALTH_STUDIO_MCP_PORT } from '../constants/health.js';
import { STUDIO_HOST_POWERSHELL_ARGS, STUDIO_HOST_POWERSHELL_LOCAL } from '../constants/launches.js';
import { errorText } from '../core/text.js';
import { MARK, commands, encodePowerShell, extractResult } from './hosts/common.js';

const KB = 1024; // not-a-rule: unit conversion
const MB = KB * KB;

/** The programs a snapshot names; the rest are counted together. @type {[string, RegExp][]} */
const PROGRAMS = [
  ['studioMcp', /^StudioMCP$/i],
  ['studio', /^RobloxStudio(Beta)?$/i],
  ['gateway', /^Roblox Agent Gateway\b/i],
  ['blender', /^blender$/i],
];

/**
 * @typedef {{name: string, pid: number, ppid?: number, mb: number, handles?: number, threads?: number, cpuSeconds?: number, startedAt?: number}} Running
 * @typedef {{pid: number, mb: number, ppid?: number, parentRuns?: boolean, handles?: number, threads?: number, cpuSeconds?: number, startedAt?: string}} ShownProcess
 * @typedef {{
 *   memory?: Record<string, number>, processes?: number, handles?: number, portHeldBy?: number[],
 *   programs?: Record<string, ShownProcess[]>, others?: {count: number, mb: number, biggestMb: number}, lines?: string[], problem?: string,
 * }} Snapshot
 *   memory: MB (freeMb, totalMb; on Windows also commitFreeMb and commitLimitMb: what is left with the page file, and
 *   pagedPoolMb and nonpagedPoolMb: Windows' own); portHeldBy: the processes listening on the Studio MCP port;
 *   lines: the Studio MCP server's last lines, oldest first
 */

/**
 * The last lines a Studio MCP server wrote, and which of them say it crashed.
 */
export function createLineKeeper() {
  /** @type {string[]} */
  let kept = [];
  let following = 0;
  return {
    /** Keeps a line. @param {string} line @returns {'crash'|'more'|null} crash: it says the server crashed; more: one of the lines after that, which say why */
    add(line) {
      kept = [...kept, line].slice(-HEALTH_LINK_LINES_KEPT);
      if (HEALTH_STUDIO_MCP_CRASH_PATTERNS.some((p) => p.test(line))) { following = HEALTH_STUDIO_MCP_CRASH_LINES; return 'crash'; }
      if (following > 0) { following -= 1; return 'more'; }
      return null;
    },
    lines: () => [...kept],
  };
}

/** Memory, every process and the Studio MCP servers' parents. The pools come last and may fail alone: they are read through Windows' counters. */
const PS_SNAPSHOT = `$ErrorActionPreference='Stop'
$o=Get-CimInstance Win32_OperatingSystem
$parents=@{};Get-CimInstance Win32_Process -Filter "Name='StudioMCP.exe'"|%{$parents[[int]$_.ProcessId]=[int]$_.ParentProcessId}
$p=@(Get-Process|%{$q=$_;$r=@{name=$q.ProcessName;pid=$q.Id;mb=[math]::Round($q.PrivateMemorySize64/1MB);handles=$q.HandleCount}
if($q.ProcessName -match '^(StudioMCP|RobloxStudio)'){$r.threads=$q.Threads.Count
try{$r.cpuSeconds=[math]::Round($q.TotalProcessorTime.TotalSeconds);$r.startedAt=[long]([DateTimeOffset]$q.StartTime).ToUnixTimeMilliseconds()}catch{}}
if($parents.ContainsKey($q.Id)){$r.ppid=$parents[$q.Id]};$r})
$m=@{freeKb=$o.FreePhysicalMemory;totalKb=$o.TotalVisibleMemorySize;commitFreeKb=$o.FreeVirtualMemory;commitLimitKb=$o.TotalVirtualMemorySize}
try{$m.nonpagedPool=(New-Object Diagnostics.PerformanceCounter 'Memory','Pool Nonpaged Bytes').RawValue;$m.pagedPool=(New-Object Diagnostics.PerformanceCounter 'Memory','Pool Paged Bytes').RawValue}catch{}
'${MARK}'+(ConvertTo-Json -Compress -InputObject @{memory=$m;processes=$p})`;

/** The processes listening on a port, from netstat -ano. @param {string} text @param {number} port @returns {number[]} */
export function listenersOn(text, port) {
  const pids = text.split(/\r?\n/).flatMap((line) => {
    // The state is translated on other Windows languages, so a listener is told by its foreign address: port 0.
    const m = /^\s*TCP\s+\S+:(?<local>\d+)\s+\S+:(?<foreign>\d+)\s+\S+\s+(?<pid>\d+)\s*$/i.exec(line)?.groups;
    return m && Number(m.local) === port && Number(m.foreign) === 0 ? [Number(m.pid)] : [];
  });
  return [...new Set(pids)];
}

/** What is shown of the processes running. @param {Running[]} running @returns {Pick<Snapshot, 'processes'|'programs'|'others'>} */
export function shownProcesses(running) {
  const pids = new Set(running.map((p) => p.pid));
  /** @type {Record<string, ShownProcess[]>} */
  const programs = {};
  const others = { count: 0, mb: 0, biggestMb: 0 };
  for (const { name, startedAt, ppid, ...p } of running) {
    const key = PROGRAMS.find(([, pattern]) => pattern.test(name))?.[0];
    if (key) (programs[key] ??= []).push({ ...p, ...(ppid === undefined ? {} : { ppid, parentRuns: pids.has(ppid) }), ...(startedAt ? { startedAt: new Date(startedAt).toISOString() } : {}) });
    else { others.count += 1; others.mb += p.mb; others.biggestMb = Math.max(others.biggestMb, p.mb); }
  }
  return { processes: running.length, programs, others };
}

/**
 * @param {{run: import('./hosts/common.js').Run, platform?: string}} o  run: the app's process runner
 * @returns {() => Promise<Snapshot>} never throws: what could not be read is in `problem`
 */
export function createLinkSnapshot({ run, platform = process.platform }) {
  const cmd = commands(run);
  const toMb = (/** @type {*} */ v, /** @type {number} */ unit) => Math.round(Number(v) / unit);

  /** @returns {Promise<Snapshot>} */
  async function windows() {
    const said = extractResult(await cmd.text(STUDIO_HOST_POWERSHELL_LOCAL, [...STUDIO_HOST_POWERSHELL_ARGS, encodePowerShell(PS_SNAPSHOT)]));
    const m = said.memory;
    /** @type {Running[]} */
    const running = [said.processes].flat();
    return {
      memory: {
        freeMb: toMb(m.freeKb, KB), totalMb: toMb(m.totalKb, KB), commitFreeMb: toMb(m.commitFreeKb, KB), commitLimitMb: toMb(m.commitLimitKb, KB),
        ...(m.nonpagedPool ? { nonpagedPoolMb: toMb(m.nonpagedPool, MB) } : {}), ...(m.pagedPool ? { pagedPoolMb: toMb(m.pagedPool, MB) } : {}),
      },
      handles: running.reduce((n, p) => n + (p.handles ?? 0), 0),
      ...shownProcesses(running),
    };
  }

  /** @returns {Promise<Snapshot>} */
  async function mac() {
    const running = (await cmd.text('/bin/ps', ['-axww', '-o', 'pid=,ppid=,rss=,comm='])).split('\n').flatMap((line) => {
      const m = /^\s*(?<pid>\d+)\s+(?<ppid>\d+)\s+(?<kb>\d+)\s+(?<file>.+?)\s*$/.exec(line)?.groups;
      return m ? [{ name: path.posix.basename(m.file), pid: Number(m.pid), mb: toMb(m.kb, KB), ...(path.posix.basename(m.file) === 'StudioMCP' ? { ppid: Number(m.ppid) } : {}) }] : [];
    });
    return shownProcesses(running);
  }

  const port = async () => {
    if (platform !== 'darwin') return listenersOn(await cmd.text('netstat', ['-ano', '-p', 'TCP']), HEALTH_STUDIO_MCP_PORT);
    // lsof fails when nobody listens, which is an answer too.
    const r = await run('/usr/sbin/lsof', ['-nP', `-iTCP:${HEALTH_STUDIO_MCP_PORT}`, '-sTCP:LISTEN', '-t']);
    return [...new Set(String(r.stdout).split('\n').filter(Boolean).map(Number))];
  };

  return async () => {
    // Apart: a computer that can't start PowerShell any more may still say who holds the port.
    const [state, held] = await Promise.allSettled([platform === 'darwin' ? mac() : windows(), port()]);
    const problems = [state, held].flatMap((r) => (r.status === 'rejected' ? [errorText(r.reason)] : []));
    return {
      ...(state.status === 'fulfilled' ? state.value : {}),
      ...(held.status === 'fulfilled' ? { portHeldBy: held.value } : {}),
      ...(problems.length ? { problem: problems.join('; ') } : {}),
    };
  };
}
