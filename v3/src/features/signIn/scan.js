// @ts-check
// Reading Studio's sign-in state from its own logs. Every Studio start logs
// `login (automatic) [start]`, then either `login [end][success]` or, with no
// session to resume, `show login dialog [start]`; signing in from that dialog
// logs `login [end][success]` too. So a machine's newest such event, across
// its newest Studio logs, is its sign-in state.
// v2: lib/studio-signin.js:35-88 (EVENTS, LINE_TIME, parseSignInScan, signInStateFrom, signedOutMessage).
import { fill } from '../../core/text.js';
import {
  SIGN_IN_DIALOG_MEANS_SIGNED_OUT, SIGN_IN_ONLY_USER_CLEARS_TEXT, SIGN_IN_PATTERNS_DIALOG, SIGN_IN_PATTERNS_LINE_TIME, SIGN_IN_PATTERNS_SUCCESS,
  SIGN_IN_SUCCESS_WINS_TIE,
} from '../../constants/signIn.js';

/**
 * @typedef {{at: number, kind: 'dialog'|'success'}} SignInEvent
 * @typedef {{log: string, place: string|null, events: SignInEvent[]}} ScannedLog
 * @typedef {{state: 'signed_in'|'signed_out'|'unknown', at: number|null, log: string|null, place: string|null}} FoundState
 */

const EVENTS = /** @type {const} */ ([['dialog', new RegExp(SIGN_IN_PATTERNS_DIALOG)], ['success', new RegExp(SIGN_IN_PATTERNS_SUCCESS)]]);
const LINE_TIME = new RegExp(SIGN_IN_PATTERNS_LINE_TIME);
const LOG_PREFIX = 'LOG ';
const PLACE_PREFIX = 'PLACE ';

/**
 * A place host's scan output (`LOG <name>`, optional `PLACE <path>`, then the
 * matching log lines), as logs with their sign-in events.
 * @param {string} stdout @returns {ScannedLog[]}
 */
export function parseSignInScan(stdout) {
  /** @type {ScannedLog[]} */
  const logs = [];
  /** @type {ScannedLog|null} */
  let current = null;
  for (const raw of String(stdout || '').split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (line.startsWith(LOG_PREFIX)) { current = { log: line.slice(LOG_PREFIX.length).trim(), place: null, events: [] }; logs.push(current); continue; }
    if (!current) continue;
    if (line.startsWith(PLACE_PREFIX)) { current.place = line.slice(PLACE_PREFIX.length).replace(/^-localPlaceFile\s+/, '').trim() || null; continue; }
    const time = LINE_TIME.exec(line);
    if (!time) continue;
    const event = EVENTS.find(([, pattern]) => pattern.test(line));
    const at = Date.parse(time[1]);
    if (event && Number.isFinite(at)) current.events.push({ at, kind: event[0] });
  }
  return logs;
}

/**
 * The machine's state from its newest event. Every login dialog is a real
 * sign-out (SIGN_IN_DIALOG_MEANS_SIGNED_OUT): Studios started together race
 * for the saved session and the loser deletes it for every Studio there.
 * @param {ScannedLog[]} logs @returns {FoundState}
 */
export function signInStateFrom(logs) {
  /** @type {(SignInEvent & {log: string, place: string|null})|null} */
  let latest = null;
  for (const entry of logs || []) {
    for (const event of entry.events || []) {
      if (event.kind === 'dialog' && !SIGN_IN_DIALOG_MEANS_SIGNED_OUT) continue;
      const tieWin = SIGN_IN_SUCCESS_WINS_TIE && latest && event.at === latest.at && event.kind === 'success';
      if (!latest || event.at > latest.at || tieWin) latest = { ...event, log: entry.log, place: entry.place || null };
    }
  }
  if (!latest) return { state: 'unknown', at: null, log: null, place: null };
  return { state: latest.kind === 'dialog' ? 'signed_out' : 'signed_in', at: latest.at, log: latest.log, place: latest.place };
}

/** The one sentence everything shows: launch refusals, gateway_status, the alert. @param {string} machine */
export const signedOutMessage = (machine) => fill(SIGN_IN_ONLY_USER_CLEARS_TEXT, { machine });
