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
// A code can also be made for a machine already reached over SSH
// (DEVICES_PAIR_ATTACH_TO_SSH): the app that uses it gets a token for that
// machine, under its name and settings, and links for presence only
// (DEVICES_LINK_SSH_PRESENCE_ONLY); nothing is added.
// v2: lib/devices.js:604-613 (pair: a token for the device's app, view-only until the hub allows approvals),
// scripts/install-device.mjs (the token travelled in device.json over SSH).
import crypto from 'node:crypto';
import { fill } from '../core/text.js';
import { MACHINES_ADD_LABEL_PATTERN, MACHINES_ADD_OS, MACHINES_ADD_OS_TEXT } from '../constants/machines.js';
import {
  DEVICES_PAIR_CODE_DIGITS, DEVICES_PAIR_CODE_MAX_ATTEMPTS, DEVICES_PAIR_CODE_MAX_ATTEMPTS_TEXT, DEVICES_PAIR_CODE_SINGLE_USE_TEXT,
  DEVICES_PAIR_CODE_TTL_MS, DEVICES_PAIR_CODE_TTL_MS_TEXT,
  DEVICES_CLIENT_PAIRING_SECRET_NAME, DEVICES_MAC_DATA_DIR, DEVICES_MAC_PAIRING_FILE, DEVICES_REPAIR_OVER_SSH, DEVICES_REPAIR_REQUEST_FILE, DEVICES_REPAIR_MIN_APP_VERSION,
  DEVICES_PAIR_ATTACH_TO_SSH, DEVICES_PAIR_ATTACH_TO_SSH_TEXT, DEVICES_PAIR_ATTACH_OS_TEXT,
} from '../constants/devices.js';
import { MARK, extractResult, failure, sshVia } from './hosts/common.js';
import { powershellVia, psAppFind, psAppPairRequest } from './hosts/windows.js';
import { APP_PRODUCT_NAME } from '../constants/app.js';
import { DATA_FOLDER_NAME } from '../constants/data.js';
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
 * @param {{auth: Auth, registry: MachineRegistry, activity: Activity, now?: () => number, randomCode?: () => string, hubAddress?: () => ({kind: string, url: string}|null), hubPin?: () => Promise<string|null>|string|null, machineOf?: (id: string) => (import('./backend.js').Machine|null), run?: import('./hosts/common.js').Run|null}} o
 *   randomCode: tests pass a known code; default DEVICES_PAIR_CODE_DIGITS random digits;
 *   hubAddress: the address a new device dials (the device link's hubUrl()); null while none is open beyond this PC;
 *   hubPin: the hub certificate's pin (tls/hubCert.js), given to the new device; null: none (no LAN sync until it pairs again)
 *   machineOf, run: a machine's config and the process runner, for repairOverSsh (DEVICES_REPAIR_OVER_SSH);
 *   hubRoutes: the routes the device link names (deviceLink routes(), the LAN first), where a Windows app re-pairs;
 *   minAppVersion: the first app version that reads a re-pair request (DEVICES_REPAIR_MIN_APP_VERSION); an older Windows app is not asked
 */
export function createPairing({ auth, registry, activity, now = Date.now, randomCode, hubAddress = () => null, hubPin = () => null, machineOf = () => null, run = null, hubRoutes = () => [], minAppVersion = DEVICES_REPAIR_MIN_APP_VERSION }) {
  const key = crypto.randomBytes(KEY_BYTES);
  /** @param {string} code */
  const hashOf = (code) => crypto.createHmac('sha256', key).update(code).digest();
  const makeCode = randomCode ?? (() => String(crypto.randomInt(0, DECIMAL ** DEVICES_PAIR_CODE_DIGITS)).padStart(DEVICES_PAIR_CODE_DIGITS, '0'));

  /** @type {{hash: Buffer, issuedAt: number, expiresAt: number, failed: number, attach: string|null}|null} the code waiting, as its keyed hash; attach: the SSH machine it was made for */
  let pending = null;
  /** @type {{state: PairState, issuedAt: number|null, expiresAt: number|null, machine: {id: string, label: string, os: string}|null, at: string|null, attach: string|null}} what became of the newest code */
  let last = { state: 'none', issuedAt: null, expiresAt: null, machine: null, at: null, attach: null };

  /**
   * The SSH machine a code may be made for (DEVICES_PAIR_ATTACH_TO_SSH), or null when it isn't one.
   * @param {string} id @returns {{id: string, label: string, os: string|null}|null}
   */
  function sshMachine(id) {
    const m = machineOf(id);
    if (!m || m.transport?.kind !== 'ssh') return null;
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
   * (DEVICES_PAIR_ONE_CODE_AT_A_TIME). attach: an SSH machine's name, for a
   * code whose app joins that machine (DEVICES_PAIR_ATTACH_TO_SSH); empty: a new machine.
   * @param {{attach?: string|null}} [o]
   * @returns {{code: string, expiresAt: string, ttlMs: number, hub: {kind: string, url: string}|null, attach: string|null}}
   */
  function issue({ attach = null } = {}) {
    const target = typeof attach === 'string' && attach.trim() ? attach.trim() : null;
    if (target && (!DEVICES_PAIR_ATTACH_TO_SSH || !sshMachine(target))) throw plainError(fill(DEVICES_PAIR_ATTACH_TO_SSH_TEXT, { machine: target }), CONFLICT, 'devices.DEVICES_PAIR_ATTACH_TO_SSH');
    const code = makeCode();
    const issuedAt = now();
    pending = { hash: hashOf(code), issuedAt, expiresAt: issuedAt + DEVICES_PAIR_CODE_TTL_MS, failed: 0, attach: target };
    last = { state: 'waiting', issuedAt, expiresAt: pending.expiresAt, machine: null, at: null, attach: target };
    const minutes = Math.round(DEVICES_PAIR_CODE_TTL_MS / 60_000); // not-a-rule: ms per minute
    activity.event({ type: 'device', ...(target ? { machine: target } : {}), message: `New pairing code${target ? ` for '${target}'` : ''} (works once, for ${minutes} min)` });
    return { code, expiresAt: new Date(pending.expiresAt).toISOString(), ttlMs: DEVICES_PAIR_CODE_TTL_MS, hub: hubAddress(), attach: target };
  }

  /** What became of the newest code, for the hub's window (never the code). */
  function status() {
    sweep();
    return {
      state: last.state,
      expiresAt: last.expiresAt ? new Date(last.expiresAt).toISOString() : null,
      machine: last.machine, pairedAt: last.at, hub: hubAddress(), attach: last.attach,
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
    if (attach) return joinSsh(attach, hostname, os);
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
   * The used code was made for an SSH machine (DEVICES_PAIR_ATTACH_TO_SSH): a token for that machine, nothing added.
   * The app then links for presence only (DEVICES_LINK_SSH_PRESENCE_ONLY). A Mac's app never joins a Windows PC's
   * entry, or the other way round.
   * @param {string} id @param {string} hostname @param {'windows'|'mac'} os
   */
  async function joinSsh(id, hostname, os) {
    const machine = sshMachine(id);
    if (!machine) refuse('devices.DEVICES_PAIR_ATTACH_TO_SSH', fill(DEVICES_PAIR_ATTACH_TO_SSH_TEXT, { machine: id }), CONFLICT, `Refused to pair '${hostname}' with '${id}': it is no longer reached over SSH`, { hostname, machine: id });
    if (machine.os && machine.os !== os) {
      refuse('devices.DEVICES_PAIR_ATTACH_TO_SSH', fill(DEVICES_PAIR_ATTACH_OS_TEXT, { machine: id, expected: OS_WORD[machine.os], actual: OS_WORD[os] }), CONFLICT,
        `Refused to pair '${hostname}' with '${id}': the code was for a ${OS_WORD[machine.os]} and this is a ${OS_WORD[os]}`, { hostname, machine: id, os });
    }
    const token = await auth.issueDeviceToken(id);
    const at = new Date(now()).toISOString();
    last = { ...last, state: 'paired', machine: { id, label: machine.label, os }, at };
    activity.decide({
      constant: 'devices.DEVICES_PAIR_ATTACH_TO_SSH', action: 'approve', machine: id,
      summary: `Paired the app on '${hostname}' with '${id}' by code; the code is used up. Studio stays on SSH; the app adds its window, updates and CPU and memory. Its dashboard is view-only until the hub allows approvals.`,
      detail: { machine: id, hostname, os },
    });
    /** @type {string|null} */
    let pin = null;
    try { pin = await hubPin(); } catch { pin = null; }
    return { machine: id, label: machine.label, os, token, ...(pin ? { hubCert: { sha256: pin } } : {}) };
  }

  /**
   * Re-pairs a Mac over its SSH link (DEVICES_REPAIR_OVER_SSH): a new token,
   * written with the hub's address and pin into the Mac's pairing file
   * (DEVICES_MAC_PAIRING_FILE, owner-only) on stdin, then every other token of the
   * machine revoked. The token never leaves this process but on that stdin.
   * A write that fails revokes the new token and leaves the old ones.
   * @param {string} id @returns {Promise<{machine: string, revoked: number, file: string}>}
   */
  async function repairOverSsh(id) {
    if (!DEVICES_REPAIR_OVER_SSH) throw new Error('Re-pairing over SSH is turned off (DEVICES_REPAIR_OVER_SSH).');
    const machine = machineOf(id);
    if (!machine) throw new Error(`No machine is named '${id}'.`);
    if (machine.os === 'windows') return repairWindows(id, machine);
    if (machine.os !== 'mac') throw new Error(`'${id}' is neither a Mac nor a Windows PC, so it cannot be re-paired over SSH.`);
    if (!run) throw new Error('The hub has no process runner, so it cannot reach the machine over SSH.');
    const address = hubAddress();
    if (!address) throw new Error('The hub has no address a device can dial (no LAN or tailnet open).');
    /** @type {string|null} */
    let pin = null;
    try { pin = await hubPin(); } catch { pin = null; }
    const token = await auth.issueDeviceToken(id, { keepOthers: true });
    const pairing = { hubUrl: address.url, machine: id, token, routes: [], hubPin: pin };
    const file = { [DEVICES_CLIENT_PAIRING_SECRET_NAME]: { value: JSON.stringify(pairing), setAt: new Date(now()).toISOString() } };
    const dir = DEVICES_MAC_DATA_DIR.replace(/'/g, `'\\''`);
    const name = DEVICES_MAC_PAIRING_FILE.replace(/'/g, `'\\''`);
    const script = `umask 077 && d="$HOME"/'${dir}' && mkdir -p "$d" && t="$d"/'.${name}'.$$ && { cat > "$t" && chmod 600 "$t" && mv -f "$t" "$d"/'${name}' || { rm -f "$t"; false; }; } && echo REPAIRtrue`;
    try {
      const [command, args] = sshVia(machine)(script);
      const r = await run(command, args, { input: Buffer.from(`${JSON.stringify(file, null, 2)}\n`), timeoutMs: 30_000 }); // not-a-rule: one small file over SSH
      const out = Buffer.isBuffer(r.stdout) ? r.stdout.toString('utf8') : String(r.stdout ?? '');
      if (!out.includes('REPAIRtrue')) throw new Error(r.problem ?? (String(r.stderr || '').trim() || `exit code ${r.code}`));
    } catch (e) {
      await auth.revokeDeviceToken(id, token).catch(() => {});
      throw e;
    }
    const revoked = await auth.revokeDeviceTokens(id, { keep: token });
    activity.decide({
      constant: 'devices.DEVICES_REPAIR_OVER_SSH', action: 'approve', machine: id,
      summary: `Re-paired '${id}' over SSH: a new token in its ${DEVICES_MAC_PAIRING_FILE}; revoked ${revoked} old token(s)`,
      detail: { machine: id, revoked },
    });
    return { machine: id, revoked, file: `~/${DEVICES_MAC_DATA_DIR}/${DEVICES_MAC_PAIRING_FILE}`, message: `re-paired '${id}' over SSH: a new token in its ${DEVICES_MAC_PAIRING_FILE}; revoked ${revoked} old token(s)` };
  }

  /** The parts of an x.y.z version, or [] for anything else. @param {*} v @returns {number[]} */
  const versionParts = (v) => (/^v?(\d+)\.(\d+)\.(\d+)/.exec(String(v ?? '')) ?? []).slice(1).map(Number);
  /** Whether version a is older than b (an unreadable a is; an unreadable b never). @param {*} a @param {*} b */
  function olderThan(a, b) {
    const [x, y] = [versionParts(a), versionParts(b)];
    if (!y.length) return false;
    if (!x.length) return true;
    for (let i = 0; i < y.length; i++) if (x[i] !== y[i]) return x[i] < y[i];
    return false;
  }
  /** The http(s) base of a link URL (ws://host:port/devices → http://host:port). @param {string} url */
  const baseOf = (url) => { try { const u = new URL(url); return `${u.protocol === 'wss:' || u.protocol === 'https:' ? 'https:' : 'http:'}//${u.host}`; } catch { return null; } };

  /**
   * Re-pairs a Windows PC's app over its SSH link (DEVICES_REPAIR_OVER_SSH): a one-time code made for that machine
   * (DEVICES_PAIR_ATTACH_TO_SSH) goes with the hub's addresses, the LAN first, on stdin into the app's
   * DEVICES_REPAIR_REQUEST_FILE, and the app is started with --pair-file in the logged-on user's session; it exchanges
   * the code itself (its pairing stays sealed by its own process) and the pairing shows in Activity as any other. The
   * code never leaves this process but on that stdin; a request that cannot be written cancels it.
   * @param {string} id @param {*} machine
   * @returns {Promise<{machine: string, file: string, version: string, hubs: string[], message: string}>}
   */
  async function repairWindows(id, machine) {
    /** The script's result line, or why there is none (PowerShell's error, the runner's problem). @param {*} r */
    const resultOf = (r) => { const out = Buffer.isBuffer(r.stdout) ? r.stdout.toString('utf8') : String(r.stdout ?? ''); if (!out.includes(MARK)) throw failure(r); return extractResult(out); };
    if (!run) throw new Error('The hub has no process runner, so it cannot reach the machine over SSH.');
    const address = hubAddress();
    const hubs = /** @type {string[]} */ ([...new Set([...hubRoutes().map((r) => baseOf(r.url)), address ? baseOf(address.url) : null].filter(Boolean))]);
    if (!hubs.length) throw new Error('The hub has no address a device can dial (no LAN or tailnet open).');
    const ps = powershellVia(machine);
    const [findCommand, findArgs] = ps(psAppFind(APP_PRODUCT_NAME));
    const found = resultOf(await run(findCommand, findArgs, { timeoutMs: 30_000 })); // not-a-rule: one small read over SSH
    if (!found.exe) throw new Error(`The gateway app is not installed for the SSH user on '${id}'.`);
    if (!found.session) throw new Error(`No one is logged on to '${id}', so its app has no desktop session to start in.`);
    if (olderThan(found.version, minAppVersion)) throw new Error(`'${id}' has app ${found.version || '(unknown version)'}, older than ${minAppVersion}, the first that reads a re-pair request (DEVICES_REPAIR_MIN_APP_VERSION): update it first.`);
    const { code } = issue({ attach: id });
    try {
      const [command, args] = ps(psAppPairRequest(APP_PRODUCT_NAME, DATA_FOLDER_NAME, DEVICES_REPAIR_REQUEST_FILE));
      const r = await run(command, args, { input: Buffer.from(`${JSON.stringify({ code, hubs })}\n`), timeoutMs: 60_000 }); // not-a-rule: one small file and a task over SSH
      const out = resultOf(r);
      if (out.error) throw new Error(out.error);
      if (!out.ok) throw new Error(r.problem ?? (String(r.stderr || '').trim() || `exit code ${r.code}`));
    } catch (e) {
      cancel();
      throw e;
    }
    activity.decide({
      constant: 'devices.DEVICES_REPAIR_OVER_SSH', action: 'approve', machine: id,
      summary: `Asked the app on '${id}' (${found.version}) to pair again: a one-time code for '${id}' in its ${DEVICES_REPAIR_REQUEST_FILE}, to use at ${hubs.join(', ')}`,
      detail: { machine: id, version: found.version, hubs },
    });
    return { machine: id, file: DEVICES_REPAIR_REQUEST_FILE, version: found.version, hubs, message: `asked the app on '${id}' (${found.version}) to pair again with a one-time code (${DEVICES_REPAIR_REQUEST_FILE}); its pairing shows in Activity` };
  }

  return { issue, status, cancel, exchange, repairOverSsh };
}

/** @typedef {ReturnType<typeof createPairing>} Pairing */
