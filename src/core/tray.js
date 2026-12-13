// @ts-check
// What the app's tray and badge need, in one small answer: each machine's
// state, the uploads that wait for the person (needsYou: not those being
// screened or that will approve themselves), the machines whose Studio is
// signed out, and the app shell's own alert (the doorway, app/). The hub's
// app reads it in its own process; a paired device's app asks the hub for it
// (GET /api/tray with its token).
// v2: server.js GET /api/tray; electron/main.cjs refreshTray (states, approvalsFrom, signInFrom).
import { machineNamed } from './router.js';

/**
 * @param {{router: import('./router.js').Router, signIn: {watch: {signedOut: () => *[]}}, uploads: {api: {list: (o?: {history?: number}) => *, needsYouCount?: () => number}}, desktop?: (() => *)|null}} o
 * @returns {{machines: {name: string, label: string, enabled: boolean, state: string}[], approvals: number, signIn: *[], desktop: *}}
 */
export function trayStatus({ router, signIn, uploads, desktop = null }) {
  let approvals = 0;
  try {
    approvals = typeof uploads.api.needsYouCount === 'function'
      ? Number(uploads.api.needsYouCount()) || 0
      : Number(uploads.api.list({ history: 0 })?.needsYou ?? 0) || 0;
  } catch { /* the uploads feature is not ready */ }
  let signedOut = [];
  try { signedOut = signIn.watch.signedOut(); } catch { /* the sign-in watch is not ready */ }
  return {
    machines: [...router.backends.values()].map(machineNamed),
    approvals,
    signIn: signedOut,
    desktop: desktop?.() ?? null,
  };
}
