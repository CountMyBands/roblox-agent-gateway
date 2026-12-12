// @ts-check
// Add a machine > Code: pairing a machine that runs the gateway app as a
// client (v2's device/companion mode). The hub's window asks for a code
// (DEVICES_PAIR_CODE_DIGITS digits, DEVICES_PAIR_CODE_TTL_MS, one at a time);
// the app on the other machine sends it with what it is (host name, OS) to
// POST /api/pair, which needs no token and accepts only that code, once.
// The hub then adds the machine (registry.js, reached through its app) named
// after its host name, and answers a device token (auth.js, kept only as its
// hash). Only a keyed hash of the code is kept (DEVICES_PAIR_CODES_HASHED_ONLY);
// DEVICES_PAIR_CODE_MAX_ATTEMPTS wrong codes void it. Each pairing and each
// refusal is a Decision in Activity. The window also shows the hub address
// the app should dial (deviceLink.js hubUrl(): the tailnet first, then the
// LAN, DEVICES_HUB_URL_PREFER), from issue() and status(). The answer also
// carries the hub certificate's pin (tls/hubCert.js), which the app keeps with
// its pairing for encrypted LAN sync (ROJO_LINKS_LAN_ENCRYPTED).
// A code can also be made for a machine already listed (DEVICES_PAIR_FOR_MACHINE:
// one whose app lost its pairing, or one moved to its app's link): the app that uses it
// gets a token for that machine, under its name and settings, and its link is
// the whole link (Studio, launches, tunnels); nothing is added.
// v2: lib/devices.js:604-613 (pair: a token for the device's app, view-only until the hub allows approvals).
import crypto from 'node:crypto';
import { fill } from '../core/text.js';
import { MACHINES_ADD_LABEL_PATTERN, MACHINES_ADD_OS, MACHINES_ADD_OS_TEXT } from '../constants/machines.js';
import {
  DEVICES_PAIR_CODE_DIGITS, DEVICES_PAIR_CODE_MAX_ATTEMPTS, DEVICES_PAIR_CODE_MAX_ATTEMPTS_TEXT, DEVICES_PAIR_CODE_SINGLE_USE_TEXT,
  DEVICES_PAIR_CODE_TTL_MS, DEVICES_PAIR_CODE_TTL_MS_TEXT,
  DEVICES_PAIR_FOR_MACHINE, DEVICES_PAIR_FOR_MACHINE_TEXT, DEVICES_PAIR_FOR_MACHINE_OS_TEXT,
} from '../constants/devices.js';
import { nameFromHost, plainError } from './registry.js';

/**
 * @typedef {import('./registry.js').MachineRegistry} MachineRegistry
 * @typedef {import('../core/auth.js').Auth} Auth
 * @typedef {import('../core/activity.js').Activity} Activity
 * @typedef {'none'|'waiting'|'paired'|'expired'|'locked'} PairState
 */

const BAD_REQUEST = 400; // not-a-rule: HTTP status
const FORBIDDEN = 403; // not-a-rule: HTTP status
const TOO_MANY = 429; // not-a-rule: HTTP status
const KEY_BYTES = 32; // not-a-rule: HMAC key size, as DEVICES_TOKEN_BYTES
const DECIMAL = 10; // not-a-rule: a code is decimal digits
const CONFLICT = 409; // not-a-rule: HTTP status
const OS_WORD = { windows: 'Windows PC', mac: 'Mac' };

const LABEL = new RegExp(MACHINES_ADD_LABEL_PATTERN);

/** What a device says it runs, as the place hosts name it, or null. @param {*} os @returns {'windows'|'mac'|null} */
export function osFromReport(os) {
  const s = String(os ?? '').trim().toLowerCase();
  const named = /^(windows|win32|win)$/.test(s) ? 'windows' : /^(mac|macos|darwin|osx)$/.test(s) ? 'mac' : null;
  return named && MACHINES_ADD_OS.includes(named) ? named : null;
}

/**
 * @param {{auth: Auth, registry: MachineRegistry, activity: Activity, now?: () => number, randomCode?: () => string, hubAddress?: () => ({kind: string, url: string}|null), hubAddresses?: () => {kind: string, url: string}[], hubPin?: () => Promise<string|null>|string|null, machineOf?: (id: string) => (import('./backend.js').Machine|null)}} o
 *   randomCode: tests pass a known code; default DEVICES_PAIR_CODE_DIGITS random digits;
 *   hubAddress: the address a new device dials (the device link's hubUrl()); null while none is open beyond this PC;
 *   hubAddresses: every address it may dial (the device link's hubUrls(): the tailnet, the LAN), for the window to list (hubs);
 *   hubPin: the hub certificate's pin (tls/hubCert.js), given to the new device; null: none (no LAN sync until it pairs again)
 *   machineOf: a machine's config (with its OS), for a code made for a machine already listed (DEVICES_PAIR_FOR_MACHINE)
 */
export function createPairing({ auth, registry, activity, now = Date.now, randomCode, hubAddress = () => null, hubAddresses = () => { const one = hubAddress(); return one ? [one] : []; }, hubPin = () => null, machineOf = () => null }) {
  const key = crypto.randomBytes(KEY_BYTES);
  /** @param {string} code */
  const hashOf = (code) => crypto.createHmac('sha256', key).update(code).digest();
  const makeCode = randomCode ?? (() => String(crypto.randomInt(0, DECIMAL ** DEVICES_PAIR_CODE_DIGITS)).padStart(DEVICES_PAIR_CODE_DIGITS, '0'));

  /** @type {{hash: Buffer, issuedAt: number, expiresAt: number, failed: number, attach: string|null}|null} the code waiting, as its keyed hash; attach: the listed machine it was made for */
  let pending = null;
  /** @type {{state: PairState, issuedAt: number|null, expiresAt: number|null, machine: {id: string, label: string, os: string}|null, at: string|null, attach: string|null}} what became of the newest code */
  let last = { state: 'none', issuedAt: null, expiresAt: null, machine: null, at: null, attach: null };

  /**
   * The listed machine a code may be made for (DEVICES_PAIR_FOR_MACHINE): one reached through its app (never the hub,
   * which runs its own Studio), or null when it isn't one.
   * @param {string} id @returns {{id: string, label: string, os: string|null}|null}
   */
  function pairableMachine(id) {
    const m = machineOf(id);
    if (!m || m.transport?.kind !== 'device') return null;
    return { id, label: m.label || id, os: m.os === 'windows' || m.os === 'mac' ? m.os : null };
  }

  /** Moves a code past its time to 'expired'. */
  function sweep() {
    if (pending && now() >= pending.expiresAt) {
      pending = null;
      last = { ...last, state: 'expired' };
    }
  }

  /**
   * A new code for the hub's window, shown once; it replaces any code waiting
   * (DEVICES_PAIR_ONE_CODE_AT_A_TIME). attach: a listed machine's name, for a
   * code whose app joins that machine (DEVICES_PAIR_FOR_MACHINE); empty: a new machine.
   * @param {{attach?: string|null}} [o]
   * @returns {{code: string, expiresAt: string, ttlMs: number, hub: {kind: string, url: string}|null, hubs: {kind: string, url: string}[], attach: string|null}}
   */
  function issue({ attach = null } = {}) {
    const target = typeof attach === 'string' && attach.trim() ? attach.trim() : null;
    if (target && (!DEVICES_PAIR_FOR_MACHINE || !pairableMachine(target))) throw plainError(fill(DEVICES_PAIR_FOR_MACHINE_TEXT, { machine: target }), CONFLICT, 'devices.DEVICES_PAIR_FOR_MACHINE');
    const code = makeCode();
    const issuedAt = now();
    pending = { hash: hashOf(code), issuedAt, expiresAt: issuedAt + DEVICES_PAIR_CODE_TTL_MS, failed: 0, attach: target };
    last = { state: 'waiting', issuedAt, expiresAt: pending.expiresAt, machine: null, at: null, attach: target };
    const minutes = Math.round(DEVICES_PAIR_CODE_TTL_MS / 60_000); // not-a-rule: ms per minute
    activity.event({ type: 'device', ...(target ? { machine: target } : {}), message: `New pairing code${target ? ` for '${target}'` : ''} (works once, for ${minutes} min)` });
    return { code, expiresAt: new Date(pending.expiresAt).toISOString(), ttlMs: DEVICES_PAIR_CODE_TTL_MS, hub: hubAddress(), hubs: hubAddresses(), attach: target };
  }

  /** What became of the newest code, for the hub's window (never the code). */
  function status() {
    sweep();
    return {
      state: last.state,
      expiresAt: last.expiresAt ? new Date(last.expiresAt).toISOString() : null,
      machine: last.machine, pairedAt: last.at, hub: hubAddress(), hubs: hubAddresses(), attach: last.attach,
    };
  }

  /** Drops the code waiting. */
  function cancel() {
    if (pending) { pending = null; last = { ...last, state: 'none', attach: null }; activity.event({ type: 'device', message: 'pairing code cancelled' }); }
    return status();
  }

  /**
   * A refusal for the joining device: a Decision, and a plain line back.
   * @param {string} constant @param {string} line @param {number} status @param {string} summary @param {Record<string, *>} [detail] @returns {never}
   */
  function refuse(constant, line, status, summary, detail = {}) {
    activity.decide({ constant, action: 'refuse', agentText: line, summary, detail });
    throw plainError(line, status, constant);
  }

  /**
   * POST /api/pair: the device's code and what it is, for a device token.
   * @param {*} body {code, hostname, os}
   * @returns {Promise<{machine: string, label: string, os: string, token: string, hubCert?: {sha256: string}}>}
   */
  async function exchange(body) {
    const b = body ?? {};
    // What it is, checked first: a bad report costs no attempt and burns no code.
    const hostname = typeof b.hostname === 'string' ? b.hostname.trim() : '';
    if (!hostname || !LABEL.test(hostname)) throw plainError('Send the host name of this machine.', BAD_REQUEST, 'machines.MACHINES_ADD_LABEL_PATTERN');
    const os = osFromReport(b.os);
    if (!os) refuse('machines.MACHINES_ADD_OS', fill(MACHINES_ADD_OS_TEXT, { host: hostname }), BAD_REQUEST, `Refused to pair '${hostname}': it is not a Mac or a Windows PC`, { hostname, os: String(b.os ?? '') });

    sweep();
    if (!pending) {
      if (last.state === 'expired') refuse('devices.DEVICES_PAIR_CODE_TTL_MS', DEVICES_PAIR_CODE_TTL_MS_TEXT, FORBIDDEN, `Refused to pair '${hostname}': the pairing code had expired`, { hostname });
      if (last.state === 'locked') refuse('devices.DEVICES_PAIR_CODE_MAX_ATTEMPTS', DEVICES_PAIR_CODE_MAX_ATTEMPTS_TEXT, TOO_MANY, `Refused to pair '${hostname}': the pairing code was voided after too many wrong codes`, { hostname });
      refuse('devices.DEVICES_PAIR_CODE_SINGLE_USE', DEVICES_PAIR_CODE_SINGLE_USE_TEXT, FORBIDDEN, `Refused to pair '${hostname}': no pairing code is waiting`, { hostname });
    }
    const code = String(b.code ?? '').replace(/[\s-]/g, '');
    const given = hashOf(code);
    const right = given.length === pending.hash.length && crypto.timingSafeEqual(given, pending.hash) && new RegExp(`^\\d{${DEVICES_PAIR_CODE_DIGITS}}$`).test(code);
    if (!right) {
      pending.failed += 1;
      if (pending.failed >= DEVICES_PAIR_CODE_MAX_ATTEMPTS) {
        pending = null;
        last = { ...last, state: 'locked' };
        refuse('devices.DEVICES_PAIR_CODE_MAX_ATTEMPTS', DEVICES_PAIR_CODE_MAX_ATTEMPTS_TEXT, TOO_MANY, `Voided the pairing code after ${DEVICES_PAIR_CODE_MAX_ATTEMPTS} wrong codes (the last from '${hostname}')`, { hostname });
      }
      refuse('devices.DEVICES_PAIR_CODE_SINGLE_USE', DEVICES_PAIR_CODE_SINGLE_USE_TEXT, FORBIDDEN, `Refused to pair '${hostname}': wrong pairing code (${pending.failed} of ${DEVICES_PAIR_CODE_MAX_ATTEMPTS})`, { hostname, failed: pending.failed });
    }

    // The code is used up before anything else can run (DEVICES_PAIR_CODE_SINGLE_USE).
    const attach = pending.attach;
    pending = null;
    if (attach) return joinMachine(attach, hostname, os);
    const id = registry.freeName(nameFromHost(hostname) || (os === 'mac' ? 'mac' : 'pc'));
    // The token first, then the machine: a secret store that fails leaves no
    // machine that can never sign in, and an add that fails takes its token back.
    const token = await auth.issueDeviceToken(id, { newMachine: true });
    try {
      registry.add({ id, label: hostname, enabled: true, os, transport: { kind: 'device', command: '', args: [], env: {} } }, { how: `by code (${os === 'mac' ? 'Mac' : 'Windows'})` });
    } catch (e) {
      await auth.revokeDeviceTokens(id).catch(() => {});
      throw e;
    }
    const at = new Date(now()).toISOString();
    last = { ...last, state: 'paired', machine: { id, label: hostname, os }, at };
    activity.decide({
      constant: 'devices.DEVICES_PAIR_CODE_SINGLE_USE', action: 'approve', machine: id,
      summary: `Paired '${hostname}' as '${id}' by code; the code is used up. Its dashboard is view-only until the hub allows approvals.`,
      detail: { machine: id, hostname, os },
    });
    /** @type {string|null} */
    let pin = null;
    try { pin = await hubPin(); } catch { pin = null; }
    return { machine: id, label: hostname, os, token, ...(pin ? { hubCert: { sha256: pin } } : {}) };
  }

  /**
   * The used code was made for a listed machine (DEVICES_PAIR_FOR_MACHINE): a token for that machine, nothing added,
   * and any older token of it revoked, so only the app that used this code signs in as it. The app gets the whole link.
   * A Mac's app never joins a Windows PC's entry, or the other way round.
   * @param {string} id @param {string} hostname @param {'windows'|'mac'} os
   */
  async function joinMachine(id, hostname, os) {
    const machine = pairableMachine(id);
    if (!machine) refuse('devices.DEVICES_PAIR_FOR_MACHINE', fill(DEVICES_PAIR_FOR_MACHINE_TEXT, { machine: id }), CONFLICT, `Refused to pair '${hostname}' with '${id}': it is no longer a machine reached through its app`, { hostname, machine: id });
    if (machine.os && machine.os !== os) {
      refuse('devices.DEVICES_PAIR_FOR_MACHINE', fill(DEVICES_PAIR_FOR_MACHINE_OS_TEXT, { machine: id, expected: OS_WORD[machine.os], actual: OS_WORD[os] }), CONFLICT,
        `Refused to pair '${hostname}' with '${id}': the code was for a ${OS_WORD[machine.os]} and this is a ${OS_WORD[os]}`, { hostname, machine: id, os });
    }
    const token = await auth.issueDeviceToken(id);
    const at = new Date(now()).toISOString();
    last = { ...last, state: 'paired', machine: { id, label: machine.label, os }, at };
    activity.decide({
      constant: 'devices.DEVICES_PAIR_FOR_MACHINE', action: 'approve', machine: id,
      summary: `Paired the app on '${hostname}' with '${id}' by code; the code is used up. Its Studio, launches and tunnels go through the app. Its dashboard is view-only until the hub allows approvals.`,
      detail: { machine: id, hostname, os },
    });
    /** @type {string|null} */
    let pin = null;
    try { pin = await hubPin(); } catch { pin = null; }
    return { machine: id, label: machine.label, os, token, ...(pin ? { hubCert: { sha256: pin } } : {}) };
  }

  return { issue, status, cancel, exchange };
}

/** @typedef {ReturnType<typeof createPairing>} Pairing */
