// @ts-check
// Every Blender open on this machine, whoever started it, so Devices shows them all. Asked often, so it is cheap: the
// list of processes first, and only a Blender not seen before is asked for its command line (once).
import path from 'node:path';
import { execFile } from 'node:child_process';
import { encodePowerShell } from '../machines/hosts/common.js';
import { STUDIO_HOST_POWERSHELL_ARGS } from '../constants/launches.js';
import { BLENDER_LIST_TIMEOUT_MS } from '../constants/blender.js';

const SECOND = 1000;

/**
 * @typedef {{pid: number, file: string, blend: string|null, background: boolean, startedAt: string|null}} OpenBlender
 *   file: the program; blend: the name of the .blend it was opened with; background: it has no window
 * @typedef {(command: string, args: string[]) => Promise<string>} Ask  what a program printed; '' when it failed
 */

/** @type {Ask} */
const askReal = (command, args) => new Promise((resolve) => { execFile(command, args, { windowsHide: true, timeout: BLENDER_LIST_TIMEOUT_MS, maxBuffer: Infinity }, (e, out) => resolve(e ? '' : String(out))); });

/** What a Blender's command line says. Only its .blend's name goes on, never the line. @param {number} pid @param {string} file @param {string} line @param {string|null} startedAt @returns {OpenBlender|null} null: it only says its version */
function read(pid, file, line, startedAt) {
  const own = line.split(/\s--(?=\s|$)/)[0];
  if (/\s(--version|-v)(?=\s|$)/.test(own)) return null;
  const blend = /(?:"([^"]+\.blend)"|(\S+\.blend))(?=\s|$)/i.exec(own);
  return { pid, file, blend: blend ? path.win32.basename(blend[1] ?? blend[2]) : null, background: /\s(--background|-b)(?=\s|$)/.test(own), startedAt };
}

const PS_DETAILS = `$ErrorActionPreference='SilentlyContinue'
$r=@(Get-CimInstance Win32_Process -Filter "Name='blender.exe'"|%{@{pid=[int]$_.ProcessId;file=$_.ExecutablePath;line=$_.CommandLine;at=$(if($_.CreationDate){$_.CreationDate.ToUniversalTime().ToString('o')})}})
ConvertTo-Json -Compress -InputObject $r`;

/** @param {{platform?: string, ask?: Ask}} [o] ask: tests pass a fake */
export function createBlenderList({ platform = process.platform, ask = askReal } = {}) {
  /** @type {Map<number, OpenBlender|null>} */
  let known = new Map();

  async function onWindows() {
    const pids = [...(await ask('tasklist', ['/FI', 'IMAGENAME eq blender.exe', '/FO', 'CSV', '/NH'])).matchAll(/^"blender\.exe","(\d+)"/gim)].map((m) => Number(m[1]));
    if (pids.some((p) => !known.has(p))) {
      let said;
      try { said = JSON.parse(await ask('powershell.exe', [...STUDIO_HOST_POWERSHELL_ARGS, encodePowerShell(PS_DETAILS)])); } catch { said = []; }
      for (const s of Array.isArray(said) ? said : [said]) if (s?.pid && s.file) known.set(Number(s.pid), read(Number(s.pid), String(s.file), String(s.line ?? ''), s.at ?? null));
    }
    known = new Map(pids.filter((p) => known.has(p)).map((p) => [p, known.get(p) ?? null]));
    return [...known.values()];
  }

  async function onMac() {
    const now = Date.now();
    return (await ask('/bin/ps', ['-axww', '-o', 'pid=,etime=,command='])).split('\n').map((l) => {
      const m = /^\s*(?<pid>\d+)\s+(?:(?<d>\d+)-)?(?:(?<h>\d+):)?(?<m>\d+):(?<s>\d+)\s+(?<file>.+?\/Contents\/MacOS\/Blender)(?<rest>\s.*)?$/.exec(l)?.groups;
      if (!m) return null;
      const seconds = [m.d, m.h, m.m, m.s].map((n) => Number(n) || 0).reduce((all, n, i) => all * [1, 24, 60, 60][i] + n, 0); // not-a-rule: hours, minutes, seconds
      return read(Number(m.pid), m.file, ` ${m.rest ?? ''}`, new Date(now - seconds * SECOND).toISOString());
    });
  }

  /** The Blenders open now. @returns {Promise<OpenBlender[]>} */
  return async () => {
    const all = platform === 'win32' ? await onWindows() : platform === 'darwin' ? await onMac() : [];
    return /** @type {OpenBlender[]} */ (all.filter(Boolean));
  };
}
