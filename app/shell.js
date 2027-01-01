// @ts-check
// The desktop app shell: what the installed app does around the gateway.
//
//   main.js (the Electron entry) → createShell({electron, deps}).prepare() → app ready → start()
//
// On the hub (the data folder has the machines file, DATA_MACHINES_FILE):
//   1. the doorway takes the public ports (doorwayControl.js; the gateway port and the relay port)
//      and the gateway listens NETWORK_INTERNAL_PORT_OFFSET above them; without a doorway it
//      listens on the public port itself
//   2. createGateway (src/core/gateway.js) with the real process runner, the OS keychain
//      (Electron's safeStorage) and the device port, plus the release relay for devices (releases.js)
//   3. the doorway's watchdog (doorwayWatchdog.js) every NETWORK_DOORWAY_WATCHDOG_CHECK_MS
//   4. the window: the dashboard at <origin>/#admin=<token> (the admin token from the secret store;
//      never logged), and the tray, refreshed every APP_TRAY_POLL_MS
//   5. Start at login (the app.launchAtLogin rule for this machine) applied to the OS login items
//   On a Mac, before all of these: signing and permissions, as on a paired Mac (macSigning.js, macAccess.js).
// On a paired machine (no machines file, a pairing in the secret store, or --pair <hub> --code <code>):
//   startDevice() (src/devices/index.js), the window on the hub's dashboard at <hub>/#device=<token>, where <hub> is
//   the route the device link is on (src/devices/routes.js is the one route picker; the window never probes),
//   the device tray, the self-updater (updater.js) and, on a Mac, signing and permissions (macSigning.js,
//   macAccess.js).
// On a first start with nothing to go on (DEVICES_APP_FIRST_START_PAIRS): a device with no pairing yet, which shows the
//   pairing window (pairing.html, pairingPreload.cjs) with two tabs: "Join a network" (the hub address and the code
//   from Add a machine) or "Create a network" (the first run below, then a restart that opens Add a machine, where the
//   code is). --hub makes it the hub.
// The hub's first run seeds the machines file with this PC when there is still none (APP_FIRST_RUN_SEED_CONFIG).
//
// Quitting (quitApp): "quit" stops the Rojo servers (features.rojo.shutdown({quit: true}),
// ROJO_STOP_ON_QUIT), closes the gateway as a real quit (close({quitting: true})) and stops the
// doorway; "restart" and "stop" (an update) close the gateway as a restart, so Rojo servers and the
// doorway stay up for the next process, which "restart" starts.
//
// Every Electron API comes in as `electron` and every process, network and gateway piece in `deps`,
// so the tests drive the whole startup with fakes and no window opens.
// v2: electron/main.cjs.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import v8 from 'node:v8';
import { pickBadge, plural, tooltip, trayState } from './badge.js';
import { doorwayPorts } from './doorwayControl.js';
import { createDoorwayWatchdog } from './doorwayWatchdog.js';
import { createRunRecord, lastRunFailure, lastRunLine, memoryNow } from './runRecord.js';
import { createToldFailures, ranOutOfMemory } from './failures.js';
import { createMemoryClearing, createStallWatch, mainThreadUsed } from './stallWatch.js';
import { stepsSince } from '../src/core/blockingSteps.js';
import { trayStatus } from '../src/core/tray.js';
import { redactTokens } from '../src/core/text.js';
import { pinnedFetch } from '../src/devices/hubTls.js';
import { hubBase } from '../src/devices/routes.js';
import { releaseWorkFolder, serveReleaseRequest } from '../src/machines/releaseBuild.js';
import { SecretsUnreadable } from '../src/secrets/errors.js';
import { normalPin } from '../src/tls/hubCert.js';
import {
  APP_DESKTOP_LOG_FILE, APP_DESKTOP_LOG_KEEP, APP_DESKTOP_LOG_MAX_MB, APP_ERROR_ACTIVITY_CHARS, APP_ERRORS_QUEUED_MAX, APP_ERRORS_TO_ACTIVITY, APP_ERRORS_TO_ACTIVITY_PER_MINUTE, APP_FIRST_RUN_SEED_CONFIG, APP_GPU, APP_ID, APP_LAUNCH_AT_LOGIN_HIDDEN, APP_LAUNCH_AT_LOGIN_PACKAGED_ONLY,
  APP_PRODUCT_NAME, APP_QUIT_DRAIN_FIRST, APP_QUIT_FORCE_EXIT_MS, APP_REOPEN_WINDOW_FILE, APP_REOPEN_WINDOW_WITHIN_MS, APP_SINGLE_INSTANCE,
  APP_START_MENU_DIR, APP_START_MENU_SHORTCUT, APP_STARTUP_GATEWAY_WAIT_MS, APP_STARTUP_LIMIT_TO_LISTENING, APP_STARTUP_ON_FAILURE, APP_TRAY_CLICK_OPENS_WINDOW, APP_UNCAUGHT_LOGGED, APP_UNCAUGHT_STACK_CHARS, APP_TRAY_ICON_PX, APP_TRAY_MENU, APP_TRAY_POLL_MS,
  APP_MAIN_STALL_ACTIVITY_LINES, APP_MAIN_STALL_CHECK_MS, APP_MAIN_STALL_LOG_MS, APP_RUN_RECORD, APP_RUN_RECORD_ALIVE_MS, APP_RUN_RECORD_FILE,
  APP_WINDOW_CLOSE_ACTION, APP_WINDOW_CONSOLE_ERROR_MAX_CHARS, APP_WINDOW_CONSOLE_ERRORS_PER_MINUTE, APP_WINDOW_EXTERNAL_LINKS_IN_BROWSER, APP_WINDOW_HEIGHT, APP_WINDOW_LOCK_TO_DASHBOARD, APP_WINDOW_MIN_HEIGHT,
  APP_WINDOW_MIN_WIDTH, APP_WINDOW_RELOAD_AFTER_FAIL_MS, APP_WINDOW_WIDTH, MAC_SIGNING_MODE, UPDATES_HUB_SELF_UPDATE,
  PROBLEMS_SIGNED_IN_AT_COMMAND, PROBLEMS_SIGNED_IN_AT_TIMEOUT_MS, PROBLEMS_TOLD_FILE,
} from '../src/constants/app.js';
import { DATA_FOLDER, DATA_FOLDER_NAME, DATA_MACHINES_FILE } from '../src/constants/data.js';
import { NETWORK_DOORWAY_WATCHDOG_CHECK_MS, NETWORK_GATEWAY_DRAIN_MS } from '../src/constants/network.js';
import { MISSING_FILES_SCRIPT, missingFilesLine } from './pageFiles.js';
import { portCensus } from './portCensus.js';
import { SECRETS_STORE } from '../src/constants/accounts.js';
import {
  DEVICES_APP_FIRST_START_PAIRS, DEVICES_APP_HUB_PROBE_TIMEOUT_MS, DEVICES_APP_NEVER_HUB_WHEN_PAIRED, DEVICES_APP_PAIRING_LOCKED_RETRY_MS, DEVICES_APP_PAIRING_LOCKED_TEXT,
  DEVICES_APP_PAIRING_WINDOW_HEIGHT, DEVICES_APP_PAIRING_WINDOW_WIDTH, DEVICES_PAIR_CODE_DIGITS, DEVICES_APP_RELOAD_AFTER_FAIL_MS, DEVICES_APP_REPICK_MS, DEVICES_APP_REPICK_ONLY_WHEN_UNFOCUSED,
  DEVICES_APP_UNPAIR, DEVICES_CLIENT_PAIRING_SECRET_NAME, DEVICES_UPDATES_CHECK_ON_PROTOCOL_REFUSAL, DEVICES_UPDATES_CHECK_ON_RECONNECT, DEVICES_UPDATES_CHECK_WHEN_HUB_ASKS_MS, DEVICES_UPDATES_PROTOCOL_REFUSAL_CHECK_GAP_MS,
} from '../src/constants/devices.js';
import { MACHINES_MAC_STUDIO_MCP } from '../src/constants/machines.js';
import { idFromName } from '../src/machines/machineId.js';
import { createLoadMeter } from '../src/machines/load.js';
import { ruleDefault } from '../src/rules/defaults.js';

/** Lifecycle flags, sent to the running copy by starting the app again (APP_SINGLE_INSTANCE). */
export const LIFECYCLE = Object.freeze(['--restart', '--stop', '--quit']);
/** @param {string[]} argv @returns {'--restart'|'--stop'|'--quit'|null} */
export const lifecycleFlag = (argv) => /** @type {*} */ (LIFECYCLE.find((flag) => argv.includes(flag)) ?? null);
/**
 * Did the hub refuse this app for speaking another device protocol (DEVICES_PROTOCOL_VERSION)? Then the app checks
 * for the hub's version at once (DEVICES_UPDATES_CHECK_ON_PROTOCOL_REFUSAL). Hubs before the reject frame named its
 * rule are matched by their sentence.
 * @param {{state: string, reason?: string, constant?: string}} link
 */
export const refusedForProtocol = (link) => DEVICES_UPDATES_CHECK_ON_PROTOCOL_REFUSAL && link.state === 'refused'
  && (link.constant === 'devices.DEVICES_PROTOCOL_VERSION' || (!link.constant && /speaks device protocol/i.test(String(link.reason ?? ''))));
/**
 * npm run update's hold (APP_UPDATE_WAITS_FOR_PLAYTESTS), sent to the running copy like a lifecycle flag:
 * --hold-for-update turns new playtests away while the running ones end (queued ones end at once);
 * --hold-for-update-drain turns new ones away and lets the queued ones run too (APP_UPDATE_DRAIN);
 * --release-update-hold lets them start again.
 * @param {string[]} argv @returns {'hold'|'drain'|'release'|null}
 */
export const updateHoldFlag = (argv) => (argv.includes('--hold-for-update-drain') ? 'drain' : argv.includes('--hold-for-update') ? 'hold' : argv.includes('--release-update-hold') ? 'release' : null);
/**
 * `--release-build=<file>` or `--release-build <file>`: npm run release's build request for the running hub (a builder reached
 * through its app; src/machines/releaseBuild.js), or null. Read past the switches Chromium adds to a second start (they come between the flag and the file).
 * @param {string[]} argv
 */
export const releaseBuildFileOf = (argv) => {
  const joined = argv.find((a) => a.startsWith('--release-build='));
  const at = argv.indexOf('--release-build');
  const file = joined ? joined.slice('--release-build='.length) : at >= 0 ? String(argv.slice(at + 1).find((a) => !a.startsWith('-')) ?? '') : '';
  return file || null;
};
export { redactTokens }; // desktop.log and errors bound for Activity (src/core/text.js)
/**
 * The desktop.log line for a window 'console-message' at error level, or null (APP_WINDOW_CONSOLE_ERRORS_PER_MINUTE).
 * Takes Electron's event object ({level: 'error', message, lineNumber, sourceId}) or the older positional arguments (Chromium's numeric level).
 * @param {*} event @param {...*} rest
 */
export const consoleErrorLine = (event, ...rest) => {
  const [oldLevel, oldMessage, oldLine, oldSource] = rest;
  const legacy = typeof oldLevel === 'number';
  const level = legacy ? oldLevel : event?.level;
  if (!(level === 'error' || level === CHROMIUM_CONSOLE_ERROR)) return null;
  const message = String((legacy ? oldMessage : event?.message) ?? '');
  const line = legacy ? oldLine : event?.lineNumber;
  const source = String((legacy ? oldSource : event?.sourceId) ?? '').replace(/[?#].*$/, '');
  const cut = message.length > APP_WINDOW_CONSOLE_ERROR_MAX_CHARS ? `${message.slice(0, APP_WINDOW_CONSOLE_ERROR_MAX_CHARS)}…` : message;
  return redactTokens(`window console error: ${cut}${source ? ` (${source}${line ? `:${line}` : ''})` : ''}`);
};
/** @param {string[]} argv @param {string} name */
const argOf =(argv, name) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : null; };

/**
 * The hub address typed into the pairing window, as the device client dials it: a bare host gets http:// and, without
 * a port, the default device port (the devices.port rule's default: this machine can't know the hub's own setting, so a
 * hub on another port is typed with it), so "work-pc" and "work-pc.tailnet.ts.net" both work. Null when it is no address.
 * @param {*} input @returns {string|null}
 */
export function pairingHubUrl(input) {
  const s = String(input ?? '').trim();
  if (!s || /\s/.test(s)) return null;
  try {
    const schemed = /^[a-z]+:\/\//i.test(s);
    const u = new URL(schemed ? s : `http://${s}`);
    if (!u.hostname) return null;
    if (!schemed && !u.port) u.port = String(ruleDefault('devices.port'));
    return hubBase(u.href);
  } catch { return null; }
}

/** The pairing code as typed, digits only (spaces and dashes dropped), or null when it is not DEVICES_PAIR_CODE_DIGITS digits. @param {*} input */
export function pairingCode(input) {
  const code = String(input ?? '').replace(/[\s-]/g, '');
  return new RegExp(`^\\d{${DEVICES_PAIR_CODE_DIGITS}}$`).test(code) ? code : null;
}

/** The dashboard page a new hub's window opens on after "Create a network": Add a machine, with the code. */
const CREATED_NETWORK_ROUTE = '/add-machine/code';

/**
 * The pairing window's one line for a failed join: the hub's own sentence when it answered, else that nothing answered.
 * @param {*} e @param {string} hub
 */
export function pairingFailure(e, hub) {
  let host = hub;
  try { host = new URL(hub).host; } catch { /* as typed */ }
  if (Number.isInteger(e?.status) && e.status > 0) return /^pairing failed \(HTTP/.test(String(e.message)) ? `No network answered at ${host}.` : String(e.message);
  return `Can't reach ${host}.`;
}

const HERE = path.dirname(fileURLToPath(import.meta.url));

const STATE_COLOURS = { good: '#0ca30c', warning: '#fab219', critical: '#d03b3b', off: '#898781' }; // the tray's fallback dots, v2's colours
const WINDOW_BACKGROUND = '#18191e'; // the dashboard's dark background, so the window does not flash white
const CHROMIUM_CONSOLE_ERROR = 3; // not-a-rule: Chromium's numeric console level for errors (older Electron)
const HTTP_ERROR = 400; // not-a-rule: the first HTTP status that is an error
const USER_ABORTED = -3; // not-a-rule: Chromium's ERR_ABORTED (a navigation replaced by another)
const MB = 1024 * 1024; // not-a-rule: bytes per MB
const MINUTE_MS = 60_000; // not-a-rule: one minute, the unit of APP_ERRORS_TO_ACTIVITY_PER_MINUTE
const SECOND_MS = 1000; // not-a-rule: ms per second, for the stall line
/**
 * The settings the app reads for its own machine (readOwnSwitches): Start at login, the notifications, the Mac focus guard,
 * whether closing the window quits, and whether a device installs updates by itself.
 */
const OWN_SWITCHES = /** @type {const} */ (['app.launchAtLogin', 'app.notify.approval', 'app.notify.signIn', 'app.notify.updating', 'app.notify.failure', 'app.notify.overload', 'capture.focusGuard', 'app.window.quitWhenClosed', 'devices.updates.autoInstall']);
const CERT = Object.freeze({ trust: 0, refuse: -2, chromium: -3 }); // not-a-rule: Electron's setCertificateVerifyProc answers

/**
 * This PC as the hub's first machine (APP_FIRST_RUN_SEED_CONFIG): named after the computer (its host name), its id made
 * from that name (MACHINES_ID_FROM_NAME), so nothing about any one install is written in the code.
 * @param {string} platform @param {string} [host] the computer's name (os.hostname()) @returns {import('../src/core/gateway.js').Machine|null}
 */
export function thisPc(platform = process.platform, host = os.hostname()) {
  const name = String(host ?? '').split('.')[0].trim() || (platform === 'darwin' ? 'Mac' : 'PC');
  const id = idFromName(name) || (platform === 'darwin' ? 'mac' : 'pc');
  if (platform === 'win32') return { id, label: name, enabled: true, transport: { kind: 'local', command: 'cmd.exe', args: ['/c', 'cd /d %LOCALAPPDATA%\\Roblox && .\\mcp.bat'], env: {} } };
  if (platform === 'darwin') return { id, label: name, enabled: true, transport: { kind: 'local', command: MACHINES_MAC_STUDIO_MCP, args: [], env: {} } };
  return null;
}

/**
 * The shell. electron: {app, BrowserWindow, Menu, Notification, Tray, nativeImage, shell, safeStorage, systemPreferences?, ipcMain?}.
 * deps (main.js passes the real ones; tests fakes):
 *   createGateway, loadMachines, resolveDevicePort, createSecretStore, createRegistry, RuleStore (load the rules before the gateway),
 *   doorwayControl({dataDir, ports, log}) → DoorwayControl, createReleases({dataDir, run, log}), run (the process runner),
 *   startDevice(o) (src/devices/index.js), createPlaceHost(o), createUpdater(o), fetch,
 *   renameMachines?({dataDir, machinesFile, secrets, log}): src/machines/rename.js renameMachinesAtStart (renamed machines' new ids, before the gateway),
 *   mac?: {signing: macSigning.js, access: macAccess.js} on a Mac
 * @param {{electron: *, deps: *, argv?: string[], platform?: string, assetsDir: string, version: string, env?: NodeJS.ProcessEnv,
 *   timers?: {setInterval: typeof setInterval, clearInterval: typeof clearInterval, setTimeout: typeof setTimeout, clearTimeout?: typeof clearTimeout},
 *   proc?: {on: (event: string, listener: (e: *) => void) => *}|null}} o  proc: where uncaught errors are heard (APP_UNCAUGHT_LOGGED); main.js passes process, tests a fake or none
 */
export function createShell({ electron, deps, argv = process.argv, platform = process.platform, assetsDir, version, env = process.env, timers = { setInterval, clearInterval, setTimeout, clearTimeout }, proc = null }) {
  const { app, BrowserWindow, Menu, Notification, Tray, nativeImage } = electron;
  // --hidden (start at login, npm run update) keeps the window closed, unless the app before had it open (APP_REOPEN_WINDOW_WITHIN_MS).
  let hiddenAtLaunch = argv.includes('--hidden');
  /** @type {string} */
  let dataDir = '';
  /** @type {'hub'|'device'|null} */
  let mode = null;
  let isQuitting = false;
  let shutdownComplete = false;
  let windowAllowed = false;
  /** @type {*} */ let mainWindow = null;
  /** @type {*} */ let tray = null;
  /** @type {NodeJS.Timeout[]} */ const intervals = [];
  /** @type {*} */ let secrets = null;
  /** This run's record (APP_RUN_RECORD), from start(). @type {ReturnType<typeof createRunRecord>|null} */ let runRecord = null;
  // The hub
  /** @type {*} */ let gw = null;
  /** @type {*} */ let releases = null;
  /** @type {*} */ let doorway = null; // DoorwayControl
  let doorwayActive = false;
  /** @type {*} */ let watchdog = null;
  /** @type {*} */ let doorwayDown = null; // the watchdog's snapshot while a respawn has failed
  /** @type {string|null} */ let gatewayOrigin = null; // where the gateway itself listens
  /** @type {string|null} */ let windowOrigin = null; // what the window loads (the doorway's, when there is one)
  // The device
  /** @type {*} */ let device = null;
  /** The tray's Unpair from hub was clicked once (DEVICES_APP_UNPAIR); the next click unpairs. */
  let unpairArmed = false;
  /** @type {*} */ let updater = null;
  /** A newer version the hub offers that is not installed yet (devices.updates.autoInstall is off, or updateWaits): the tray offers it. @type {string|null} */
  let updateReady = null;
  /** It waits for the playtests here to end (DEVICES_UPDATES_WAIT_FOR_TESTS). */ let updateWaits = false;
  let protocolRefusalCheckAt = 0; // the last DEVICES_UPDATES_CHECK_ON_PROTOCOL_REFUSAL check
  /** Refused for its protocol: ask the hub for its version now, not at the next scheduled check. */
  const checkForUpdateNow = () => {
    if (!updater || Date.now() - protocolRefusalCheckAt < DEVICES_UPDATES_PROTOCOL_REFUSAL_CHECK_GAP_MS) return;
    protocolRefusalCheckAt = Date.now();
    log("[update] the hub refused this app for its device protocol; checking for the hub's version now");
    void updater.check();
  };
  let linkWasUp = false; // connected at least once (DEVICES_UPDATES_CHECK_ON_RECONNECT)
  /** The link came back (a deploy restarts the hub): ask for the hub's version now, not at the next scheduled check. */
  const checkAfterReconnect = () => {
    if (!DEVICES_UPDATES_CHECK_ON_RECONNECT || !updater) return;
    log("[update] the link to the hub is back; checking for the hub's version now");
    void updater.check();
  };
  /** Where the hub answered when it last refused this app's link, until the link is up again (hubNow). @type {string|null} */
  let refusedAt = null;
  /** @type {*} */ let macAccess = null;
  let pairingLocked = false; // paired, but the pairing can't be read (the keychain): waitForPairing
  // A first start with no pairing (DEVICES_APP_FIRST_START_PAIRS): the pairing window, until it pairs or makes this PC the hub.
  let pairingWanted = false;
  let pairingBusy = false;
  /** @type {*} */ let pairWindow = null;
  /** @type {{hub: string, error: string|null}} what the pairing window starts with (a failed --pair start) */
  let pairingPrefill = { hub: '', error: null };
  /** @type {((paired: boolean) => void)|null} */ let pairingDone = null;
  /** @type {{state: string, route?: string, reason?: string, machine?: string, origin?: string}} */ let link = { state: 'starting' };
  // The tray's last answer, and whether the newest look got one (on a device the hub may not answer)
  let trayKnown = true;
  let approvalsWaiting = 0;
  /** @type {{machine: string, label?: string, fix?: string}[]} */ let signedOut = [];
  /** The machines whose sign-out was announced, until each is seen connected and signed in: a dropped link takes one off the list for a while. @type {Set<string>} */
  const signOutTold = new Set();
  /** @type {Set<string>} machines whose overload was announced and that were not seen fine since */
  const overloadTold = new Set();
  /** @type {ReturnType<typeof createToldFailures>|null} */ let failuresTold = null;
  /** @type {import('./badge.js').Badge|null} */ let badge = null;
  /** @type {boolean|null} */ let loginItem = null;
  /** @type {boolean|null} */ let wantLogin = null;
  /** This machine's own switches as last read (readOwnSwitches); a missing one keeps its default. @type {Record<string, boolean>} */
  const ownSwitches = {};

  // ------------------------------------------------------------ log

  /** desktop.log's size so far (-1: not read yet), for the roll-over (APP_DESKTOP_LOG_MAX_MB). */
  let logBytes = -1;

  /** One desktop.log line, tokens cut out (redactTokens): an error can quote the window's <hub>/#device=<token>. @param {string} message */
  function log(message) {
    if (!dataDir) return;
    const file = path.join(dataDir, APP_DESKTOP_LOG_FILE);
    const line = `[${new Date().toISOString()}] ${redactTokens(message).trim()}\n`;
    try {
      if (logBytes < 0) { try { logBytes = fs.statSync(file).size; } catch { logBytes = 0; } }
      if (logBytes > 0 && logBytes + Buffer.byteLength(line) > APP_DESKTOP_LOG_MAX_MB * MB) {
        // Roll over: desktop.log.1 is the newest old one; beyond APP_DESKTOP_LOG_KEEP they go.
        fs.rmSync(`${file}.${APP_DESKTOP_LOG_KEEP}`, { force: true });
        for (let i = APP_DESKTOP_LOG_KEEP - 1; i >= 1; i--) { try { fs.renameSync(`${file}.${i}`, `${file}.${i + 1}`); } catch { /* none yet */ } }
        fs.renameSync(file, `${file}.1`);
        logBytes = 0;
      }
      fs.appendFileSync(file, line);
      logBytes += Buffer.byteLength(line);
    } catch { /* nowhere to write */ }
  }

  // ------------------------------------------------------------ errors (APP_ERRORS_TO_ACTIVITY)

  /** @typedef {{kind: 'ended'|'memory'|'update', id: string, detail?: string}} Serious  a failure the user has to know (PROBLEMS_SERIOUS); id: this one, told once; detail: what to say when not the error's text */
  /** @type {{text: string, serious?: Serious}[]} errors waiting for the hub's Activity (before the gateway or the device link is up) */
  const appErrors = [];
  const appErrorMinute = { start: 0, count: 0 };
  const openedAt = new Date().toISOString();

  /** An error the app hit, for the hub's Activity: here, or through the device link. @param {string} text @param {Serious|null} [serious] */
  function appError(text, serious) {
    if (!APP_ERRORS_TO_ACTIVITY) return;
    const t = Date.now();
    if (t - appErrorMinute.start >= MINUTE_MS) Object.assign(appErrorMinute, { start: t, count: 0 });
    if (++appErrorMinute.count > APP_ERRORS_TO_ACTIVITY_PER_MINUTE) return;
    appErrors.push({ text: redactTokens(text).trim().slice(0, APP_ERROR_ACTIVITY_CHARS), ...(serious ? { serious } : {}) });
    if (appErrors.length > APP_ERRORS_QUEUED_MAX) appErrors.splice(0, appErrors.length - APP_ERRORS_QUEUED_MAX);
    flushAppErrors();
  }

  /** Hands kept errors on once there is somewhere to send them (the hub's gateway, or the device link). */
  function flushAppErrors() {
    if (!gw && !device?.client?.reportError) return;
    for (const { text, serious } of appErrors.splice(0)) {
      try {
        if (gw) gw.activity.event({ type: 'app-error', message: `The app hit an error: ${text}`, ...(serious ? { serious: { detail: text, ...serious } } : {}) });
        else device.client.reportError(text, serious);
      } catch { /* Activity is not up: desktop.log has it */ }
    }
  }

  /** Logs an error to desktop.log and tells Activity. @param {string} text @param {Serious|null} [serious] */
  const logError = (text, serious) => { log(text); appError(text, serious); };

  /**
   * APP_MAIN_STALL_LOG_MS: a stretch the main process was too busy to answer (the window froze; agents' calls waited too), with the
   * Activity lines logged during it, which name what it was doing, and what its thread did: computed, cleared memory, or stood
   * still in a wait it knows of (src/core/blockingSteps.js).
   */
  function watchStalls() {
    const clearing = createMemoryClearing();
    const seconds = (/** @type {number} */ ms) => `${(ms / SECOND_MS).toFixed(1)} s`;
    /** @param {number} startedAt @param {import('./stallWatch.js').Used|null} used */
    const why = (startedAt, used) => {
      const waits = stepsSince(startedAt).slice(0, APP_MAIN_STALL_ACTIVITY_LINES).map((s) => `${s.what} ${seconds(s.ms)}`);
      return `${used ? `. Its thread computed for ${seconds(used.cpuMs)} of it (clearing memory took ${seconds(clearing.since(startedAt))}) and ${used.faults} memory pages were fetched` : ''}${waits.length ? `. It waited for: ${waits.join(', ')}` : ''}`;
    };
    const watch = createStallWatch({
      now: () => Date.now(), everyMs: APP_MAIN_STALL_CHECK_MS, logAfterMs: APP_MAIN_STALL_LOG_MS, used: mainThreadUsed,
      // A turn later: Node hands over its record of clearing memory only then.
      onStall: (busyMs, startedAt, used) => setImmediate(() => {
        const from = new Date(startedAt).toISOString();
        /** @type {*[]} */
        const during = (gw?.activity?.list?.() ?? []).filter((/** @type {*} */ e) => typeof e.at === 'string' && e.at >= from && e.type !== 'call');
        const said = during.slice(-APP_MAIN_STALL_ACTIVITY_LINES).map((/** @type {*} */ e) => String(e.message ?? e.summary ?? e.type ?? '').slice(0, APP_ERROR_ACTIVITY_CHARS)).filter(Boolean);
        const line = redactTokens(`The app's main process was busy for ${(busyMs / SECOND_MS).toFixed(1)} s from ${from}: the window could not repaint or take clicks, and agents' calls waited${why(startedAt, used)}${said.length ? `. Logged meanwhile: ${said.join(' | ')}` : ''}`);
        // A slow moment, not an error: a line of its own under Activity's System on the hub; a paired device keeps it in its desktop.log.
        log(line);
        gw?.activity?.event({ type: 'app-busy', message: line.slice(0, APP_ERROR_ACTIVITY_CHARS) });
      }),
    });
    let looked = Date.now();
    intervals.push(timers.setInterval(() => {
      watch.tick();
      clearing.forgetBefore(looked);
      looked = Date.now();
    }, APP_MAIN_STALL_CHECK_MS));
  }

  // ------------------------------------------------------------ before ready

  /** Runs before the app is ready: the data folder, the GPU, one copy at a time. False when this copy must quit. */
  function prepare() {
    dataDir = DATA_FOLDER ?? path.join(app.getPath('appData'), DATA_FOLDER_NAME);
    // Never the folder Electron would derive from package.json (it may match v2's): DATA_FOLDER_NAME, always.
    app.setPath('userData', dataDir);
    fs.mkdirSync(dataDir, { recursive: true });
    // APP_UNCAUGHT_LOGGED: a listener here is what keeps Electron from opening its blocking error box.
    if (APP_UNCAUGHT_LOGGED && proc) {
      const logUncaught = (/** @type {string} */ kind) => (/** @type {*} */ e) => logError(`${kind} (logged, no dialog; the app keeps running): ${String(e?.stack ?? e).slice(0, APP_UNCAUGHT_STACK_CHARS)}`, ranOutOfMemory(e) ? { kind: 'memory', id: runRecord?.startedAt() ?? openedAt } : null);
      proc.on('uncaughtException', logUncaught('Uncaught error'));
      proc.on('unhandledRejection', logUncaught('Unhandled rejection'));
    }
    // APP_RUN_RECORD: the process's own exit, with its code (a quit asked through quitApp is recorded there first).
    if (APP_RUN_RECORD && proc) {
      proc.on('exit', (/** @type {*} */ code) => {
        if (!runRecord) return;
        log(`the app's process is exiting (code ${code})`);
        runRecord.exit(Number(code) || 0);
      });
    }
    // APP_ERRORS_TO_ACTIVITY: an Electron helper (GPU, network, utility, a window's renderer) that died, and the text of any box the app opens.
    app.on?.('child-process-gone', (/** @type {*} */ _event, /** @type {{type?: string, reason?: string, exitCode?: number, name?: string, serviceName?: string}} */ d) => {
      if (!d || d.reason === 'clean-exit') return;
      logError(`App helper process gone: ${d.name || d.serviceName || d.type || 'unknown'} (${d.reason ?? 'unknown'}${d.exitCode != null ? `, exit code ${d.exitCode}` : ''})`);
    });
    const dialog = electron.dialog;
    if (APP_ERRORS_TO_ACTIVITY && dialog) {
      for (const name of ['showErrorBox', 'showMessageBox', 'showMessageBoxSync']) {
        const real = typeof dialog[name] === 'function' ? dialog[name].bind(dialog) : null;
        if (!real) continue;
        dialog[name] = (/** @type {*[]} */ ...args) => {
          const o = args.find((a) => a && typeof a === 'object' && ('message' in a || 'title' in a));
          const said = o ? [o.title, o.message, o.detail] : args.filter((a) => typeof a === 'string');
          logError(`The app showed a box: ${said.filter(Boolean).join(' / ')}`);
          return real(...args);
        };
      }
    }
    if (!APP_GPU) app.disableHardwareAcceleration();
    if (APP_SINGLE_INSTANCE && !app.requestSingleInstanceLock()) { shutdownComplete = true; app.quit(); return false; }
    app.on('second-instance', (/** @type {*} */ _event, /** @type {string[]} */ other) => {
      const flag = lifecycleFlag(other);
      const hold = updateHoldFlag(other);
      if (hold) {
        if (!gw?.router) { log(`npm run update asked to ${hold} an update hold, but no gateway runs here`); return; }
        if (hold === 'release') gw.router.releaseUpdateHold();
        else gw.router.holdForUpdate('npm run update', { drain: hold === 'drain' });
        log(hold === 'drain' ? 'an update is waiting: new playtests are held for the new gateway; queued ones still run'
          : hold === 'hold' ? 'an update is waiting: new playtests are held for the new gateway until it goes' : 'the update stopped waiting: playtests can start again');
      } else if (flag) void quitApp(/** @type {*} */ (flag.slice(2)), { by: `a second start of the app (${flag})` });
      else if (releaseBuildFileOf(other)) void releaseBuild(String(releaseBuildFileOf(other)));
      else showWindow('a second start of the app');
    });
    app.on('activate', () => showWindow('the Dock icon'));
    app.on('window-all-closed', () => { if (ownSwitch('app.window.quitWhenClosed', false)) void quitApp('quit', { by: 'closing the window (app.window.quitWhenClosed)' }); });
    app.on('before-quit', (/** @type {*} */ event) => {
      if (shutdownComplete || isQuitting || !APP_QUIT_DRAIN_FIRST) return;
      // A quit from outside the app (the OS, an installer; on a Mac also its own menu and the Dock): finish the calls in progress first.
      event.preventDefault();
      void quitApp('quit', { by: platform === 'darwin' ? 'macOS (the app menu, the Dock, or logging out) or another program' : 'the system or another program (a quit from outside the app)' });
    });
    return true;
  }

  // ------------------------------------------------------------ start

  async function start() {
    try {
      app.setAppUserModelId?.(APP_ID);
      if (platform === 'darwin') Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' }]));
      else Menu.setApplicationMenu(null);
      // Asked to stop a copy that is not running. --stop has nothing to do. --quit still closes a doorway
      // left on the public ports (it outlives the app, after a crash too), so a rollback to v2 finds them free.
      const flag = lifecycleFlag(argv);
      if (updateHoldFlag(argv) && !flag) { log('npm run update asked for an update hold, but the app was not running'); shutdownComplete = true; app.quit(); return; }
      // npm run release's build request reached no running hub (it stopped in between): say so in the result, start nothing.
      if (releaseBuildFileOf(argv) && !flag) {
        await serveReleaseRequest({ file: String(releaseBuildFileOf(argv)), dataDir, workDir: releaseWorkFolder(env), devices: null, unavailable: 'the hub app was not running', machineConfig: () => null, log });
        shutdownComplete = true; app.quit(); return;
      }
      if (flag === '--stop' || flag === '--quit') {
        if (flag === '--quit' && deps.doorwayControl) await closeLeftDoorway();
        shutdownComplete = true; app.quit(); return;
      }
      syncStartMenuShortcut();
      if (fs.existsSync(path.join(dataDir, 'config.json'))) throw new Error(`${dataDir} holds a config.json, so it looks like a v2 data folder; v3 keeps its own (${DATA_FOLDER_NAME}).`);
      // macOS starts a login item without its arguments, so --hidden never arrives there: it says itself that login opened the app.
      if (platform === 'darwin' && APP_LAUNCH_AT_LOGIN_HIDDEN && app.getLoginItemSettings?.().wasOpenedAtLogin) hiddenAtLaunch = true;
      if (hiddenAtLaunch && reopenNoted()) { hiddenAtLaunch = false; log('the app before had its window open when it stopped; showing it'); }
      secrets = deps.createSecretStore({ kind: SECRETS_STORE, dataDir, deps: { safeStorage: electron.safeStorage } });
      mode = await pickMode();
      log(`starting as ${mode === 'hub' ? 'the hub' : pairingWanted ? 'a device waiting to be paired' : 'a paired device'} (${APP_PRODUCT_NAME} ${version})`);
      if (APP_RUN_RECORD) void beginRunRecord(String(mode));
      if (mode === 'hub') await startHub();
      else await startDevice();
      // The start finished (not a start that quits to sign itself or to pair): npm run update waits for this mark.
      if (!shutdownComplete && !isQuitting) runRecord?.ready();
    } catch (e) {
      const error = /** @type {Error} */ (e);
      log(`Desktop startup failed: ${error.stack || error.message}`);
      if (APP_STARTUP_ON_FAILURE === 'quitAndLog') { shutdownComplete = true; app.quit(); }
    }
  }

  /**
   * APP_RUN_RECORD: says how the run before ended when it was not stopped as asked (desktop.log and Activity), then
   * starts this run's record and its sign of life every APP_RUN_RECORD_ALIVE_MS.
   * @param {string} runMode
   */
  async function beginRunRecord(runMode) {
    runRecord = createRunRecord({ file: path.join(dataDir, APP_RUN_RECORD_FILE), pid: process.pid, version, memory: () => memoryNow(process, v8.getHeapStatistics) });
    const before = runRecord.previous();
    const bootedAt = new Date(Date.now() - os.uptime() * 1000); // not-a-rule: seconds to ms
    runRecord.begin(runMode);
    intervals.push(timers.setInterval(() => runRecord?.alive(), APP_RUN_RECORD_ALIVE_MS));
    const line = lastRunLine(before, { bootedAt });
    if (!line) return;
    log(line);
    // Serious on the hub; a paired machine's app only when it ran out of memory (Devices shows a machine that is away).
    const failure = lastRunFailure(before, { sessionAt: bootedAt }) && lastRunFailure(before, { sessionAt: await signedInAt() });
    appError(line, runMode === 'hub' || failure?.kind === 'memory' ? failure : null);
  }

  /** When the user signed in to Windows (PROBLEMS_SIGNED_IN_AT_COMMAND), or null where it is not known. @returns {Promise<Date|null>} */
  async function signedInAt() {
    if (platform !== 'win32' || !deps.run) return null;
    try {
      const { stdout } = await deps.run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', PROBLEMS_SIGNED_IN_AT_COMMAND], { timeoutMs: PROBLEMS_SIGNED_IN_AT_TIMEOUT_MS });
      const at = new Date(String(stdout ?? '').trim());
      return Number.isNaN(at.getTime()) ? null : at;
    } catch { return null; }
  }

  const machinesFile = () => path.join(dataDir, DATA_MACHINES_FILE);

  /**
   * APP_START_MENU_SHORTCUT: Windows takes the taskbar icon from the Start Menu shortcut with the app's id, so the
   * installed app keeps that shortcut on its own exe (one left on a deleted build shows a blank page). A shortcut that
   * is not there is never made: the user may have deleted it. Never throws.
   */
  function syncStartMenuShortcut() {
    const sh = electron.shell;
    if (!APP_START_MENU_SHORTCUT || platform !== 'win32' || !app.isPackaged || !sh?.writeShortcutLink) return;
    const exe = process.execPath;
    const file = path.join(app.getPath('appData'), ...APP_START_MENU_DIR, `${APP_PRODUCT_NAME}.lnk`);
    const same = (/** @type {string|undefined} */ a) => typeof a === 'string' && path.resolve(a).toLowerCase() === path.resolve(exe).toLowerCase();
    try {
      if (!fs.existsSync(file)) return;
      /** @type {*} */ let have;
      try { have = sh.readShortcutLink(file); } catch { have = {}; }
      if (same(have.target) && same(have.icon) && have.appUserModelId === APP_ID) return;
      const ok = sh.writeShortcutLink(file, 'replace', { target: exe, cwd: path.dirname(exe), icon: exe, iconIndex: 0, appUserModelId: APP_ID, description: APP_PRODUCT_NAME });
      if (!ok) log(`could not write the Start Menu shortcut ${file}`);
      else log(`Start Menu shortcut pointed at ${have.target || 'nothing readable'} (id ${have.appUserModelId || 'none'}); now ${exe}`);
    } catch (e) {
      log(`Start Menu shortcut ${file}: ${/** @type {Error} */ (e).message}`);
    }
  }

  /**
   * Whether the app before left a fresh note that its window was open (APP_REOPEN_WINDOW_FILE); the note is used up.
   * A note from "Create a network" also names the dashboard page to open on (Add a machine, where the code is).
   */
  function reopenNoted() {
    const file = path.join(dataDir, APP_REOPEN_WINDOW_FILE);
    try {
      const note = JSON.parse(fs.readFileSync(file, 'utf8'));
      fs.rmSync(file, { force: true });
      const at = Number(note?.at);
      const fresh = Number.isFinite(at) && Date.now() - at < APP_REOPEN_WINDOW_WITHIN_MS;
      if (fresh && note?.route === CREATED_NETWORK_ROUTE) landingRoute = CREATED_NETWORK_ROUTE;
      return fresh;
    } catch { return false; }
  }

  /**
   * npm run release asked the hub to build on a machine reached through its app (src/machines/releaseBuild.js): only this
   * process holds the device link, so the build runs here; its log and result go next to the request, the outcome to
   * desktop.log. @param {string} file
   */
  async function releaseBuild(file) {
    const devices = mode === 'hub' && gw ? gw.devices : null;
    const unavailable = mode === 'hub' ? 'the gateway is not running in the hub app' : 'this app is a device, not the hub';
    await serveReleaseRequest({ file, dataDir, workDir: releaseWorkFolder(env), devices, unavailable, machineConfig: (/** @type {string} */ id) => gw?.backends?.get(id)?.machine ?? null, log });
  }

  /** @returns {Promise<{hubUrl: string, machine: string, token: string, routes?: {kind: string, url: string}[]}|null>} */
  async function readPairing() {
    try {
      const p = JSON.parse((await secrets.get(DEVICES_CLIENT_PAIRING_SECRET_NAME)) ?? 'null');
      return p && typeof p.token === 'string' && typeof p.hubUrl === 'string' ? p : null;
    } catch { return null; }
  }

  /**
   * Whether this machine holds a pairing at all, readable or not: keychain.json keeps the sealed value even while the OS keychain won't open it.
   * With the file itself unreadable (SecretsUnreadable), a machine with no hub config counts as paired: it waits, never a hub by mistake.
   */
  async function holdsPairing() {
    try { return Boolean(await secrets.has?.(DEVICES_CLIENT_PAIRING_SECRET_NAME)); } catch (e) { return e instanceof SecretsUnreadable && !fs.existsSync(machinesFile()); }
  }

  /**
   * Hub or paired device. A machine that holds a pairing is a device, always (DEVICES_APP_NEVER_HUB_WHEN_PAIRED): a machines
   * file next to it (a hub start that should never have happened) is ignored. Else the machines file means the hub; else a
   * pairing (kept, or asked for with --pair) means a device. A first start with none of these is the hub only with
   * --hub; else a device that shows the pairing window (DEVICES_APP_FIRST_START_PAIRS).
   */
  async function pickMode() {
    if (DEVICES_APP_NEVER_HUB_WHEN_PAIRED && await holdsPairing()) {
      if (fs.existsSync(machinesFile())) log(`This machine is paired with a hub, so it runs as a device; the ${DATA_MACHINES_FILE} in its data folder is ignored.`);
      return 'device';
    }
    if (fs.existsSync(machinesFile())) return 'hub';
    if (await readPairing() || (argOf(argv, '--pair') && argOf(argv, '--code'))) return 'device';
    if (!DEVICES_APP_FIRST_START_PAIRS || argv.includes('--hub') || !thisPc(platform)) return 'hub';
    log('First start with no pairing and no hub config: showing the pairing window (start with --hub to make this PC the hub).');
    pairingWanted = true;
    return 'device';
  }

  /** The pairing, or why it can't be read now (the keychain locked or refused). */
  async function pairingStatus() {
    try {
      const p = JSON.parse((await secrets.get(DEVICES_CLIENT_PAIRING_SECRET_NAME)) ?? 'null');
      return p && typeof p.token === 'string' && typeof p.hubUrl === 'string' ? { pairing: p, error: null } : { pairing: null, error: null };
    } catch (e) { return { pairing: null, error: /** @type {Error} */ (e).message }; }
  }

  /**
   * A paired machine whose pairing can't be read: says so (tray, window, one notification) and tries again every
   * DEVICES_APP_PAIRING_LOCKED_RETRY_MS until the keychain opens. False when the app quit meanwhile.
   */
  async function waitForPairing() {
    let status = await pairingStatus();
    if (status.pairing && !pairingLocked) return true;
    if (status.pairing) { pairingLocked = false; return true; }
    // Nothing held (a --pair start): nothing to wait for.
    if (!pairingLocked && !(await holdsPairing())) return true;
    pairingLocked = true;
    link = { state: 'locked', reason: DEVICES_APP_PAIRING_LOCKED_TEXT };
    log(`Can't read the pairing (${status.error ?? 'nothing readable'}); waiting for keychain access, never starting as a hub.`);
    windowAllowed = true;
    if (!tray) createTray();
    buildTrayMenu();
    if (!hiddenAtLaunch) showWindow('the pairing cannot be read');
    void refreshTray();
    notify(APP_PRODUCT_NAME, DEVICES_APP_PAIRING_LOCKED_TEXT);
    while (!isQuitting) {
      await new Promise((resolve) => { timers.setTimeout(resolve, DEVICES_APP_PAIRING_LOCKED_RETRY_MS); });
      if (isQuitting) return false;
      status = await pairingStatus();
      if (status.pairing) {
        log('The pairing can be read again; starting the device.');
        pairingLocked = false;
        link = { state: 'starting' };
        return true;
      }
    }
    return false;
  }

  /** @param {string} s */
  const htmlText = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);
  /**
   * A page from this app itself, when there is no hub address to load: the app's icon, one line, and a grey second line.
   * @param {string} text @param {string} [sub]
   */
  const messagePage = (text, sub = '') => notePage(text, `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><meta charset="utf-8"><title>${APP_PRODUCT_NAME}</title><body style="margin:0;display:grid;place-items:center;height:100vh;background:${WINDOW_BACKGROUND};color:#e8e8ea;font:15px/1.5 -apple-system,Segoe UI,sans-serif"><div style="max-width:420px;padding:24px;text-align:center"><img src="data:image/svg+xml;base64,${lockedIcon()}" width="56" height="56" alt=""><p>${htmlText(text)}</p>${sub ? `<p style="color:#8b8c90;font-size:13px">${htmlText(sub)}</p>` : ''}</div>`)}`);
  /** The window's page while the pairing can't be read. */
  const lockedPage = () => messagePage(DEVICES_APP_PAIRING_LOCKED_TEXT);
  /** The window's page until the device link is up (C12): what the link is doing now, in plain words, from its own state. */
  const linkPage = () => {
    if (link.state === 'refused') return messagePage('The hub refused this machine.', String(link.reason ?? ''));
    if (link.state === 'disconnected') return messagePage("Can't reach the hub.", String(link.reason ?? ''));
    if (link.state === 'unpaired') return messagePage('Not paired with a hub yet.');
    return messagePage('Connecting to the hub…', link.route ? `Trying ${link.route === 'tailscale' ? 'Tailscale' : link.route === 'lan' ? 'the LAN' : link.route}` : '');
  };
  function lockedIcon() {
    try { return fs.readFileSync(assetPath('icon.svg')).toString('base64'); } catch { return ''; }
  }

  /** The first-run step on the hub, before the gateway: with no machines file yet, this PC as the first machine (APP_FIRST_RUN_SEED_CONFIG). */
  function firstRun() {
    if (!fs.existsSync(machinesFile()) && APP_FIRST_RUN_SEED_CONFIG) {
      const pc = thisPc(platform);
      fs.writeFileSync(machinesFile(), JSON.stringify({ machines: pc ? [pc] : [] }, null, 2));
      log(`First start: ${DATA_MACHINES_FILE} holds ${pc ? `this PC ('${pc.id}')` : 'no machine yet'}.`);
    }
  }

  /** --quit with no app running: stops the doorway on this app's public ports, if one answers. */
  async function closeLeftDoorway() {
    try {
      const registry = deps.createRegistry();
      new deps.RuleStore(dataDir, registry, { log });
      const control = deps.doorwayControl({ dataDir, ports: doorwayPorts(registry.get('network.port')), log });
      if (!(await control.health())) return;
      log((await control.stop()) ? 'Quit with no app running: closed the doorway it left.' : 'Quit with no app running: the doorway did not stop.');
    } catch (e) { log(`Quit with no app running: doorway not closed (${/** @type {Error} */ (e).message}).`); }
  }

  // ------------------------------------------------------------ the hub

  async function startHub() {
    if (!(await startMacAccess())) return;
    firstRun();
    // Renamed machines get their new ids now, before anything runs (MACHINES_RENAME_AT_START; an update drains first).
    if (deps.renameMachines) {
      try { await deps.renameMachines({ dataDir, machinesFile: machinesFile(), secrets, log }); } catch (e) { log(`Machine rename failed: ${/** @type {Error} */ (e).message}; the machines keep their ids`); }
    }
    const registry = deps.createRegistry();
    new deps.RuleStore(dataDir, registry, { log }); // the person's values, so network.port is theirs before anything listens
    const ports = doorwayPorts(registry.get('network.port'));
    doorway = deps.doorwayControl({ dataDir, ports, log });
    doorwayActive = await doorway.ensure({ atStart: true });
    releases = deps.createReleases({ dataDir, run: deps.run, hubVersion: version, enabled: registry.get('updates.enabled') === true, repo: String(registry.get('updates.repo') ?? ''), log: (/** @type {*} */ entry) => { if (gw) gw.activity.event(entry); else log(entry.message); } });
    // APP_STARTUP_LIMIT_TO_LISTENING: the limit counts to the moment the gateway takes calls. After that the doorway
    // hands it the calls it held, so quitting then would cut them; the rest of the start is awaited as it goes.
    /** @type {() => void} */
    let onListening = () => {};
    const listening = new Promise((resolve) => { onListening = () => resolve(undefined); });
    /** @type {*} */
    let limitTimer = null;
    const limit = new Promise((_resolve, reject) => {
      limitTimer = timers.setTimeout(() => reject(new Error(`the gateway did not start within ${APP_STARTUP_GATEWAY_WAIT_MS} ms`)), APP_STARTUP_GATEWAY_WAIT_MS);
      limitTimer?.unref?.();
    });
    const started = deps.createGateway({
      machines: deps.loadMachines(machinesFile()),
      machinesFile: machinesFile(),
      dataDir,
      port: doorwayActive ? ports.gateway : ports.public,
      devicePort: deps.resolveDevicePort(registry),
      registry,
      deps: {
        run: deps.run, safeStorage: electron.safeStorage, secrets,
        // Behind the doorway the relay listens one above its public port, which Studios are still given.
        // On a Mac, machine_screenshot of the hub itself: no device link leads here, so the app takes it directly.
        features: {
          deviceLoad: { meter: loadMeter() },
          ...(doorwayActive ? { transfer: { relayListenPort: ports.relayUpstream } } : {}),
          ...(macAccess ? { devices: { hubCapture: (/** @type {*} */ params) => macAccess.capture(params) } } : {}),
        },
      },
    }, { desktop: desktopAlert, releases, onListening, pickFile });
    try {
      if (APP_STARTUP_LIMIT_TO_LISTENING) {
        await Promise.race([started, listening, limit]);
        timers.clearTimeout?.(limitTimer);
        gw = await started;
      } else {
        gw = await Promise.race([started, limit]);
      }
    } finally { timers.clearTimeout?.(limitTimer); }
    flushAppErrors();
    // A new approval request is the one thing worth interrupting for: a notification (with sound unless
    // UPLOADS_NOTIFY_SOUND is off) and the taskbar button flashing, or the window brought forward (UPLOADS_NOTIFY_BRING_TO_FRONT).
    gw.features.uploads.api.events?.on('request', (/** @type {*} */ e) => announceRequest(e));
    gatewayOrigin = `http://127.0.0.1:${gw.server.port}`;
    windowOrigin = doorwayActive ? `http://127.0.0.1:${ports.public}` : gatewayOrigin;
    log(`Gateway listening on ${gatewayOrigin}${doorwayActive ? ` behind the doorway on ${ports.public} and ${ports.relay}` : ''} (mode: ${gw.router.mode}).`);
    if (doorwayActive) startWatchdog((await doorway.health())?.pid ?? null);
    if (!UPDATES_HUB_SELF_UPDATE) releases.start();
    windowAllowed = true;
    if (!hiddenAtLaunch) createWindow('the app started without --hidden');
    createTray();
    checkMacPermissions();
    intervals.push(timers.setInterval(() => void refreshTray(), APP_TRAY_POLL_MS));
    if (watchdog) intervals.push(timers.setInterval(() => void checkDoorway(), NETWORK_DOORWAY_WATCHDOG_CHECK_MS));
    watchStalls();
  }

  /** The app's alert for the dashboard (GET /api/status "desktop"): the doorway down and not coming back. */
  function desktopAlert() {
    return doorwayDown ? { doorway: { state: 'failed', port: doorway?.ports.public ?? null, since: doorwayDown.since, failures: doorwayDown.failures, lastError: doorwayDown.lastError } } : null;
  }

  /** Native OS file picker for hub Settings (e.g. choosing a custom screening prompt file). @param {{title?: string, defaultPath?: string, filters?: {name: string, extensions: string[]}[]}} [o] */
  async function pickFile(o = {}) {
    if (typeof electron.dialog?.showOpenDialog !== 'function') return null;
    const owner = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
    const options = {
      title: o.title || 'Choose file',
      properties: /** @type {const} */ (['openFile']),
      ...(o.defaultPath ? { defaultPath: o.defaultPath } : {}),
      ...(o.filters ? { filters: o.filters } : {}),
    };
    const res = owner ? await electron.dialog.showOpenDialog(owner, options) : await electron.dialog.showOpenDialog(options);
    if (!res || res.canceled || !res.filePaths?.[0]) return { cancelled: true, path: null };
    return { cancelled: false, path: res.filePaths[0] };
  }

  /** @param {number|null} pid */
  function startWatchdog(pid) {
    watchdog = createDoorwayWatchdog({
      pid,
      health: () => doorway.health(),
      respawn: () => (isQuitting ? false : doorway.ensure()),
      stopSilent: async (pid) => (isQuitting ? false : (await doorway.stopSilent?.(pid)) ?? false),
      noFreePorts: () => doorway.noFreePorts?.() ?? null,
      // NETWORK_PORT_CENSUS_TOP: what holds the ports, while it still does.
      onNoPorts: () => { void portCensus().then((line) => { if (line) log(line); }, () => {}); },
      log: (message) => { log(message); try { gw?.activity.event({ type: 'doorway', message }); } catch { /* not ready */ } },
      onChange: (snapshot) => {
        const failed = snapshot.state === 'failed' || (snapshot.state === 'respawning' && snapshot.failures > 0);
        const wasDown = doorwayDown;
        doorwayDown = failed ? { ...snapshot, since: wasDown?.since ?? snapshot.since } : null;
        if (failed && !wasDown) {
          notify("Agents can't reach the gateway", `Port ${doorway.ports.public} is down and would not restart. Quit and reopen ${APP_PRODUCT_NAME}.`);
          flash();
          // Move an open window onto the gateway's own port, so the alert can be seen.
          useWindowOrigin(gatewayOrigin);
        } else if (!failed && wasDown) {
          useWindowOrigin(`http://127.0.0.1:${doorway.ports.public}`);
        }
        if (Boolean(failed) !== Boolean(wasDown)) void refreshTray();
      },
    });
  }

  /** One watchdog check (the timer's job; tests call it). */
  async function checkDoorway() {
    if (!watchdog || isQuitting) return null;
    try { return await watchdog.check(); } catch (e) { log(`Doorway check failed: ${/** @type {Error} */ (e).message}`); return null; }
  }

  /** @param {string|null} origin */
  function useWindowOrigin(origin) {
    if (!origin || origin === windowOrigin) return;
    log(`The window now loads ${origin}.`);
    windowOrigin = origin;
    if (mainWindow && !mainWindow.isDestroyed()) showPage(mainWindow, dashboardUrl());
  }

  // ------------------------------------------------------------ on a Mac: signing, screenshots, the focus guard

  /**
   * On a Mac, hub or device, before anything runs: the app's signature, then its Mac access (screenshots, the
   * Permissions window, the focus guard). False when the app quits to have itself signed; it comes back by itself.
   */
  async function startMacAccess() {
    const mac = platform === 'darwin' ? deps.mac : null;
    if (!mac) return true;
    if (MAC_SIGNING_MODE === 'localIdentity') {
      // An app still ad-hoc signed has itself signed with this Mac's identity and comes back, so its permissions survive updates.
      const signing = await mac.signing.ensureStableSignature({ app, dataDir, run: deps.run, log: (/** @type {string} */ line) => log(`[signing] ${line}`) });
      if (signing.restarting) { runRecord?.end('restart', "the app's signing"); shutdownComplete = true; app.quit(); return false; }
    }
    macAccess = mac.access.createMacAccess({
      electron, dataDir, run: deps.run, spawn: deps.spawn, icon: assetPath('icon.png'),
      log: (/** @type {string} */ line) => log(`[mac] ${line}`),
      restart: () => quitApp('restart', { by: 'the Mac permissions window' }),
    });
    /** @type {boolean|null} */
    let granted = null;
    macAccess.onStatus((/** @type {*} */ next) => { if (next.allGranted !== granted) { granted = next.allGranted; buildTrayMenu(); } });
    return true;
  }

  /** At every start on a Mac: the Permissions window until every permission is on (macAccess.js). */
  function checkMacPermissions() {
    if (macAccess) void macAccess.checkAtStart().catch((/** @type {Error} */ e) => log(`[mac] permissions check failed: ${e.message}`));
  }

  /** How busy this machine is, and whether someone is at it: only Electron knows when its mouse or keyboard was last used. */
  const loadMeter = () => createLoadMeter({ platform, idle: () => electron.powerMonitor?.getSystemIdleTime() ?? null });

  // ------------------------------------------------------------ the device

  async function startDevice() {
    if (!(await startMacAccess())) return;
    const mac = platform === 'darwin' ? deps.mac : null;
    // Paired but the pairing can't be read: wait here as a device (never a hub) until the keychain opens.
    if (!(await waitForPairing())) return;
    const hostOs = platform === 'win32' ? 'windows' : platform === 'darwin' ? 'mac' : null;
    const pc = thisPc(platform);
    if (!pc || !hostOs) throw new Error(`a paired device must be a Windows PC or a Mac (this is ${platform})`);
    device = await deps.startDevice({
      secrets, studioMcp: pc.transport, version, log: (/** @type {string} */ line) => log(`[device] ${line}`),
      // Rojo projects the hub hosts here, with this app's own Rojo, their logs in this app's data folder (devices/rojoHost.js).
      dataDir, run: deps.run, loadMeter: loadMeter(),
      // An agent the user gave the power Fix (machine_fix): the same restart as the tray's.
      restartApp: (/** @type {string} */ by) => { void quitApp('restart', { by: `${by}, an agent with access` }); },
      // On a Mac: screenshots and permissions for the hub (screen.capture, permissions.*: machine_screenshot).
      mac: macAccess,
      placeHost: deps.createPlaceHost({ machine: { id: os.hostname(), transport: pc.transport }, os: hostOs, remote: false, run: deps.run }),
      onState: (/** @type {*} */ next) => {
        const changed = next.state !== link.state || next.route !== link.route;
        const back = next.state === 'connected' && link.state !== 'connected' && linkWasUp;
        if (next.state === 'connected') linkWasUp = true;
        link = next;
        if (next.state === 'connected') refusedAt = null;
        else if (next.state === 'refused' && next.origin) refusedAt = next.origin;
        // The window has no hub address until the link is up: it opens the dashboard on the link's route the moment the
        // link connects, and until then shows what the link is doing (linkPage).
        if (windowAllowed && !gatewayOrigin) {
          const origin = linkOrigin();
          if (origin) { log(`Device: using the hub at ${origin}.`); windowOrigin = gatewayOrigin = origin; }
          if (changed && mainWindow && !mainWindow.isDestroyed()) showPage(mainWindow, freshUrl());
        // The link moved to another route: the window follows it while nobody is using it, or at once when its own address stopped answering (followLink).
        } else if (next.state === 'connected' && next.origin && gatewayOrigin && next.origin !== gatewayOrigin) void followLink();
        if (changed) buildTrayMenu();
        if (refusedForProtocol(next)) checkForUpdateNow();
        if (back) checkAfterReconnect();
      },
    });
    flushAppErrors();
    const pairHub = argOf(argv, '--pair');
    const pairCode = argOf(argv, '--code');
    if (pairHub && pairCode && !(await readPairing())) {
      // A --pair start that fails opens the pairing window with the address filled in and why (never the code).
      const hub = pairingHubUrl(pairHub) ?? pairHub;
      try {
        const paired = await device.client.pair({ hubUrl: hub, code: pairCode });
        log(`Paired with ${hubBase(hub)} as '${paired.machine}'.`);
      } catch (e) {
        pairingPrefill = { hub: String(pairHub), error: pairingFailure(e, hub) };
        log(`--pair with ${hub} failed: ${/** @type {Error} */ (e).message}`);
      }
    }
    // No pairing yet: the pairing window, until it pairs (then on as a device) or makes this PC the hub (a restart).
    if (!(await readPairing())) {
      pairingWanted = true;
      if (!(await askForPairing())) return;
    }
    pinWindowToHub();
    // The hub's address is the link's route, once it is up; until then the window shows the link's state (linkPage).
    windowOrigin = gatewayOrigin = linkOrigin();
    windowAllowed = true;
    // A window left open by the wait for the keychain moves to the hub's dashboard; a tray from it stays.
    if (mainWindow && !mainWindow.isDestroyed()) showPage(mainWindow, freshUrl());
    else if (!hiddenAtLaunch) createWindow('the app started without --hidden');
    // Paired in the pairing window: the dashboard has taken its place.
    if (pairWindow && !pairWindow.isDestroyed()) pairWindow.close();
    if (tray) { buildTrayMenu(); void refreshTray(); } else createTray();
    checkMacPermissions();
    intervals.push(timers.setInterval(() => void refreshTray(), APP_TRAY_POLL_MS));
    // Move the window to the link's route (back on the LAN) while nobody is looking at it, so a reload never interrupts.
    intervals.push(timers.setInterval(() => void repickHub(), DEVICES_APP_REPICK_MS));
    watchStalls();
    // New releases come through the hub (releases.js → updater.js).
    /** @type {string|null} the version the self-updater is installing, for the quit's reason */
    let installing = null;
    updater = deps.createUpdater({
      isPackaged: app.isPackaged, version, dataDir, run: deps.run,
      hubOrigin: hubNow,
      fetch: hubFetch,
      token: async () => (await readPairing())?.token ?? null,
      log: (/** @type {string} */ line) => log(`[update] ${line}`),
      quit: () => quitApp('quit', { by: installing ? `the self-updater, to install ${installing}` : 'the self-updater' }),
      // An update that can't install here, or a swap that failed: the hub's Activity says why (app-logs-everything).
      // Serious, once for as long as this machine stays on this version.
      onBlocked: (/** @type {string} */ text, /** @type {string} */ detail = text) => appError(text, { kind: 'update', id: version, detail }),
      signApp: mac && app.isPackaged ? { script: mac.signing.installSignScript(dataDir), dir: mac.signing.signingDir(dataDir) } : null,
      onUpdate: (/** @type {{version: string}} */ { version: next }) => { installing = next; if (notifyOn('app.notify.updating')) notify(`${APP_PRODUCT_NAME} is updating`, `Installing ${next}; it restarts by itself.`); },
      // devices.updates.autoInstall for this machine, read fresh at each check (the last known value while the hub is away).
      autoInstall: async () => {
        const read = await readOwnSwitches();
        for (const id of /** @type {const} */ (['devices.updates.autoInstall', 'app.notify.updating'])) if (read[id] !== null) ownSwitches[id] = read[id];
        return ownSwitch('devices.updates.autoInstall', true);
      },
      // DEVICES_UPDATES_WAIT_FOR_TESTS: the hub knows what is being tested here.
      testsEnded: (/** @type {string} */ next) => device.client.testsEnded(next),
      updateOff: () => device.client.updateOff(),
      // Ready but not installed yet (the setting is off, or playtests run here): the tray says so and installs it when picked.
      onAvailable: (/** @type {{version: string, waiting?: boolean}} */ { version: next, waiting = false }) => {
        if (updateReady === next && updateWaits === waiting) return;
        updateReady = next;
        updateWaits = waiting;
        buildTrayMenu();
      },
    });
    updater.start();
    void syncLaunchAtLogin();
  }

  /** The app's own requests to the hub: https:// hub addresses only through TLS pinned to the hub's certificate (DEVICES_LINK_TLS). */
  const hubFetch = pinnedFetch({
    pin: async () => normalPin((await readPairing())?.hubPin),
    fallback: (url, init) => deps.fetch(url, init),
    ...(deps.tlsConnect ? { connect: deps.tlsConnect } : {}),
  });
  /**
   * A GET to the hub's API with this device's token, given up after DEVICES_APP_HUB_PROBE_TIMEOUT_MS.
   * @param {string} origin @param {string} apiPath from /api on @param {string|undefined} token
   */
  const hubGet = (origin, apiPath, token) => hubFetch(`${origin}${apiPath}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(DEVICES_APP_HUB_PROBE_TIMEOUT_MS) });

  /**
   * The window trusts the hub's https address only with the pinned certificate (DEVICES_LINK_TLS): its own check,
   * since the certificate is the hub's own (no CA). Any other host is Chromium's to judge.
   */
  function pinWindowToHub() {
    const ses = electron.session?.defaultSession;
    if (!ses?.setCertificateVerifyProc) return;
    ses.setCertificateVerifyProc((/** @type {*} */ request, /** @type {(code: number) => void} */ callback) => {
      let hubHost = null;
      try { hubHost = windowOrigin ? new URL(windowOrigin).hostname.replace(/^\[|\]$/g, '') : null; } catch { hubHost = null; }
      if (!hubHost || request.hostname !== hubHost) { callback(CERT.chromium); return; }
      void readPairing().then((p) => {
        let got = null;
        try { got = normalPin(new crypto.X509Certificate(request.certificate.data).fingerprint256); } catch { got = null; }
        const want = normalPin(p?.hubPin);
        callback(want && got === want ? CERT.trust : CERT.refuse);
      }, () => callback(CERT.refuse));
    });
  }

  /** The hub's origin on the route the device link is on now, or null while it is not connected (src/devices/routes.js). */
  const linkOrigin = () => (link.state === 'connected' ? link.origin ?? device?.client?.hubOrigin?.() ?? null : null);

  /**
   * Where the app's own hub requests go (update check and download, the tray, settings): the link's route while it is
   * connected, even while the window waits to follow it (followLink waits while the window is in use and its address answers),
   * else where the hub last answered with a refusal (an app too old for its device protocol gets its update from there), else the window's origin.
   * @returns {string|null}
   */
  const hubNow = () => (mode === 'device' ? linkOrigin() ?? refusedAt : null) || gatewayOrigin;

  /** Whether someone is using the window now (visible and focused): a move then waits (DEVICES_APP_REPICK_ONLY_WHEN_UNFOCUSED). */
  const windowInUse = () => DEVICES_APP_REPICK_ONLY_WHEN_UNFOCUSED && Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && mainWindow.isFocused());

  /**
   * Why the hub no longer answers at this address, or null while it does: one GET with this device's token
   * (hubGet, DEVICES_APP_HUB_PROBE_TIMEOUT_MS). Any HTTP answer counts, even an error status: only a connection that
   * fails, is closed unanswered or times out means the address is gone.
   * @param {string} origin @returns {Promise<string|null>}
   */
  async function addressGone(origin) {
    try {
      await hubGet(origin, '/api/tray', (await readPairing())?.token);
      return null;
    } catch (e) {
      return /** @type {Error} */ (e)?.message || String(e);
    }
  }

  /**
   * The window moves to the device link's route while nobody is using it (DEVICES_APP_REPICK_ONLY_WHEN_UNFOCUSED). A
   * window in use moves too when its own address no longer answers (the hub stopped taking that route), so it never
   * sits on a hub that isn't answering while the link is up on another route; one that still answers waits.
   */
  async function followLink() {
    if (isQuitting) return;
    const origin = linkOrigin();
    if (!origin || origin === gatewayOrigin) return;
    let why = null;
    if (windowInUse() && gatewayOrigin) {
      why = await addressGone(gatewayOrigin);
      if (!why) return;
    }
    // The link may have moved again, or dropped, during that check.
    const to = linkOrigin();
    if (isQuitting || !to || to === gatewayOrigin) return;
    log(why ? `Device: the window's hub address ${gatewayOrigin} stopped answering (${why}); using the hub at ${to}.` : `Device: using the hub at ${to}.`);
    gatewayOrigin = to;
    useWindowOrigin(to);
  }

  /** Every DEVICES_APP_REPICK_MS: the window follows the link (followLink), and Start at login is synced while nobody is using the window. */
  async function repickHub() {
    if (isQuitting) return;
    const inUse = windowInUse();
    await followLink();
    if (!inUse) void syncLaunchAtLogin();
  }

  // ------------------------------------------------------------ the pairing window (DEVICES_APP_FIRST_START_PAIRS)

  /**
   * Shows the pairing window and waits: true once this machine is paired (the device goes on to the hub's dashboard),
   * false when the app quits first (Create a network restarts it). The tray stays, so a closed window comes back.
   * @returns {Promise<boolean>}
   */
  function askForPairing() {
    if (isQuitting) return Promise.resolve(false);
    link = { state: 'unpaired' };
    hiddenAtLaunch = false; // once paired, the dashboard opens: the person is in the middle of setting up
    if (!tray) createTray(); else buildTrayMenu();
    const done = new Promise((resolve) => { pairingDone = (/** @type {boolean} */ paired) => { pairingDone = null; resolve(paired); }; });
    openPairingWindow();
    return /** @type {Promise<boolean>} */ (done);
  }

  function openPairingWindow() {
    if (isQuitting || !pairingWanted) return;
    if (pairWindow && !pairWindow.isDestroyed()) {
      if (pairWindow.isMinimized?.()) pairWindow.restore();
      pairWindow.show();
      pairWindow.focus();
      return;
    }
    if (!registerPairingIpc()) return;
    const window = new BrowserWindow({
      width: DEVICES_APP_PAIRING_WINDOW_WIDTH, height: DEVICES_APP_PAIRING_WINDOW_HEIGHT, useContentSize: true,
      resizable: false, maximizable: false, fullscreenable: false, autoHideMenuBar: true, show: false,
      title: APP_PRODUCT_NAME, backgroundColor: WINDOW_BACKGROUND, icon: assetPath(platform === 'win32' ? 'icon.ico' : 'icon.png'),
      webPreferences: { preload: path.join(HERE, 'pairingPreload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    pairWindow = window;
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.webContents.on('will-navigate', (/** @type {*} */ event) => event.preventDefault());
    window.once('ready-to-show', () => { if (pairWindow === window) { window.show(); window.focus(); } });
    window.on('closed', () => { if (pairWindow === window) pairWindow = null; });
    void window.loadFile(path.join(HERE, 'pairing.html'));
  }

  let pairingIpc = false;
  /** The pairing window's calls (pairingPreload.cjs), answered only for that window. False when this Electron has no IPC. */
  function registerPairingIpc() {
    if (pairingIpc) return true;
    const ipc = electron.ipcMain;
    if (!ipc?.handle) { logError('The pairing window cannot open: no ipcMain in this Electron.'); return false; }
    pairingIpc = true;
    const mine = (/** @type {*} */ event) => Boolean(pairWindow && !pairWindow.isDestroyed() && event?.sender === pairWindow.webContents);
    ipc.handle('rag-pairing:info', (/** @type {*} */ event) => {
      if (!mine(event)) return null;
      return { hub: pairingPrefill.hub, error: pairingPrefill.error, digits: DEVICES_PAIR_CODE_DIGITS, version, host: os.hostname(), icon: iconDataUrl() };
    });
    ipc.handle('rag-pairing:pair', (/** @type {*} */ event, /** @type {*} */ o) => (mine(event) ? pairWith(o?.hub, o?.code) : { ok: false, error: 'Not this window.' }));
    ipc.handle('rag-pairing:make-hub', (/** @type {*} */ event) => (mine(event) ? createNetwork() : { ok: false, error: 'Not this window.' }));
    return true;
  }

  function iconDataUrl() {
    const svg = lockedIcon();
    return svg ? `data:image/svg+xml;base64,${svg}` : null;
  }

  /**
   * Pair from the window: the address and the code from the hub's Add a machine > Code. The code is never logged.
   * @param {*} hubInput @param {*} codeInput @returns {Promise<{ok: boolean, machine?: string, error?: string, field?: 'hub'|'code'}>}
   */
  async function pairWith(hubInput, codeInput) {
    if (!pairingWanted || isQuitting) return { ok: false, error: 'This machine is not waiting to pair.' };
    if (pairingBusy) return { ok: false, error: 'Still working on the last try.' };
    const hub = pairingHubUrl(hubInput);
    if (!hub) return { ok: false, field: 'hub', error: 'Enter the hub address.' };
    const code = pairingCode(codeInput);
    if (!code) return { ok: false, field: 'code', error: `Enter the ${DEVICES_PAIR_CODE_DIGITS}-digit code.` };
    if (!device?.client?.pair) return { ok: false, error: 'The device side is not running yet; try again in a moment.' };
    pairingBusy = true;
    try {
      const paired = await device.client.pair({ hubUrl: hub, code });
      log(`Paired with ${hub} as '${paired.machine}' (pairing window).`);
      pairingWanted = false;
      pairingPrefill = { hub: '', error: null };
      pairingDone?.(true);
      return { ok: true, machine: paired.machine };
    } catch (e) {
      const line = pairingFailure(e, hub);
      log(`Pairing with ${hub} failed: ${/** @type {Error} */ (e).message}`);
      return { ok: false, field: Number.isInteger(/** @type {*} */ (e)?.status) && /** @type {*} */ (e).status > 0 ? 'code' : 'hub', error: line };
    } finally { pairingBusy = false; }
  }

  /**
   * "Create a network": the hub's first run (this PC in the machines file), then a restart as the hub whose window
   * opens on Add a machine, which shows the code the other machines join with.
   */
  async function createNetwork() {
    if (!pairingWanted || isQuitting || pairingBusy) return { ok: false, error: 'Busy.' };
    if (await holdsPairing()) return { ok: false, error: 'This machine is paired already.' };
    pairingBusy = true;
    try {
      firstRun();
    } catch (e) {
      pairingBusy = false;
      logError(`Create a network failed: ${/** @type {Error} */ (e).message}`);
      return { ok: false, error: `Couldn't create the network: ${/** @type {Error} */ (e).message}` };
    }
    log('Create a network (pairing window): restarting as the hub, on Add a machine.');
    void quitApp('restart', { route: CREATED_NETWORK_ROUTE, by: 'Create a network' });
    return { ok: true };
  }

  // ------------------------------------------------------------ the window

  /** The dashboard's address with this app's token in the fragment (never sent over HTTP; dashboard/api.js moves it to sessionStorage). */
  function dashboardUrlWith(/** @type {string|null} */ token) {
    if (!token) return `${windowOrigin}/`;
    return `${windowOrigin}/#${mode === 'hub' ? 'admin' : 'device'}=${encodeURIComponent(token)}`;
  }
  let deviceToken = /** @type {string|null} */ (null);
  const dashboardUrl = () => dashboardUrlWith(mode === 'hub' ? gw?.adminToken() ?? null : deviceToken);
  // The dashboard page the hub's first window opens on (reopenNoted), used once.
  let landingRoute = /** @type {string|null} */ (null);

  /** @param {string} name */
  const assetPath = (name) => path.join(assetsDir, name);

  /**
   * Shows the window, making it if needed. Why it opened goes to desktop.log (the app logs everything), so a window
   * nobody expected can be told from the log. @param {string} why
   */
  function showWindow(why) {
    if (pairingWanted && !isQuitting) { openPairingWindow(); return; }
    if (!windowAllowed || isQuitting) return;
    if (!mainWindow || mainWindow.isDestroyed()) { createWindow(why); return; }
    if (!mainWindow.isVisible() || mainWindow.isMinimized()) log(`window: opened (${why})`);
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    // Windows swaps a process's first window show for the show state its launcher asked for; a launcher that hides
    // its children (Node's windowsHide, a hidden updater script) left the reopened window invisible. Ask once more.
    if (!mainWindow.isVisible()) { log('the window did not show on the first try (its launcher started the app hidden); showing it again'); mainWindow.show(); }
    mainWindow.focus();
    mainWindow.flashFrame(false);
  }

  // The window's console errors logged this minute (APP_WINDOW_CONSOLE_ERRORS_PER_MINUTE).
  const consoleMinute = { start: 0, count: 0, dropped: 0 };

  /** @param {string} why what asked for it, logged when it first shows */
  function createWindow(why) {
    const window = new BrowserWindow({
      width: APP_WINDOW_WIDTH, height: APP_WINDOW_HEIGHT, minWidth: APP_WINDOW_MIN_WIDTH, minHeight: APP_WINDOW_MIN_HEIGHT,
      title: APP_PRODUCT_NAME, backgroundColor: WINDOW_BACKGROUND, autoHideMenuBar: true, show: false, icon: assetPath(platform === 'win32' ? 'icon.ico' : 'icon.png'),
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    mainWindow = window;
    window.webContents.setWindowOpenHandler(({ url }) => {
      if (APP_WINDOW_EXTERNAL_LINKS_IN_BROWSER && /^https?:\/\//i.test(url)) void electron.shell.openExternal(url);
      return { action: 'deny' };
    });
    window.webContents.on('will-navigate', (/** @type {*} */ event, /** @type {string} */ url) => {
      if (APP_WINDOW_LOCK_TO_DASHBOARD && !url.startsWith(`${windowOrigin}/`)) event.preventDefault();
    });
    // Each page the window ends on, and each that fails, is one line in desktop.log, so what the window shows can be
    // told from the log alone. A load another load replaced (ERR_ABORTED) is not a failure: the newer one reports.
    // Electron counts an HTTP error page as loaded, so the status is read here (did-navigate comes before did-finish-load).
    let onErrorPage = false;
    window.webContents.on('did-navigate', (/** @type {*} */ _event, /** @type {string} */ url, /** @type {number} */ status) => {
      onErrorPage = status >= HTTP_ERROR;
      if (onErrorPage) pageFailed(window, url, `it answered HTTP ${status}`);
    });
    window.webContents.on('did-finish-load', () => {
      if (onErrorPage) return;
      const url = window.webContents.getURL?.() || pageAsked;
      if (url.startsWith('data:')) { log(`window: showing ${pageName(url)}`); return; }
      const seq = pageSeq;
      void missingFiles(window).then((missing) => {
        if (seq !== pageSeq || window.isDestroyed()) return;
        if (missing.length) pageFailed(window, url, missingFilesLine(missing), missing.map((m) => m.file));
        else log(`window: showing ${pageName(url)}`);
      });
    });
    window.webContents.on('did-fail-load', (/** @type {*} */ _event, /** @type {number} */ code, /** @type {string} */ description, /** @type {string} */ url, /** @type {boolean} */ isMainFrame) => {
      if (!isMainFrame || code === USER_ABORTED) return;
      pageFailed(window, url, `${description || 'no reason given'} (${code})`);
    });
    // The page's own errors and a crashed or hung renderer go to desktop.log (APP_WINDOW_CONSOLE_ERRORS_PER_MINUTE), so a blank window leaves a trace.
    window.webContents.on('console-message', (/** @type {*} */ event, /** @type {*[]} */ ...rest) => {
      const line = consoleErrorLine(event, ...rest);
      if (!line || !(APP_WINDOW_CONSOLE_ERRORS_PER_MINUTE > 0)) return;
      const t = Date.now();
      if (t - consoleMinute.start >= 60_000) { // not-a-rule: one minute, the cap's own unit
        if (consoleMinute.dropped) log(`window console: ${consoleMinute.dropped} more error(s) in that minute not logged (APP_WINDOW_CONSOLE_ERRORS_PER_MINUTE)`);
        Object.assign(consoleMinute, { start: t, count: 0, dropped: 0 });
      }
      if (consoleMinute.count >= APP_WINDOW_CONSOLE_ERRORS_PER_MINUTE) { consoleMinute.dropped++; return; }
      consoleMinute.count++;
      log(line);
    });
    window.webContents.on('render-process-gone', (/** @type {*} */ _event, /** @type {{reason?: string, exitCode?: number}} */ details) => {
      logError(`window renderer gone: ${details?.reason ?? 'unknown'}${details?.exitCode != null ? ` (exit code ${details.exitCode})` : ''}`);
    });
    window.webContents.on('unresponsive', () => log('window unresponsive: its page stopped answering'));
    window.webContents.on('responsive', () => log('window responsive again'));
    // Closing the window destroys it (APP_WINDOW_CLOSE_ACTION), so a dashboard nobody looks at holds no memory and polls nothing.
    window.on('close', (/** @type {*} */ event) => { if (APP_WINDOW_CLOSE_ACTION === 'hide' && !isQuitting) { event.preventDefault(); window.hide(); } });
    // On Windows, hiding a window removes its taskbar button and overlay icon; re-apply on show.
    window.on('show', () => { if (mainWindow === window && platform === 'win32') { lastOverlayKey = ''; showBadge(badge); } });
    window.on('closed', () => { if (mainWindow === window) { mainWindow = null; lastOverlayWin = null; lastOverlayKey = ''; } });
    window.once('ready-to-show', () => { if (mainWindow === window) showWindow(why); });
    if (platform === 'win32' && badge) {
      lastOverlayWin = window;
      lastOverlayKey = `${badge.art}|${badge.text}`;
      window.setOverlayIcon(overlayIcon(badge.art), badge.text);
    }
    showPage(window, freshUrl());
  }

  /** The newest load asked of the window (showPage): a load asked before it that resolves later is dropped. */
  let pageSeq = 0;
  /** The address of the newest load asked of the window. */
  let pageAsked = '';
  /** The last message page made (messagePage), so its load lines can name it by its text. */
  let shownMessage = { url: '', text: '' };

  /** A message page's address, remembered with its text (pageName). @param {string} text @param {string} url */
  function notePage(text, url) {
    shownMessage = { url, text };
    return url;
  }

  /**
   * A page the window loads, named for desktop.log without its token: the dashboard by its origin, a message page
   * by its text.
   * @param {string} url
   */
  function pageName(url) {
    if (String(url).startsWith('data:')) return url === shownMessage.url ? `the page "${shownMessage.text}"` : 'a message page';
    try { return `the dashboard at ${new URL(url).origin}`; } catch { return 'a page'; }
  }

  /**
   * Every load of the main window goes through here. The newest load asked for wins: one asked earlier whose address
   * comes later (a keychain read) is dropped, never shown over it. Electron's promise is always handled: a load that a
   * newer load replaces rejects with ERR_ABORTED (Electron names the newer page in it), which is expected, and any
   * other failure is logged by did-fail-load. An address given as text loads at once.
   * @param {*} window @param {string|Promise<string>} next the page's address, or its address once read
   */
  function showPage(window, next) {
    const seq = ++pageSeq;
    const failed = (/** @type {*} */ e) => {
      // A Chromium load error: a newer load replaced it (ERR_ABORTED, USER_ABORTED), or did-fail-load has logged it.
      if (typeof e?.errno === 'number') return;
      log(`window: no page loaded: ${e?.message ?? e}`);
    };
    const load = (/** @type {string} */ url) => {
      if (seq !== pageSeq || !window || window.isDestroyed()) return;
      pageAsked = url;
      Promise.resolve(window.loadURL(url)).catch(failed);
    };
    if (typeof next === 'string') load(next);
    else next.then(load, failed);
  }

  /** The dashboard's own files the window's page did not get (pageFiles.js); none when the page can't say. @param {*} window @returns {Promise<import('./pageFiles.js').MissingFile[]>} */
  async function missingFiles(window) {
    try { return (await window.webContents.executeJavaScript(MISSING_FILES_SCRIPT)) ?? []; } catch { return []; }
  }

  /**
   * The window's page didn't load: a line in desktop.log, and for the dashboard a page that says it is trying again,
   * until it loads (tryAgain).
   * @param {*} window @param {string} url @param {string} why @param {string[]} [files] the page's own files that failed
   */
  function pageFailed(window, url, why, files = []) {
    const retry = !isQuitting && url.startsWith(String(windowOrigin));
    log(`window: ${pageName(url)} didn't load: ${why}${retry ? `; trying again in ${Math.round(reloadWaitMs() / SECOND_MS)} s` : ''}`);
    if (!retry) return;
    showPage(window, messagePage("The dashboard isn't opening yet.", 'Trying again…'));
    tryAgain(window, pageSeq, why, files);
  }

  /** The gateway may be restarting; a device waits longer, for a hub that may be asleep. */
  const reloadWaitMs = () => (mode === 'device' ? DEVICES_APP_RELOAD_AFTER_FAIL_MS : APP_WINDOW_RELOAD_AFTER_FAIL_MS);

  /**
   * After the wait, asks for what failed and loads the dashboard (a device: on the link's route) once it is there.
   * Asked first, so the window keeps its message page instead of flickering through a failed load at each try. Over when
   * the window closed or another page was asked of it (seq); only a new reason is logged.
   * @param {*} window @param {number} seq @param {string} why @param {string[]} files
   */
  function tryAgain(window, seq, why, files) {
    const over = () => isQuitting || seq !== pageSeq || window.isDestroyed();
    timers.setTimeout(async () => {
      if (over()) return;
      if (mode === 'device') { const origin = linkOrigin(); if (origin) windowOrigin = gatewayOrigin = origin; }
      const still = await pageProblem(files);
      if (over()) return;
      if (!still) { showPage(window, freshUrl()); return; }
      if (still !== why) log(`window: ${pageName(String(windowOrigin))} still doesn't load: ${still}`);
      tryAgain(window, seq, still, files);
    }, reloadWaitMs());
  }

  /** Why the dashboard's page, or one of these files of it, can't be had now, or null when they all can. @param {string[]} files */
  async function pageProblem(files) {
    for (const file of ['/', ...files]) {
      try {
        const res = await hubFetch(`${windowOrigin}${file}`, { signal: AbortSignal.timeout(DEVICES_APP_HUB_PROBE_TIMEOUT_MS) });
        void res.body?.cancel().catch(() => {});
        if (res.status >= HTTP_ERROR) return file === '/' ? `it answered HTTP ${res.status}` : missingFilesLine([{ file, status: res.status }]);
      } catch (e) {
        const error = /** @type {*} */ (e);
        return `no answer (${error?.cause?.code ?? error?.message ?? error})`;
      }
    }
    return null;
  }

  /** The window's address with a token read now (a device's comes from its pairing). */
  async function freshUrl() {
    if (mode === 'device' && pairingLocked) return lockedPage();
    if (mode === 'device' && !windowOrigin) return linkPage();
    if (mode === 'device') deviceToken = (await readPairing())?.token ?? null;
    const url = dashboardUrl();
    if (mode !== 'hub' || !landingRoute || !url.includes('#')) return url;
    const route = landingRoute;
    landingRoute = null;
    return `${url}&${route}`;
  }

  /** A request that now waits on the person (the uploads feature's 'request' event). @param {{request: *, notify?: {sound?: boolean, bringToFront?: boolean}}} e */
  function announceRequest({ request, notify: how = {} }) {
    if (notifyOn('app.notify.approval')) notify('Approval needed', `${request?.title ?? 'An upload'}
${request?.project?.name ?? request?.target ?? ''}`.trim(), { silent: how.sound === false });
    if (how.bringToFront) showWindow('an upload waits for approval'); else flash();
    void refreshTray();
  }

  function flash() {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isFocused()) mainWindow.flashFrame(true);
  }

  /** @param {string} title @param {string} body @param {{silent?: boolean}} [o] */
  function notify(title, body, { silent = false } = {}) {
    if (!Notification.isSupported()) return;
    const n = new Notification({ title, body, silent, urgency: 'critical', icon: assetPath('icon.png') });
    n.on('click', () => showWindow(`the notification "${title}" was clicked`));
    n.show();
  }

  // ------------------------------------------------------------ the tray

  /** Cached tray/overlay nativeImages so 5s tray refreshes skip PNG disk reads and Lanczos resizes. @type {Map<string, *>} */
  const trayIconCache = new Map();
  /** @type {Map<string, *>} */
  const overlayIconCache = new Map();
  let lastTrayImgKey = '';
  let lastTrayTip = '';
  /** @type {*} */
  let lastOverlayWin = null;
  let lastOverlayKey = '';
  /** @type {string|null} */
  let lastDockBadge = null;

  /** @param {string} state @param {string|null} [art] */
  function trayIcon(state, art = null) {
    const key = `${state}|${art ?? ''}`;
    const hit = trayIconCache.get(key);
    if (hit) return hit;
    let img = null;
    if (art) {
      const badged = nativeImage.createFromPath(assetPath(`status-${state}-${art}.png`));
      if (!badged.isEmpty()) img = badged;
    }
    if (!img) {
      const icon = nativeImage.createFromPath(assetPath(`status-${state}.png`));
      if (!icon.isEmpty()) img = icon.resize({ width: APP_TRAY_ICON_PX, height: APP_TRAY_ICON_PX, quality: 'best' });
    }
    if (!img) {
      const colour = STATE_COLOURS[/** @type {keyof typeof STATE_COLOURS} */ (state)] ?? STATE_COLOURS.off;
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><circle cx="16" cy="16" r="11" fill="${colour}"/></svg>`;
      img = nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`).resize({ width: APP_TRAY_ICON_PX, height: APP_TRAY_ICON_PX });
    }
    trayIconCache.set(key, img);
    return img;
  }

  /** @param {string} art */
  function overlayIcon(art) {
    const hit = overlayIconCache.get(art);
    if (hit) return hit;
    const icon = nativeImage.createFromPath(assetPath(`badge-${art}.png`));
    const img = icon.isEmpty() ? trayIcon('critical') : icon;
    overlayIconCache.set(art, img);
    return img;
  }

  /** Updates the tray icon and tooltip only when they actually changed. @param {string} state @param {string|null} art @param {string} tip */
  function applyTrayDisplay(state, art, tip) {
    if (!tray) return;
    const imgKey = `${state}|${art ?? ''}`;
    if (imgKey !== lastTrayImgKey) {
      lastTrayImgKey = imgKey;
      tray.setImage(trayIcon(state, art));
    }
    if (tip !== lastTrayTip) {
      lastTrayTip = tip;
      tray.setToolTip(tip);
    }
  }

  function createTray() {
    lastTrayImgKey = 'off|';
    lastTrayTip = `${APP_PRODUCT_NAME} - starting...`;
    tray = new Tray(trayIcon('off'));
    tray.setToolTip(lastTrayTip);
    if (APP_TRAY_CLICK_OPENS_WINDOW) { tray.on('click', () => showWindow('the tray icon was clicked')); tray.on('double-click', () => showWindow('the tray icon was clicked')); }
    buildTrayMenu();
    void refreshTray();
  }

  /** What the tray shows: in this process on the hub, from the hub (GET /api/tray) on a device. */
  async function readTray() {
    if (mode === 'hub') return gw ? trayStatus({ router: gw.router, signIn: gw.features.signIn, uploads: gw.features.uploads, desktop: desktopAlert, problems: gw.features.problems, load: gw.features.deviceLoad }) : null;
    const p = await readPairing();
    const origin = hubNow();
    if (!p || !origin) return null;
    try {
      const res = await hubGet(origin, '/api/tray', p.token);
      return res.ok ? await res.json() : null;
    } catch { return null; }
  }

  async function refreshTray() {
    if (!tray || isQuitting) return;
    if (mode === 'device' && pairingWanted) {
      applyTrayDisplay('off', null, tooltip({ badge: null, machines: [], extra: 'not paired with a hub yet' }));
      return;
    }
    if (mode === 'device' && pairingLocked) {
      applyTrayDisplay('critical', null, tooltip({ badge: null, machines: [], extra: DEVICES_APP_PAIRING_LOCKED_TEXT }));
      if (platform === 'darwin' && lastDockBadge !== '!') { lastDockBadge = '!'; app.dock?.setBadge('!'); }
      return;
    }
    const status = await readTray();
    const knownBefore = trayKnown;
    trayKnown = Boolean(status);
    if (!status) {
      // What waits there is unknown now: no badge and no alerts from before. approvalsWaiting and signedOut keep the
      // last answer, so what was already announced is not announced again once the hub answers.
      if (knownBefore) { showBadge(null); buildTrayMenu(); }
      applyTrayDisplay(mode === 'device' ? 'critical' : 'off', null, tooltip({ badge: null, machines: [], extra: mode === 'device' ? (hubNow() && link.state !== 'refused' ? `cannot reach the hub at ${hubNow()}` : deviceLine()) : 'starting...' }));
      return;
    }
    const previous = approvalsWaiting;
    approvalsWaiting = Number(status.approvals) || 0;
    const was = signedOut;
    signedOut = Array.isArray(status.signIn) ? status.signIn : [];
    const machines = Array.isArray(status.machines) ? status.machines : [];
    for (const id of signOutTold) {
      const m = machines.find((/** @type {*} */ x) => x.name === id);
      if (!signedOut.some((s) => s.machine === id) && (!m || m.state === 'connected')) signOutTold.delete(id);
    }
    const newlyOut = signedOut.filter((m) => !signOutTold.has(m.machine));
    for (const m of newlyOut) signOutTold.add(m.machine);
    // An overloaded machine is told of once, and again only after it was seen fine (one that stopped answering was not).
    const loads = Array.isArray(status.loads) ? status.loads : [];
    for (const o of loads) if (!o.overloaded) overloadTold.delete(o.machine);
    const newlyOver = loads.filter((/** @type {*} */ o) => o.overloaded && !overloadTold.has(o.machine));
    for (const o of newlyOver) overloadTold.add(o.machine);
    failuresTold ??= createToldFailures({ file: path.join(dataDir, PROBLEMS_TOLD_FILE), quietFirst: mode === 'device', log });
    const failed = failuresTold.news(Array.isArray(status.failures) ? status.failures : []);
    // A device reads its notification switches again right before one could show, so a change on either dashboard counts at
    // once; so does the hub for a failure, which is often told at its first look, before anything read them.
    if (failed.length || (mode === 'device' && (approvalsWaiting > previous || newlyOut.length || newlyOver.length))) await syncLaunchAtLogin();
    if (notifyOn('app.notify.failure')) for (const f of failed) notify(f.title, f.text);
    if (notifyOn('app.notify.signIn')) {
      for (const m of newlyOut) {
        notify('Sign in needed', `Studio on ${m.label || m.machine} is signed out. ${m.fix ?? 'Open Roblox Studio there and sign in.'}`);
        flash();
      }
    }
    if (notifyOn('app.notify.overload')) for (const o of newlyOver) notify(`${o.label || o.machine} is overloaded`, `${o.overloaded[0].toUpperCase()}${o.overloaded.slice(1)}`);
    // The hub announces each request as it arrives (announceRequest); a device learns of them here.
    if (mode === 'device' && notifyOn('app.notify.approval') && approvalsWaiting > previous) {
      notify('Approval needed', `${plural(approvalsWaiting, 'upload')} waiting for you`);
      flash();
    }
    showBadge(pickBadge({ approvals: approvalsWaiting, signIn: signedOut, doorwayPort: status.desktop?.doorway?.port ?? null }));
    applyTrayDisplay(trayState(machines), badge?.art ?? null, tooltip({ badge, machines }));
    if (!knownBefore || previous !== approvalsWaiting || signedOut.map((m) => m.machine).join() !== was.map((m) => m.machine).join()) buildTrayMenu();
    if (mode === 'hub') void syncLaunchAtLogin();
  }

  /** @param {import('./badge.js').Badge|null} next */
  function showBadge(next) {
    badge = next;
    if (platform === 'win32' && mainWindow && !mainWindow.isDestroyed()) {
      const overlayKey = badge ? `${badge.art}|${badge.text}` : '';
      if (mainWindow !== lastOverlayWin || overlayKey !== lastOverlayKey) {
        lastOverlayWin = mainWindow;
        lastOverlayKey = overlayKey;
        mainWindow.setOverlayIcon(badge ? overlayIcon(badge.art) : null, badge ? badge.text : '');
      }
    }
    if (platform === 'darwin') {
      const dockText = badge ? (badge.count ? String(badge.count) : '!') : '';
      if (dockText !== lastDockBadge) {
        lastDockBadge = dockText;
        app.dock?.setBadge(dockText);
      }
    }
  }

  function deviceLine() {
    const name = link.machine ?? 'This machine';
    const via = link.route ? ` via ${link.route === 'tailscale' ? 'Tailscale' : link.route === 'lan' ? 'LAN' : link.route}` : '';
    if (link.state === 'connected') return `${name}: connected to the hub${via}`;
    if (link.state === 'refused') return `${name}: refused by the hub (${link.reason})`;
    if (link.state === 'connecting') return `${name}: connecting to the hub${via}…`;
    if (link.state === 'locked') return `${name}: can't read its pairing (allow keychain access)`;
    if (pairingWanted || link.state === 'unpaired') return `${name}: not paired with a hub yet`;
    return `${name}: not connected to the hub`;
  }

  function buildTrayMenu() {
    if (!tray) return;
    const signInItems = trayKnown && signedOut.length ? [...signedOut.map((m) => ({ label: `Sign in needed: Studio on ${m.label || m.machine} is signed out`, click: () => showWindow('the tray menu') })), { type: 'separator' }] : [];
    const approvalsItems = trayKnown ? [{ label: approvalsWaiting ? `${plural(approvalsWaiting, 'upload')} waiting for you` : 'No uploads waiting for you', enabled: false }] : [];
    const permissionsItems = macAccess ? [{ label: macAccess.lastStatus && !macAccess.lastStatus.allGranted ? 'Permissions… (needs you)' : 'Permissions…', click: () => macAccess.showPermissions() }] : [];
    if (mode === 'device') {
      tray.setContextMenu(Menu.buildFromTemplate([
        ...signInItems, ...approvalsItems, { label: deviceLine(), enabled: false }, { type: 'separator' },
        { label: `Open ${APP_PRODUCT_NAME}`, click: () => showWindow('the tray menu') },
        ...permissionsItems,
        { label: 'Reload', click: () => { if (mainWindow && !mainWindow.isDestroyed()) showPage(mainWindow, freshUrl()); } },
        updateReady
          ? { label: updateWaits ? `Install Update ${updateReady} now (it waits for playtests here)` : `Install Update ${updateReady} (restarts the app)`, click: () => { timers.setTimeout(() => void updater?.check({ install: true }), DEVICES_UPDATES_CHECK_WHEN_HUB_ASKS_MS); } }
          : { label: `Check for Updates (this is ${version})`, click: () => { timers.setTimeout(() => void updater?.check(), DEVICES_UPDATES_CHECK_WHEN_HUB_ASKS_MS); } },
        { type: 'separator' },
        // Leaving the hub (DEVICES_APP_UNPAIR): two clicks, never a message box (APP_ERRORS_TO_ACTIVITY logs those as errors).
        ...(DEVICES_APP_UNPAIR && device && !pairingWanted ? (unpairArmed
          ? [{ label: 'Unpair now: this app forgets the hub', click: () => void unpairFromHub() }, { label: 'Keep paired', click: () => { unpairArmed = false; buildTrayMenu(); } }, { type: 'separator' }]
          : [{ label: 'Unpair from hub…', click: () => { unpairArmed = true; buildTrayMenu(); } }, { type: 'separator' }]) : []),
        { label: 'Quit', click: () => void quitApp('quit', { by: 'the tray menu' }) },
      ]));
      return;
    }
    /** @type {Record<string, *[]>} */
    const items = {
      signInAlerts: signInItems,
      approvalsWaiting: approvalsItems.length ? [...approvalsItems, { type: 'separator' }] : [],
      openWindow: [{ label: `Open ${APP_PRODUCT_NAME}`, click: () => showWindow('the tray menu') }, ...permissionsItems],
      restartGateway: [{ label: doorwayActive ? 'Restart Gateway (agents wait)' : 'Restart Gateway', click: () => void quitApp('restart', { by: 'the tray menu' }) }],
      restartAllBackends: [{ label: 'Restart All Backends', click: () => void restartAllBackends() }, { type: 'separator' }],
      // A dev run would register node_modules\electron\dist\electron.exe, which the OS lists as "Electron".
      launchAtLogin: [loginAllowed()
        ? { label: 'Start at Login', type: 'checkbox', checked: wantLogin === true, click: (/** @type {*} */ item) => setLaunchAtLogin(Boolean(item.checked)) }
        : { label: 'Start at Login (installed app only)', enabled: false }, { type: 'separator' }],
      quit: [{ label: 'Quit', click: () => void quitApp('quit', { by: 'the tray menu' }) }],
    };
    tray.setContextMenu(Menu.buildFromTemplate(APP_TRAY_MENU.flatMap((key) => items[key] ?? [])));
  }

  /** Unpair from hub (tray, two clicks): the pairing goes from this machine, then a restart shows the pairing window. */
  async function unpairFromHub() {
    unpairArmed = false;
    try {
      await device?.client?.forget();
      log('Unpaired from the hub (tray). Remove this machine on the hub too: Settings › the machine › Remove.');
    } catch (e) { logError(`Unpair from hub failed: ${/** @type {Error} */ (e).message}`); buildTrayMenu(); return; }
    await quitApp('restart', { by: 'Unpair from hub' });
  }

  async function restartAllBackends() {
    for (const b of gw?.router.backends.values() ?? []) {
      if (!b.enabled) continue;
      try { await b.restart('Restart All Backends (tray)'); } catch (e) { log(`Restart of ${b.id} failed: ${/** @type {Error} */ (e).message}`); }
    }
  }

  // ------------------------------------------------------------ Start at login (app.launchAtLogin)

  const loginAllowed = () => !APP_LAUNCH_AT_LOGIN_PACKAGED_ONLY || app.isPackaged;
  function loginSettings() {
    const args = APP_LAUNCH_AT_LOGIN_HIDDEN ? ['--hidden'] : [];
    return app.isPackaged ? { path: process.execPath, args } : { path: process.execPath, args: [app.getAppPath(), ...args] };
  }

  /**
   * This machine's own switches: the hub's rules here, the hub's settings for this device on a device. Each is
   * true, false or null (not known yet).
   * @returns {Promise<Record<typeof OWN_SWITCHES[number], boolean|null>>}
   */
  async function readOwnSwitches() {
    /** @type {Record<string, boolean|null>} */
    const out = Object.fromEntries(OWN_SWITCHES.map((id) => [id, null]));
    if (mode === 'hub') {
      if (!gw) return out;
      for (const id of OWN_SWITCHES) {
        const v = gw.rules.get(id, { machine: gw.router.hub() ?? undefined });
        out[id] = typeof v === 'boolean' ? v : null;
      }
      return out;
    }
    const p = await readPairing();
    const origin = hubNow();
    if (!p || !origin) return out;
    try {
      const res = await hubGet(origin, `/api/settings?machine=${encodeURIComponent(p.machine)}`, p.token);
      if (!res.ok) return out;
      const rules = (await res.json())?.rules ?? [];
      for (const id of OWN_SWITCHES) {
        const v = rules.find((/** @type {*} */ r) => r.id === id)?.machines?.[p.machine]?.value;
        out[id] = typeof v === 'boolean' ? v : null;
      }
    } catch { /* the hub is away: keep what is known */ }
    return out;
  }

  /** A notification setting for this machine (app.notify.*): on until a setting says off. @param {string} id */
  const notifyOn = (id) => ownSwitches[id] !== false;

  /**
   * One of this machine's own switches now: the hub reads its rules as they are; a device its last read (readOwnSwitches),
   * or the rule's default until the first read.
   * @param {typeof OWN_SWITCHES[number]} id @param {boolean} fallback the rule's default
   */
  function ownSwitch(id, fallback) {
    if (mode === 'hub' && gw) {
      const v = gw.rules.get(id, { machine: gw.router.hub() ?? undefined });
      return typeof v === 'boolean' ? v : fallback;
    }
    return typeof ownSwitches[id] === 'boolean' ? ownSwitches[id] : fallback;
  }

  /**
   * Brings this machine in line with its own settings: the OS login item (only when it changed, and only for the
   * installed app), the notification switches and, on a Mac, the focus guard.
   */
  async function syncLaunchAtLogin() {
    const read = await readOwnSwitches();
    for (const [id, v] of Object.entries(read)) if (v !== null) ownSwitches[id] = v;
    if (macAccess && read['capture.focusGuard'] !== null) macAccess.setFocusGuard?.(read['capture.focusGuard']);
    const want = read['app.launchAtLogin'] === null ? null : read['app.launchAtLogin'] === true;
    if (want === null) return;
    const changed = want !== wantLogin;
    wantLogin = want;
    if (changed) buildTrayMenu();
    if (!loginAllowed() || want === loginItem) return;
    app.setLoginItemSettings({ ...loginSettings(), openAtLogin: want });
    loginItem = want;
    log(`Start at login ${want ? 'on' : 'off'} (app.launchAtLogin).`);
  }

  /** The tray's checkbox: changes the rule for this machine (recorded in the settings history), then the OS. @param {boolean} on */
  function setLaunchAtLogin(on) {
    if (mode !== 'hub' || !gw) return;
    const hub = gw.router.hub();
    if (!hub) return;
    gw.store.set({ rule: 'app.launchAtLogin', scope: 'machine', target: hub, value: on, by: 'tray' });
    void syncLaunchAtLogin();
  }

  // ------------------------------------------------------------ quitting

  /**
   * "quit" closes everything, the doorway and the Rojo servers included; "restart" and "stop" leave the doorway
   * holding requests (and Rojo running) for the next process, which "restart" also starts.
   * @param {'quit'|'restart'|'stop'} [how]
   * @param {{route?: string, by?: string}} [opts] route: the dashboard page the next app's window opens on; by: who asked
   *   (desktop.log and the run record, APP_RUN_RECORD)
   */
  async function quitApp(how = 'quit', { route, by = 'the app' } = {}) {
    if (isQuitting) return;
    isQuitting = true;
    log(`${how} requested by ${by}`);
    runRecord?.end(how, by);
    // Stopping for an update or restart with the window open: the next app shows it again (APP_REOPEN_WINDOW_WITHIN_MS).
    const open = (/** @type {*} */ w) => Boolean(w && !w.isDestroyed() && w.isVisible?.() && !w.isMinimized?.());
    if (how !== 'quit' && (open(mainWindow) || open(pairWindow))) {
      try { fs.writeFileSync(path.join(dataDir, APP_REOPEN_WINDOW_FILE), JSON.stringify({ at: Date.now(), ...(route ? { route } : {}) })); } catch (e) { log(`could not note the open window: ${/** @type {Error} */ (e).message}`); }
    }
    for (const t of intervals) timers.clearInterval(t);
    pairingDone?.(false);
    tray?.setToolTip(`${APP_PRODUCT_NAME} - ${how === 'quit' ? 'quitting' : 'restarting'}, finishing calls in progress...`);
    updater?.stop();
    releases?.stop();
    try { await device?.stop(`the app is ${how === 'quit' ? 'quitting' : 'restarting'} (${by})`); } catch (e) { log(`Device link stop failed: ${/** @type {Error} */ (e).message}`); }
    if (gw) {
      const quitting = how === 'quit' || !doorwayActive;
      try {
        // A real quit stops every Rojo server (ROJO_STOP_ON_QUIT); a restart or update leaves them for the next gateway to adopt.
        if (quitting) await gw.features.rojo.shutdown({ quit: true });
        await gw.close({ quitting, drainMs: APP_QUIT_DRAIN_FIRST ? NETWORK_GATEWAY_DRAIN_MS : 0 });
      } catch (e) { log(`Gateway shutdown failed: ${/** @type {Error} */ (e).message}`); }
    }
    if (how === 'quit' && doorwayActive && !(await doorway.stop())) log('The doorway did not confirm it stopped.');
    if (how === 'restart') app.relaunch({ args: loginSettings().args });
    shutdownComplete = true;
    app.quit();
    // A quit that began outside the app was cancelled by before-quit so this could drain first, and Electron then
    // ignores this app.quit(): leave anyway once everything is finished.
    timers.setTimeout(() => app.exit(0), APP_QUIT_FORCE_EXIT_MS).unref?.();
  }

  return {
    prepare, start, quit: quitApp, refreshTray, checkDoorway, syncLaunchAtLogin, announceRequest,
    /** For tests: what the shell is doing now. */
    get state() {
      return {
        mode, dataDir, isQuitting, shutdownComplete, doorwayActive, gatewayOrigin, windowOrigin, badge, approvalsWaiting, signedOut,
        doorwayDown, wantLogin, loginItem, gateway: gw, device, window: mainWindow, tray, desktop: desktopAlert(), link,
        pairingWanted, pairWindow,
      };
    },
  };
}

/** @typedef {ReturnType<typeof createShell>} Shell */
