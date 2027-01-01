// @ts-check
// Looking into a machine and fixing it, for an agent a person gave that power (src/core/agentAccess.js): the end that does
// it on the machine itself. A paired machine's app offers these methods on its device link; the hub does its own through
// the same object, in its own process. Who may, and when a machine is left alone, is decided on the hub
// (src/features/agentAccess/), and every method says who asked, which goes to this app's own log too.
//
//   repair.look {lines}                       {snapshot, programs, disks, upSince, log}: what it looks like now. Only looks.
//   repair.end {pid, name, by, why}           ends one of MACHINES_REPAIR_MAY_END and what it started; the name must still
//                                             be that process's, as a number is given out again once a process ended
//   repair.command {command, seconds, by, why}   runs it in PowerShell (sh on a Mac) as the person signed in, hidden:
//                                             {exitCode, output (its end), cut, ended: why it was stopped early}
//   repair.restartApp {by, why}               the gateway's app restarts
//   repair.restartPc {by, why}                the PC restarts after a notice on its screen
//
// A command's output goes straight to a file beside it, and a command past its time is ended with all it started, so
// neither a chatty nor a stuck one holds the app.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { killProcessTree } from '../core/processes.js';
import { errorText } from '../core/text.js';
import { MARK, commands, encodePowerShell, extractResult } from './hosts/common.js';
import { createLinkSnapshot } from './linkSnapshot.js';
import { APP_DESKTOP_LOG_FILE } from '../constants/app.js';
import { STUDIO_HOST_POWERSHELL_ARGS, STUDIO_HOST_POWERSHELL_LOCAL } from '../constants/launches.js';
import {
  MACHINES_REPAIR_APP_RESTART_DELAY_MS, MACHINES_REPAIR_COMMAND_MAX_SECONDS, MACHINES_REPAIR_COMMAND_SECONDS, MACHINES_REPAIR_LOG_BYTES, MACHINES_REPAIR_LOG_LINES, MACHINES_REPAIR_LOG_LINES_MAX,
  MACHINES_REPAIR_MAY_END, MACHINES_REPAIR_OUTPUT_BYTES, MACHINES_REPAIR_OUTPUT_MAX_BYTES, MACHINES_REPAIR_PROGRAMS_SHOWN, MACHINES_REPAIR_RESTART_NOTICE_SECONDS,
} from '../constants/machines.js';

const KB = 1024; // not-a-rule: unit conversion
const GB = KB * KB * KB;
const SECOND = 1000;
const WATCH_MS = 500; // not-a-rule: how often a running command's output size is looked at

/**
 * @typedef {{pid: number, name: string, mb: number, responding?: boolean, title?: string}} Process  title: only of the programs that may be ended, as another window's title is its owner's business
 * @typedef {{name: string, count: number, mb: number}} Program
 * @typedef {(command: string, args: string[], o: {cwd: string, log: number}) => {pid?: number, on: (event: 'error'|'close', fn: (...args: any[]) => void) => *}} Start
 */

/** @param {string} name */
export const mayEnd = (name) => MACHINES_REPAIR_MAY_END.some((n) => n.toLowerCase() === String(name).replace(/\.exe$/i, '').toLowerCase());

const PS_PROCESSES = `$ErrorActionPreference='Stop'
$own='^(${MACHINES_REPAIR_MAY_END.join('|')})$'
$p=@(Get-Process|%{$r=@{pid=$_.Id;name=$_.ProcessName;mb=[math]::Round($_.PrivateMemorySize64/1MB)}
if($_.ProcessName -match $own){$r.responding=$_.Responding;$r.title=$_.MainWindowTitle};$r})
'${MARK}'+(ConvertTo-Json -Compress -InputObject $p)`;

/** The biggest programs by the memory all their processes hold, and the rest counted together. @param {Process[]} running @returns {Program[]} */
export function biggest(running) {
  /** @type {Map<string, Program>} */
  const by = new Map();
  for (const p of running) {
    const one = by.get(p.name) ?? { name: p.name, count: 0, mb: 0 };
    by.set(p.name, { ...one, count: one.count + 1, mb: one.mb + p.mb });
  }
  const sorted = [...by.values()].sort((a, b) => b.mb - a.mb);
  const rest = sorted.slice(MACHINES_REPAIR_PROGRAMS_SHOWN);
  return [...sorted.slice(0, MACHINES_REPAIR_PROGRAMS_SHOWN), ...(rest.length ? [{ name: `${rest.length} others`, count: rest.reduce((n, p) => n + p.count, 0), mb: rest.reduce((n, p) => n + p.mb, 0) }] : [])];
}

/** The last bytes of a file as text, whole characters only. @param {string} file @param {number} bytes @returns {{text: string, cut: boolean}} */
function endOf(file, bytes) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const buffer = Buffer.alloc(Math.min(size, bytes));
    fs.readSync(fd, buffer, 0, buffer.length, size - buffer.length);
    return { text: buffer.toString('utf8').replace(/^\uFFFD+/, ''), cut: size > bytes };
  } finally { fs.closeSync(fd); }
}

/** @type {Start} the real start: hidden, nothing to type into, its own process group off Windows so all of it can be ended */
const startReal = (command, args, { cwd, log }) => spawn(command, args, { cwd, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', log, log] });

/**
 * @param {{dataDir: string, run: import('./hosts/common.js').Run, log?: (line: string) => void, restartApp?: ((by: string) => void)|null, platform?: string, start?: Start, end?: (pid: number) => Promise<void>, home?: string}} o
 *   dataDir: the app's data folder (its log, and where a command is written); run: the app's process runner;
 *   restartApp: restarts the app (none: this app can't, as on the hub); start, end, home: tests only
 */
export function createRepairHost({ dataDir, run, log = () => {}, restartApp = null, platform = process.platform, start = startReal, end = killProcessTree, home = os.homedir() }) {
  const cmd = commands(run);
  const windows = platform === 'win32';
  const snapshot = createLinkSnapshot({ run, platform });
  const folder = path.join(dataDir, 'repair');
  /** @type {Set<number>} commands still running */
  const running = new Set();

  /** @returns {Promise<Process[]>} */
  async function processes() {
    if (windows) return [extractResult(await cmd.text(STUDIO_HOST_POWERSHELL_LOCAL, [...STUDIO_HOST_POWERSHELL_ARGS, encodePowerShell(PS_PROCESSES)]))].flat();
    return (await cmd.text('/bin/ps', ['-axww', '-o', 'pid=,rss=,comm='])).split('\n').flatMap((line) => {
      const m = /^\s*(?<pid>\d+)\s+(?<kb>\d+)\s+(?<file>.+?)\s*$/.exec(line)?.groups;
      return m ? [{ pid: Number(m.pid), name: path.posix.basename(m.file), mb: Math.round(Number(m.kb) / KB) }] : [];
    });
  }

  function disks() {
    const roots = new Set([home, dataDir].map((p) => (windows ? path.win32.parse(p).root : '/')));
    return [...roots].flatMap((root) => {
      try { const s = fs.statfsSync(root); return [{ name: root, freeGb: Math.round((s.bavail * s.bsize) / GB), totalGb: Math.round((s.blocks * s.bsize) / GB) }]; } catch { return []; }
    });
  }

  /** @param {number} lines */
  function appLog(lines) {
    try { return endOf(path.join(dataDir, 'logs', APP_DESKTOP_LOG_FILE), MACHINES_REPAIR_LOG_BYTES).text.split(/\r?\n/).filter(Boolean).slice(-lines); } catch { return []; }
  }

  /** @param {*} p @param {string} what */
  const say = (p, what) => log(`${String(p?.by ?? 'an agent')} ${what}${p?.why ? ` (${String(p.why)})` : ''}`);

  const methods = {
    /** @param {*} [p] */
    'repair.look': async (p) => {
      const lines = Math.min(MACHINES_REPAIR_LOG_LINES_MAX, Math.max(0, Number(p?.lines ?? MACHINES_REPAIR_LOG_LINES) || 0));
      // Apart: a PC too full to start PowerShell still says what its disk and its log say.
      const [shot, list] = await Promise.allSettled([snapshot(), processes()]);
      const all = list.status === 'fulfilled' ? list.value : [];
      return {
        ...(shot.status === 'fulfilled' ? { snapshot: shot.value } : {}),
        ...(all.length ? { programs: biggest(all), mayEnd: all.filter((x) => mayEnd(x.name)) } : {}),
        disks: disks(), upSince: new Date(Date.now() - os.uptime() * SECOND).toISOString(), log: appLog(lines),
        ...(list.status === 'rejected' ? { problem: errorText(list.reason) } : {}),
      };
    },

    /** @param {*} p */
    'repair.end': async (p) => {
      const pid = Number(p?.pid);
      const found = (await processes()).find((x) => x.pid === pid);
      if (!found) return { ended: false, text: `no process ${p?.pid} runs here any more` };
      if (!mayEnd(found.name)) throw new Error(`process ${pid} is ${found.name}, which is not one that may be ended: ${MACHINES_REPAIR_MAY_END.join(', ')}`);
      if (String(p?.name ?? '').replace(/\.exe$/i, '').toLowerCase() !== found.name.replace(/\.exe$/i, '').toLowerCase()) throw new Error(`process ${pid} is ${found.name} now, not ${p?.name}: look again`);
      say(p, `ends ${found.name} ${pid}`);
      await end(pid);
      const still = (await processes()).some((x) => x.pid === pid && x.name === found.name);
      return { ended: !still, text: still ? `${found.name} ${pid} did not end` : `${found.name} ${pid} ended` };
    },

    /** @param {*} p */
    'repair.command': async (p) => {
      const command = String(p?.command ?? '');
      if (!command.trim()) throw new Error('no command was given');
      const seconds = Math.min(MACHINES_REPAIR_COMMAND_MAX_SECONDS, Math.max(1, Number(p?.seconds ?? MACHINES_REPAIR_COMMAND_SECONDS) || MACHINES_REPAIR_COMMAND_SECONDS));
      say(p, `runs: ${command}`);
      fs.mkdirSync(folder, { recursive: true });
      const at = path.join(folder, crypto.randomUUID());
      const script = `${at}${windows ? '.ps1' : '.sh'}`;
      const output = `${at}.log`;
      // PowerShell 5 reads a script as UTF-8 only with the mark in front, and writes as the console does unless told.
      fs.writeFileSync(script, windows ? `\uFEFF[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);$ProgressPreference='SilentlyContinue'\r\n${command}\r\n` : `${command}\n`, { mode: 0o600 }); // not-a-rule: file mode, its owner only
      const fd = fs.openSync(output, 'w');
      const startedAt = Date.now();
      /** @type {number|undefined} */
      let pid;
      try {
        /** @type {string|null} */
        let stopped = null;
        const exitCode = await new Promise((resolve, reject) => {
          const child = windows
            ? start(STUDIO_HOST_POWERSHELL_LOCAL, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], { cwd: home, log: fd })
            : start('/bin/sh', [script], { cwd: home, log: fd });
          pid = child.pid;
          if (pid) running.add(pid);
          const watch = setInterval(() => {
            const late = Date.now() - startedAt > seconds * SECOND;
            const full = fs.fstatSync(fd).size > MACHINES_REPAIR_OUTPUT_MAX_BYTES;
            if (stopped || (!late && !full)) return;
            stopped = late ? `it ran past ${seconds} s` : 'it printed too much';
            if (pid) void end(pid);
          }, WATCH_MS);
          child.on('error', (e) => { clearInterval(watch); reject(e); });
          child.on('close', (code) => { clearInterval(watch); resolve(code); });
        });
        const { text, cut } = endOf(output, MACHINES_REPAIR_OUTPUT_BYTES);
        return { exitCode, output: text, cut, ms: Date.now() - startedAt, ...(stopped ? { stopped } : {}) };
      } finally {
        if (pid) running.delete(pid);
        fs.closeSync(fd);
        for (const f of [script, output]) fs.rmSync(f, { force: true });
      }
    },

    /** @param {*} p */
    'repair.restartApp': async (p) => {
      if (!restartApp) throw new Error('this app does not restart itself: the hub restarts with an update, and anything else by hand');
      say(p, 'restarts this app');
      setTimeout(() => restartApp(String(p?.by ?? 'an agent')), MACHINES_REPAIR_APP_RESTART_DELAY_MS);
      return { text: 'the app restarts now and connects again by itself' };
    },

    /** @param {*} p */
    'repair.restartPc': async (p) => {
      if (!windows) throw new Error('only a Windows PC restarts this way');
      say(p, 'restarts this PC');
      // /g opens the apps again and, where Windows allows it, signs the person back in with the screen locked.
      await cmd.text('shutdown.exe', ['/g', '/t', String(MACHINES_REPAIR_RESTART_NOTICE_SECONDS), '/c', `${String(p?.by ?? 'An agent')} restarts this PC: ${String(p?.why ?? '')}. To stop it, run: shutdown /a`]);
      return { text: `it restarts in ${MACHINES_REPAIR_RESTART_NOTICE_SECONDS} s` };
    },
  };

  return {
    methods,
    /** Ends the commands still running: the app closes. */
    async close() { await Promise.all([...running].map((pid) => end(pid))); },
  };
}

/** @typedef {ReturnType<typeof createRepairHost>} RepairHost */
