// @ts-check
// Whether this machine is a laptop or a desktop, from its hardware: a laptop has a built-in battery. The app on each
// machine reports it in its hello (devices/client.js) and the hub reads its own; Devices and Settings draw the laptop or
// desktop icon from it, and the machines.formFactor setting overrides it (the 2026-12-08 audit: the icon came from the
// machine's name). Never from a name.
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { MACHINES_FORM_FACTOR_PROBE_TIMEOUT_MS } from '../constants/machines.js';

/** @typedef {'laptop'|'desktop'} FormFactor */

/**
 * Runs one probe command, hidden (no console window on Windows), and gives its output; '' when it fails.
 * @param {string} cmd @param {string[]} args @returns {Promise<string>}
 */
function run(cmd, args) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: MACHINES_FORM_FACTOR_PROBE_TIMEOUT_MS, windowsHide: true }, (err, stdout) => resolve(err ? '' : String(stdout ?? '')));
  });
}

/**
 * This machine's form factor, or null when the probe can't tell.
 * Windows: a Win32_Battery instance (CIM). macOS: pmset lists an InternalBattery. Linux: a BAT* power supply.
 * @param {{platform?: string, exec?: (cmd: string, args: string[]) => Promise<string>, listDir?: (dir: string) => string[]}} [o]
 * @returns {Promise<FormFactor|null>}
 */
export async function detectFormFactor({ platform = process.platform, exec = run, listDir = (d) => fs.readdirSync(d) } = {}) {
  if (platform === 'win32') {
    const out = (await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '(Get-CimInstance -ClassName Win32_Battery | Measure-Object).Count'])).trim();
    if (!/^\d+$/.test(out)) return null;
    return Number(out) > 0 ? 'laptop' : 'desktop';
  }
  if (platform === 'darwin') {
    const out = await exec('pmset', ['-g', 'batt']);
    if (!out) return null;
    return /InternalBattery/i.test(out) ? 'laptop' : 'desktop';
  }
  if (platform === 'linux') {
    try { return listDir('/sys/class/power_supply').some((n) => /^BAT/i.test(n)) ? 'laptop' : 'desktop'; } catch { return null; }
  }
  return null;
}

/** @type {Promise<FormFactor|null>|null} */
let mine = null;
/** @type {FormFactor|null} */
let known = null;

/** This machine's form factor, probed once per process (the hardware does not change while it runs). */
export function localFormFactor() {
  mine ??= detectFormFactor().then((v) => { known = v; return v; }, () => null);
  return mine;
}

/** What localFormFactor found, without waiting: null until the probe has answered. */
export function localFormFactorNow() {
  void localFormFactor();
  return known;
}

/** A reported value, kept only when it is one the dashboard knows. @param {*} v @returns {FormFactor|null} */
export function formFactorOf(v) {
  return v === 'laptop' || v === 'desktop' ? v : null;
}
