// @ts-check
// What the app's tray and badge need, in one small answer: each machine's
// state, the uploads that wait for the person (needsYou: not those being
// screened or that will approve themselves), the machines whose Studio is
// signed out as Devices says it (signInShown), how each machine whose load is known copes (features/deviceLoad), and the app shell's own alert
// (the doorway, app/), and the serious failures it notifies of once each
// (features/problems). The hub's app reads it in its own process; a paired
// device's app asks the hub for it (GET /api/tray with its token).
// v2: server.js GET /api/tray; electron/main.cjs refreshTray (states, approvalsFrom, signInFrom).
import { machineNamed } from './router.js';
import { SIGN_IN_SIGNED_OUT_NEEDS_OPEN_STUDIO } from '../constants/signIn.js';

/**
 * What Devices, the tray, the badge and the sign-in notification say about a machine's sign-in
 * (SIGN_IN_SIGNED_OUT_NEEDS_OPEN_STUDIO): the watch's state while its link is up, 'notSignedIn' for a sign-out with no
 * Studio running there, 'unknown' while the link is down.
 * @param {string|undefined} linkState @param {{state?: string, studioOpen?: boolean}|undefined} s @returns {string}
 */
export function signInShown(linkState, s) {
  if (linkState !== 'connected' || !s?.state) return 'unknown';
  if (s.state === 'signed_out' && SIGN_IN_SIGNED_OUT_NEEDS_OPEN_STUDIO && s.studioOpen === false) return 'notSignedIn';
  return s.state;
}

/**
 * approves: whether who asks may approve uploads; no upload waits for someone who may not (approvals is 0).
 * @param {{router: import('./router.js').Router, signIn: {watch: {signedOut: () => *[], summary: () => Record<string, *>}}, uploads: {api: {list: (o?: {history?: number}) => *, needsYouCount?: () => number}}, desktop?: (() => *)|null, problems?: {failures: () => {id: string, title: string, text: string}[]}|null, load?: Pick<import('../features/deviceLoad/index.js').DeviceLoad, 'loadOf'>|null, approves?: boolean}} o
 * @returns {{machines: {name: string, label: string, enabled: boolean, state: string}[], approvals: number, signIn: *[], loads: {machine: string, label: string, overloaded: string|null}[], desktop: *, failures: {id: string, title: string, text: string}[]}}
 */
export function trayStatus({ router, signIn, uploads, desktop = null, problems = null, load = null, approves = true }) {
  let approvals = 0;
  try {
    if (approves) approvals = typeof uploads.api.needsYouCount === 'function'
      ? Number(uploads.api.needsYouCount()) || 0
      : Number(uploads.api.list({ history: 0 })?.needsYou ?? 0) || 0;
  } catch { /* the uploads feature is not ready */ }
  let signedOut = [];
  try {
    const seen = signIn.watch.summary();
    signedOut = signIn.watch.signedOut().filter((m) => signInShown(router.backends.get(m.machine)?.state, seen[m.machine]) === 'signed_out');
  } catch { /* the sign-in watch is not ready */ }
  return {
    machines: [...router.backends.values()].map(machineNamed),
    approvals,
    signIn: signedOut,
    loads: [...router.backends.values()].flatMap((b) => {
      const now = load?.loadOf(b.id);
      return now ? [{ machine: b.id, label: machineNamed(b).label, overloaded: now.overloaded?.what ?? null }] : [];
    }),
    desktop: desktop?.() ?? null,
    failures: (problems?.failures() ?? []).map(({ id, title, text }) => ({ id, title, text })),
  };
}
