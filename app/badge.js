// @ts-check
// What the tray icon and the app icon's badge show, worked out from the tray
// answer (src/core/tray.js) and the doorway's watchdog. Pure functions, so
// the shell's tests need no Electron.
// v2: electron/main.cjs:426-470 (STATE_COLORS, pickBadge, approvalsFrom, signInFrom), 635-676 (refreshTray).
import { APP_BADGE_ENABLED, APP_BADGE_PRIORITY, APP_PRODUCT_NAME, APP_TRAY_TOOLTIP_MAX_CHARS } from '../src/constants/app.js';

/** @typedef {'good'|'warning'|'critical'|'off'} TrayState */
/** @typedef {{kind: 'doorway'|'signIn'|'approvals', art: 'signin'|'approval', count: number|null, text: string}} Badge */

/** @param {number} count @param {string} word */
export const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

/**
 * The tray icon's colour: off with no machine on, good when every one is connected,
 * warning while some are (or are connecting), critical when none is.
 * @param {{enabled?: boolean, state: string}[]} machines @returns {TrayState}
 */
export function trayState(machines) {
  const on = machines.filter((m) => m.enabled !== false);
  if (on.length === 0) return 'off';
  const connected = on.filter((m) => m.state === 'connected').length;
  if (connected === on.length) return 'good';
  return connected > 0 || on.some((m) => m.state === 'connecting') ? 'warning' : 'critical';
}

/**
 * The one badge the app icon shows: the most urgent thing that needs the person, in APP_BADGE_PRIORITY order
 * (the doorway down, a signed-out Studio, uploads waiting), or null. Each badge has art in app/assets:
 * badge-<art>.png for the taskbar overlay and status-<state>-<art>.png for the tray; the doorway borrows the sign-in mark.
 * @param {{approvals?: number, signIn?: {machine: string}[], doorwayPort?: number|null}} o @returns {Badge|null}
 */
export function pickBadge({ approvals = 0, signIn = [], doorwayPort = null } = {}) {
  if (!APP_BADGE_ENABLED) return null;
  /** @type {Record<string, Badge|null>} */
  const candidates = {
    doorway: doorwayPort ? { kind: 'doorway', art: 'signin', count: null, text: `Agents can't reach the gateway: port ${doorwayPort} is down and would not restart` } : null,
    signIn: signIn.length > 0 ? { kind: 'signIn', art: 'signin', count: null, text: `Sign in needed: Studio on ${signIn.map((m) => m.machine).join(', ')} is signed out` } : null,
    approvals: approvals > 0 ? { kind: 'approvals', art: 'approval', count: approvals, text: `${plural(approvals, 'upload')} waiting for your approval` } : null,
  };
  for (const kind of APP_BADGE_PRIORITY) if (candidates[kind]) return candidates[kind];
  return null;
}

/**
 * The tray tooltip: the badge leads (it is why the person is looking), then each machine's state; cut to the OS limit.
 * @param {{badge: Badge|null, machines: {name: string, state: string}[], extra?: string}} o
 */
export function tooltip({ badge, machines, extra = '' }) {
  const summary = machines.map((m) => `${m.name}: ${m.state}`).join(', ');
  return `${APP_PRODUCT_NAME}${badge ? ` - ${badge.text}` : ''}${extra ? ` - ${extra}` : ''}${summary ? ` - ${summary}` : ''}`.slice(0, APP_TRAY_TOOLTIP_MAX_CHARS);
}
