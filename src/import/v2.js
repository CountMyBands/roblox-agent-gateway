// @ts-check
// Reads a v2 data folder (read-only) and maps every setting in it onto v3
// rules, so the cut-over changes nothing. A v2 setting whose v3 value is fixed
// in code (src/constants/) is reported when it equals the constant and listed
// in unmapped when it differs: v3 has no setting to carry it. Nothing is
// written here: the result is a plan (values for rules.json, the machines,
// the secrets that go to the OS keychain, a line per carried setting, and
// every key that maps to no rule), which the caller shows or applies.
//
// Secret values are never copied into the result. A secret is reported only
// as "this exists, here, and goes to the OS keychain" (its v3 name and where
// it sits in the v2 folder); applyImport (apply.js) reads the value from
// there when it writes it to v3's secret store.
import fs from 'node:fs';
import path from 'node:path';
import { checkValue } from '../rules/define.js';
import { Registry } from '../rules/registry.js';
import { constant, isConstantRef } from '../constants/index.js';
import { MACHINES_NAME_PATTERN } from '../constants/machines.js';
import { TOOLS_MACHINE_ARGUMENT, TOOLS_OFF_BY_DEFAULT } from '../constants/tools.js';
import { TRANSFER_RELAY_TOKEN_SECRET_NAME } from '../constants/transfer.js';
import { DEVICES_TOKEN_SECRET_PREFIX } from '../constants/devices.js';
import { secretName } from '../features/uploads/accounts.js';

/**
 * @typedef {import('../rules/registry.js').Values} Values
 * @typedef {{kind: 'local'|'ssh', command: string, args: string[], env: Record<string, string>}} Transport
 * @typedef {{id: string, label: string, enabled: boolean, os?: 'windows'|'mac', transport: Transport, secretEnv?: string[]}} Machine
 *   secretEnv: environment variables v2 passed that look secret; kept out of env, carried to the secret store
 * @typedef {{file: string, path: (string|number)[], sealed?: boolean, kind?: 'deviceTokenHashes'}} SecretRef  where the value sits in the v2 folder (no value)
 * @typedef {{what: string, source: string, to: 'osKeychain', name: string, ref: SecretRef}} Secret
 *   name: the v3 secret name it is stored under (for device token hashes, the prefix: one name per hash)
 * @typedef {{rule?: string, constant?: string, title: string, scope: 'global'|'machine', target?: string, value: *, default: *, changed: boolean, from: string, note?: string, v2?: *}} ReportLine
 *   rule: the rule it was carried onto; constant: the 'area.NAME' it equals, when v3 fixes the value in code;
 *   v2: v2's own value when it differs from value (a merged or converted setting)
 * @typedef {{key: string, value?: *, reason: string}} Unmapped
 * @typedef {{file: string, to: string, what: string, count: number, note?: string}} DataFile  a v2 data file carried whole, to a path in v3's data folder
 * @typedef {object} ImportResult
 * @property {string} from              the v2 data folder read
 * @property {{global: Record<string, *>, machines: Record<string, Record<string, *>>}} values  only values that differ from the default
 * @property {Machine[]} machines
 * @property {Secret[]} secrets
 * @property {ReportLine[]} report     every v2 setting that maps to a rule (changed or not) or equals its constant
 * @property {Unmapped[]} unmapped     every v2 key that maps to no rule, or to a constant it differs from
 * @property {{accounts: object[], devices: object[], signIn: object[]}} records  data carried as records, not rules
 * @property {DataFile[]} files        data files carried (Rojo projects, upload requests, the upload ledger)
 * @property {{file: string, reason: string}[]} notRead  other files in the folder this import leaves alone
 * @property {{key: string, reason: string}[]} skipped  left behind on purpose (the user's decisions); values never shown
 */

const KEYCHAIN = /** @type {const} */ ('osKeychain');
// Key names whose values are treated as secrets wherever they appear.
const SECRET_KEY = /token|secret|passw|cookie|api.?key|credential|sealed|private.?key|(^|_)key$/i;
const isSsh = (/** @type {*} */ command) => /(^|[\\/])ssh(\.exe)?$/i.test(String(command || ''));
const isObject = (/** @type {*} */ v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const same = (/** @type {*} */ a, /** @type {*} */ b) => JSON.stringify(a) === JSON.stringify(b);
const on = (/** @type {*} */ v) => v !== false; // v2 reads these switches as "on unless false"
const BYTES_PER_MB = 1024 * 1024; // not-a-rule: unit conversion
const MS_PER_MINUTE = 60 * 1000; // not-a-rule: unit conversion

/**
 * A mapping entry for one v2 key. A target is a rule id, or 'area.NAME' for a
 * value fixed in code (src/constants/<area>.js):
 *   'rule.id' or ['rule.a', 'rule.b']        carried as-is
 *   {rules, convert?, note?}                 carried after convert(v2Value)
 *   {nested: Table}                          an object whose keys are mapped by Table
 *   {secret: 'what', name}                   a secret: reported by name only; name is its v3 secret name
 *   {dead: 'reason'}                         read by nothing; listed in unmapped with the reason
 *   {skip: 'reason'}                         never carried, on purpose (a decision of the user's); listed in skipped, value not shown
 *   {special: true}                          handled outside the table walk
 * @typedef {string | string[] | {rules: string|string[], convert?: (v: *) => *, note?: string} | {nested: Record<string, *>} | {secret: string, name: string} | {dead: string} | {skip: string} | {special: true}} Entry
 * @typedef {Record<string, Entry>} Table
 */

// The user (P10 B, 2026-12-04): v3 keeps its own neutral SCREENING_PROMPT; v2's
// prompt, with its "already terminated once" account-history line, is never
// carried, as an override or otherwise.
const SKIP_PROMPT = "P10 B: v3 keeps its own neutral screening prompt (screening.SCREENING_PROMPT); v2's prompt and its account-history line are not carried";

// config.json "openPlace" (lib/place-launcher.js DEFAULT_OPEN_PLACE_CONFIG)
/** @type {Table} */
const OPEN_PLACE = {
  waitMs: 'launches.STUDIO_LAUNCH_WAIT_MS',
  maxWaitMs: 'launches.STUDIO_LAUNCH_MAX_WAIT_MS',
  pollMs: 'launches.STUDIO_LAUNCH_POLL_MS',
  connectTimeoutMs: 'launches.STUDIO_LAUNCH_CONNECT_TIMEOUT_MS',
  identifyTimeoutMs: 'launches.STUDIO_LAUNCH_IDENTIFY_TIMEOUT_MS',
  identifyPollMs: 'launches.STUDIO_LAUNCH_IDENTIFY_POLL_MS',
  relaunchCooldownMs: { rules: 'studio.launch.relaunchCooldownMinutes', convert: (ms) => (typeof ms === 'number' ? ms / MS_PER_MINUTE : ms), note: 'v2 relaunchCooldownMs, in minutes' },
  signInCheckAfterMs: 'signIn.SIGN_IN_AFTER_LAUNCH_CHECK_MS',
  signInCheckEveryMs: 'signIn.SIGN_IN_AFTER_LAUNCH_CHECK_EVERY_MS',
  launchGapMs: 'studio.launch.gapMs',
};

// "playtest" (lib/playtest-queue.js DEFAULT_PLAYTEST_CONFIG)
/** @type {Table} */
const PLAYTEST = {
  waitMs: 'playtests.PLAYTESTS_QUEUE_WAIT_MS',
  maxWaitMs: 'playtests.PLAYTESTS_QUEUE_MAX_WAIT_MS',
  pollMs: 'playtests.PLAYTESTS_QUEUE_POLL_MS',
  waitingTtlMs: 'playtests.PLAYTESTS_QUEUE_WAITING_TTL_MS',
  grantTtlMs: 'playtests.PLAYTESTS_QUEUE_GRANT_TTL_MS',
};

// "signIn" (lib/studio-signin.js DEFAULT_SIGNIN_CONFIG; enabled at server.js:2941)
/** @type {Table} */
const SIGN_IN = {
  enabled: { rules: 'signIn.SIGN_IN_ENABLED', convert: on },
  checkEveryMs: 'signIn.SIGN_IN_CHECK_EVERY_MS',
  signedOutCheckEveryMs: 'signIn.SIGN_IN_SIGNED_OUT_CHECK_EVERY_MS',
  reuseMs: 'signIn.SIGN_IN_REUSE_MS',
  startupDelayMs: 'signIn.SIGN_IN_STARTUP_DELAY_MS',
};

// "health" (lib/target-health.js DEFAULT_HEALTH_CONFIG)
/** @type {Table} */
const HEALTH = {
  probeTimeoutMs: 'health.probeTimeoutMs',
  callTimeoutMs: 'health.callTimeoutMs',
  quarantineAfter: 'health.HEALTH_QUARANTINE_AFTER',
  quarantineMs: 'health.HEALTH_QUARANTINE_RECHECK_MS',
  maxQuarantineMs: 'health.HEALTH_QUARANTINE_RECHECK_MAX_MS',
  allStuckRestartCooldownMs: { skip: 'v3 never restarts a machine by itself when its Studios hang (the user, 2026-12-07)' },
};

// "testCopies" (lib/test-copies.js DEFAULT_TEST_COPY_CONFIG)
/** @type {Table} */
const TEST_COPIES = {
  keep: 'testCopies.TEST_COPIES_KEEP_ON_HUB',
  reuseSnapshotSeconds: { skip: 'a place download is never reused: every copy downloads the place again (the user, 2026-12-08)' },
  idleCloseMinutes: 'testCopies.idleCloseMinutes',
  strayCloseMinutes: 'testCopies.TEST_COPIES_STRAY_CLOSE_MINUTES',
  orphanMinAgeMinutes: 'testCopies.TEST_COPIES_STRAY_MIN_AGE_MINUTES',
  unresponsiveCloseMinutes: 'testCopies.TEST_COPIES_UNRESPONSIVE_CLOSE_MINUTES',
  downloadTimeoutMs: 'testCopies.TEST_COPIES_DOWNLOAD_TIMEOUT_MS',
  buildTimeoutMs: { dead: 'declared in lib/test-copies.js defaults but never read by v2' },
};

// "scriptedPlaytests" (lib/scripted-playtests.js DEFAULT_SCRIPTED_CONFIG)
/** @type {Table} */
const SCRIPTED = {
  maxCopies: 'playtests.scripted.maxCopiesPerRun',
  openGapMs: 'playtests.PLAYTESTS_SCRIPTED_OPEN_GAP_MS',
  bootTimeoutMs: 'playtests.PLAYTESTS_SCRIPTED_BOOT_TIMEOUT_MS',
  suiteTimeoutMs: 'playtests.PLAYTESTS_SCRIPTED_SUITE_TIMEOUT_MS',
  unitTimeoutMs: 'playtests.PLAYTESTS_SCRIPTED_UNIT_TIMEOUT_MS',
  reportDir: 'playtests.scripted.reportDir',
};

// "rojo" (lib/rojo-projects.js DEFAULT_ROJO_CONFIG)
/** @type {Table} */
const ROJO = {
  managerPort: 'rojo.ROJO_MANAGER_PORT',
  portStart: 'rojo.ROJO_PORTS_FIRST',
  pollMs: 'rojo.ROJO_POLL_MS',
  idlePollMs: 'rojo.ROJO_IDLE_POLL_MS',
  startTimeoutMs: 'rojo.ROJO_START_TIMEOUT_MS',
  maxLogLines: 'rojo.ROJO_MAX_LOG_LINES',
  maxLogBytes: 'rojo.ROJO_MAX_LOG_BYTES',
};

// "updates" (lib/updates.js DEFAULT_UPDATES_CONFIG; enabled at server.js:2979)
/** @type {Table} */
const UPDATES = {
  enabled: { rules: 'updates.enabled', convert: on },
  repo: 'updates.repo',
  checkMinutes: 'app.UPDATES_CHECK_MINUTES',
  keepVersions: 'app.UPDATES_KEEP_VERSIONS',
};

// "devices" in config.json (lib/devices.js DEFAULT_DEVICES_CONFIG; tailscale at server.js:2947)
/** @type {Table} */
const DEVICES_BLOCK = {
  port: 'devices.DEVICES_PORT',
  heartbeatMs: 'devices.DEVICES_HEARTBEAT_MS',
  requestTimeoutMs: 'devices.DEVICES_REQUEST_TIMEOUT_MS',
  restartMinMs: 'devices.DEVICES_LOCAL_CLIENT_RESTART_MIN_MS',
  restartMaxMs: 'devices.DEVICES_LOCAL_CLIENT_RESTART_MAX_MS',
  maxLogLines: 'devices.DEVICES_MAX_LOG_LINES',
  allowLan: { special: true }, // devices.json's allowLan wins over it
  tailscale: { special: true }, // with transfer.tailscale: one rule, devices.tailscalePublish
};

// "doorway" (electron/main.cjs:124-133)
/** @type {Table} */
const DOORWAY = {
  enabled: { rules: 'network.NETWORK_DOORWAY_ENABLED', convert: on },
  gatewayPort: 'network.NETWORK_GATEWAY_INTERNAL_PORT',
  relayPort: 'network.NETWORK_RELAY_INTERNAL_PORT',
  holdSeconds: { rules: 'network.NETWORK_DOORWAY_HOLD_MS', convert: (s) => (typeof s === 'number' ? s * 1000 : s), note: 'v2 holdSeconds, in ms' },
};

// "transfer" (server.js:752-757, 2947)
/** @type {Table} */
const TRANSFER = {
  port: 'transfer.TRANSFER_RELAY_PORT',
  token: { secret: 'Transfer relay token', name: TRANSFER_RELAY_TOKEN_SECRET_NAME },
  publicUrl: 'transfer.TRANSFER_PUBLIC_URL',
  tailscale: { special: true }, // with devices.tailscale: one rule, devices.tailscalePublish
};

// "insertInstance" (server.js:1415-1419)
/** @type {Table} */
const INSERT = {
  roots: 'transfer.insert.allowedFolders',
  maxBytes: { rules: 'transfer.TRANSFER_INSERT_MAX_MB', convert: (b) => (typeof b === 'number' ? b / BYTES_PER_MB : b), note: 'v2 maxBytes, in MB (v2 caps it at the built-in limit)' },
};

// "assets" (lib/assets/service.js DEFAULT_ASSET_CONFIG, review.js DEFAULT_REVIEW)
/** @type {Table} */
const ASSETS = {
  approvalWaitMs: 'uploads.UPLOADS_APPROVAL_WAIT_MS',
  requestTtlHours: 'uploads.approvalExpiryHours',
  maxHistory: 'uploads.UPLOADS_HISTORY_MAX_ITEMS',
  uploadsLocked: 'uploads.locked',
  bleedImages: 'uploads.UPLOADS_IMAGES_BLEED_ALPHA',
  notify: { nested: { sound: 'uploads.UPLOADS_NOTIFY_SOUND', bringToFront: 'uploads.UPLOADS_NOTIFY_BRING_TO_FRONT' } },
  autoDecide: {
    nested: {
      // v2's screened switch covered images and icons; v3 has one per type.
      approveClear: ['uploads.autoUpload.images', 'uploads.autoUpload.icons'],
      denyViolations: 'uploads.UPLOADS_AUTO_DECIDE_DECLINE_VIOLATIONS',
      approveWithoutImages: { special: true }, // with approveUnreviewable, onto the unscreened types
      approveUnreviewable: { special: true },
    },
  },
  review: {
    nested: {
      enabled: 'screening.enabled',
      command: 'screening.SCREENING_COMMAND',
      model: 'screening.model',
      fallbackModel: 'screening.fallbackModel',
      effort: 'screening.effort',
      timeoutMs: 'screening.SCREENING_TIMEOUT_MS',
      // v2 never read a prompt from config.json (its prompt was in code); any such key is skipped, never an override.
      prompt: { skip: SKIP_PROMPT },
      promptFile: { skip: SKIP_PROMPT },
    },
  },
  shadowedBackendTools: { special: true },
  migratedFrom: { dead: 'record that the one-time import from the old rbx-asset-gateway folder already ran; accounts now come from v2 itself' },
};

// config.json top level
/** @type {Table} */
const TOP = {
  port: 'network.port',
  hub: { special: true },
  playtestMachine: { special: true },
  backends: { special: true },
  disabledTools: { special: true },
  playWarmupSeconds: 'playtests.warmupSeconds',
  openPlace: { nested: OPEN_PLACE },
  playtest: { nested: PLAYTEST },
  signIn: { nested: SIGN_IN },
  health: { nested: HEALTH },
  testCopies: { nested: TEST_COPIES },
  scriptedPlaytests: { nested: SCRIPTED },
  recording: { nested: { keepDays: 'data.recordings.keepDays' } },
  rojo: { nested: ROJO },
  history: { nested: { limit: 'data.DATA_HISTORY_LIMIT', maxFileBytes: 'data.DATA_HISTORY_MAX_FILE_BYTES' } },
  updates: { nested: UPDATES },
  devices: { nested: DEVICES_BLOCK },
  doorway: { nested: DOORWAY },
  transfer: { nested: TRANSFER },
  insertInstance: { nested: INSERT },
  assets: { nested: ASSETS },
  jev: { dead: 'left over from the removed Jev tools; v2 no longer reads it' },
};

// v2's own built-in defaults that were the user's setup. v3's defaults for these
// are neutral (empty: not configured), so a fresh install names no one's
// folders or models; a v2 config that leaves the key out ran with v2's
// value, so the import carries it and the gateway behaves the same after the
// cut-over. Key path in config.json → the rule and v2's value (with ~ for the
// home folder, as v3 reads paths).
/** @type {Record<string, {rule: string, value: *, v2: string}>} */
export const V2_BUILT_IN = {
  'insertInstance.roots': { rule: 'transfer.insert.allowedFolders', value: ['~/Documents/GitHub', '~/.t3/userdata/attachments'], v2: 'server.js:158 (DEFAULT_INSERT_ROOTS)' },
  'assets.review.model': { rule: 'screening.model', value: 'gpt-5.6-luna', v2: 'lib/assets/review.js:26 (DEFAULT_REVIEW.model)' },
  'assets.review.fallbackModel': { rule: 'screening.fallbackModel', value: 'gpt-reserve', v2: 'lib/assets/review.js:30 (DEFAULT_REVIEW.fallbackModel)' },
  'scriptedPlaytests.reportDir': { rule: 'playtests.scripted.reportDir', value: '~/.t3/userdata/attachments/release-checks', v2: 'lib/scripted-playtests.js:34 (DEFAULT_SCRIPTED_CONFIG.reportDir)' },
};

/** Backend keys handled per machine (server.js addRuntime, backendIsRemote, relayForward...). */
const BACKEND_KEYS = new Set(['name', 'label', 'command', 'args', 'env', 'enabled', 'autoPick', 'openPlace', 'remote', 'os', 'maxTestCopies', 'relayForward', 'transferUrl']);

/** Ids v3 needs where a v2 record has none (each the same on every run, so a second import finds them). */
export const V2_IDS = {
  account: (/** @type {number} */ i) => `v2-account-${i + 1}`,
  key: (/** @type {number} */ j) => `v2-key-${j + 1}`,
  /** v2's lone unscoped apiKey becomes a key in no slot: it signs nothing until someone puts it in one (ACCOUNTS_KEYS_PICK_ORDER). */
  legacyKey: 'v2-legacy-key',
};

/**
 * v2 data files carried whole (apply.js converts what differs): v2 name →
 * where v3 keeps it in its data folder, what it is, and how to count it.
 * @type {Record<string, {to: string, what: string, count: (data: *) => number}>}
 */
export const DATA_FILES = {
  'rojo-projects.json': { to: 'rojo-projects.json', what: 'Rojo projects', count: (d) => (Array.isArray(d?.projects) ? d.projects.length : 0) },
  'requests.json': { to: 'uploads/requests.json', what: 'Upload requests', count: (d) => (Array.isArray(d?.items) ? d.items.length : 0) },
  'ledger.json': { to: 'uploads/ledger.json', what: 'Upload ledger entries', count: (d) => (isObject(d) ? Object.keys(d).length : 0) },
};

/** Files in a v2 data folder this import knowingly leaves alone. */
const KNOWN_FILES = /** @type {Record<string, string>} */ ({
  'launches.json': 'launch records (runtime state, kept a day)',
  'rojo-multiplex.imported.json': 'record of a one-time import from rojo-multiplex',
  'jev-keys.json': 'holds a secret of the removed Jev tools; not carried (delete after cut-over)',
  'device.json': "a device's pairing with its hub (holds a token); imported on that device, not here",
  'Local State': "Electron's own state (holds the key v2's sealed values are sealed with; only the desktop app's unsealer reads it)", Preferences: 'Electron window state',
});

/** Paths for messages: key names only, never values. @param {...(string|number)} parts */
const at = (...parts) => parts.filter((p) => p !== '').join('.');

/** Copy of v for display with any secret-looking key's value hidden. @param {*} v @param {string} [key] @returns {*} */
function safe(v, key = '') {
  if (SECRET_KEY.test(key) && v !== '' && v != null) return '(secret, not shown)';
  if (Array.isArray(v)) return v.map((x) => safe(x));
  if (isObject(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, safe(x, k)]));
  return v;
}

/** @param {string} file @returns {{data: *, problem?: string} | null} null when the file is absent */
function readJson(file) {
  if (!fs.existsSync(file)) return null;
  try {
    return { data: JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch (e) {
    return { data: null, problem: `could not be read as JSON (${/** @type {Error} */ (e).message.split('\n')[0]})` };
  }
}

/**
 * Reads a v2 data folder and maps it onto v3 rules. Reads only; writes nothing.
 * @param {string} dir  the v2 data folder (%APPDATA%/roblox-agent-gateway on the hub)
 * @param {Registry} registry  a registry with the full catalog; not modified
 * @returns {ImportResult}
 */
export function importV2(dir, registry) {
  if (!fs.existsSync(path.join(dir, 'config.json'))) throw new Error(`No v2 config.json in ${dir}`);

  /** @type {ImportResult} */
  const out = { from: path.resolve(dir), values: { global: {}, machines: {} }, machines: [], secrets: [], report: [], unmapped: [], records: { accounts: [], devices: [], signIn: [] }, files: [], notRead: [],
    // v2's screening prompt lived in its code (reference/screening-prompt.md, lib/assets/review.js), so nothing in the folder carries it; said here so the report shows it.
    skipped: [{ key: "v2's screening prompt (lib/assets/review.js), with its \"already terminated once\" account-history line", reason: SKIP_PROMPT }] };
  const secret = (/** @type {string} */ what, /** @type {string} */ source, /** @type {string} */ name, /** @type {SecretRef} */ ref) => out.secrets.push({ what, source, to: KEYCHAIN, name, ref });
  const unmapped = (/** @type {string} */ key, /** @type {*} */ value, /** @type {string} */ reason) =>
    out.unmapped.push({ key, ...(value === undefined ? {} : { value: safe(value, key.split('.').pop()) }), reason });

  /**
   * Carries one value onto a rule. Values the rule can't hold go to unmapped,
   * so nothing invalid reaches `values` and nothing is dropped silently. A
   * constant ('area.NAME') carries nothing: a v2 value equal to it is
   * reported, any other goes to unmapped.
   * @param {string} rule @param {*} value
   * @param {{scope?: 'global'|'machine', target?: string, from: string, note?: string}} o
   */
  function put(rule, value, { scope = 'global', target, from, note }) {
    if (isConstantRef(rule)) {
      const c = constant(rule);
      const fixedIn = `fixed in code (${c.file} ${c.name})`;
      if (!same(value, c.value)) return unmapped(from, value, fixedIn);
      out.report.push({ constant: c.ref, title: c.name, scope: 'global', value, default: c.value, changed: false, from, note: note ? `${note}; ${fixedIn}` : fixedIn });
      return;
    }
    const def = registry.rules.get(rule);
    if (!def) return unmapped(from, value, `maps to rule ${rule}, which the catalog does not declare`);
    if (!def.scopes.includes(scope)) return unmapped(from, value, `${def.title} (${rule}) can't be set per ${scope}`);
    const bad = checkValue(def.type, value);
    if (bad) return unmapped(from, value, `${def.title} (${rule}) ${bad}; v2 value not carried`);
    const below = scope === 'machine' && Object.hasOwn(out.values.global, rule) ? out.values.global[rule] : def.default;
    const changed = !same(value, below);
    if (changed) {
      if (scope === 'global') out.values.global[rule] = value;
      else (out.values.machines[/** @type {string} */ (target)] ??= {})[rule] = value;
    }
    out.report.push({ rule, title: def.title, scope, ...(target ? { target } : {}), value, default: def.default, changed, from, ...(note ? { note } : {}) });
  }

  /** Walks one v2 object with a mapping table. @param {*} obj @param {Table} table @param {string} prefix */
  function walk(obj, table, prefix) {
    for (const [key, v] of Object.entries(obj)) {
      const from = at(prefix, key);
      const entry = table[key];
      if (entry === undefined) { unmapped(from, v, 'v2 does not read this key and no v3 rule matches it'); continue; }
      if (typeof entry === 'string' || Array.isArray(entry)) { for (const r of [entry].flat()) put(r, v, { from }); continue; }
      if ('special' in entry) continue;
      if ('dead' in entry) { unmapped(from, v, entry.dead); continue; }
      if ('skip' in entry) { out.skipped.push({ key: from, reason: entry.skip }); continue; }
      if ('secret' in entry) { if (v !== '' && v != null) secret(entry.secret, `config.json ${from}`, entry.name, { file: 'config.json', path: from.split('.') }); continue; }
      if ('nested' in entry) {
        if (isObject(v)) walk(v, entry.nested, from);
        else unmapped(from, v, 'v2 expects an object here; ignored by v2');
        continue;
      }
      const value = entry.convert ? entry.convert(v) : v;
      for (const r of [entry.rules].flat()) put(r, value, { from, note: entry.note });
    }
  }

  // ------------------------------------------------------------ config.json
  const cfgFile = readJson(path.join(dir, 'config.json'));
  if (!cfgFile || cfgFile.problem || !isObject(cfgFile.data)) throw new Error(`config.json in ${dir} ${cfgFile?.problem ?? 'is not a JSON object'}`);
  const cfg = cfgFile.data;
  walk(cfg, TOP, '');

  // Values whose v2 default follows another setting: carry the derived value
  // whenever the setting it follows was changed, so v3's default can't differ
  // (or, for a constant, so the import says it now differs).
  const derive = (/** @type {string} */ rule, /** @type {string} */ base, /** @type {number} */ value, /** @type {string} */ note) =>
    put(rule, value, { from: base, note });
  /** A rule's default, or a constant's value. @param {string} ref @returns {*} */
  const defaultOf = (ref) => (isConstantRef(ref) ? constant(ref).value : registry.def(ref).default);
  const offset = (/** @type {string} */ a, /** @type {string} */ b) => defaultOf(a) - defaultOf(b);
  if (typeof cfg.port === 'number' && cfg.transfer?.port == null) {
    derive('transfer.TRANSFER_RELAY_PORT', 'port', cfg.port + offset('transfer.TRANSFER_RELAY_PORT', 'network.port'), 'v2 default relay port: the gateway port + 3');
  }
  if (typeof cfg.health?.probeTimeoutMs === 'number') {
    derive('health.HEALTH_PLACES_FIRST_LIST_WAIT_MS', 'health.probeTimeoutMs', cfg.health.probeTimeoutMs + offset('health.HEALTH_PLACES_FIRST_LIST_WAIT_MS', 'health.probeTimeoutMs'), 'v2 waits probeTimeoutMs + 1 s for the first place list');
  }
  if (typeof cfg.rojo?.pollMs === 'number' && cfg.rojo.idlePollMs == null) {
    derive('rojo.ROJO_IDLE_POLL_MS', 'rojo.pollMs', cfg.rojo.pollMs * (defaultOf('rojo.ROJO_IDLE_POLL_MS') / defaultOf('rojo.ROJO_POLL_MS')), 'v2 default idle poll: 5 x pollMs');
  }

  // Keys left out of config.json: v2 ran with its built-in value (V2_BUILT_IN).
  for (const [key, b] of Object.entries(V2_BUILT_IN)) {
    const given = key.split('.').reduce((/** @type {*} */ o, k) => (isObject(o) ? o[k] : undefined), cfg);
    if (given === undefined) put(b.rule, b.value, { from: `${key} (not set: v2's built-in default)`, note: `v2's built-in value, ${b.v2}; v3's default is neutral` });
  }

  // v2 screened only with Codex, so its engine is Codex (v3's default too),
  // and a fallback model it had (its config's, or the built-in one) was a
  // Codex model: the fallback engine is Codex whenever there was one.
  put('screening.engine', 'codex', { from: 'assets.review', note: 'v2 screens only with the Codex CLI' });
  const review = isObject(cfg.assets?.review) ? cfg.assets.review : {};
  const v2Fallback = 'fallbackModel' in review ? review.fallbackModel : V2_BUILT_IN['assets.review.fallbackModel'].value;
  if (typeof v2Fallback === 'string' && v2Fallback.trim()) {
    put('screening.fallbackEngine', 'codex', { from: 'assets.review.fallbackModel', note: 'v2 fell back to another Codex model' });
  }

  // v2 settings merged into one v3 rule or constant. Carried when nothing is
  // lost; a combination v3 can't hold goes to unmapped, saying what changes.
  // devices.tailscale + transfer.tailscale → devices.tailscalePublish (one
  // switch in v3). v2 published the device port unless either was false, the
  // relay unless transfer.tailscale was false; any false goes to unmapped.
  const PUBLISH = 'devices.tailscalePublish';
  const devTs = isObject(cfg.devices) && 'tailscale' in cfg.devices ? on(cfg.devices.tailscale) : null;
  const relayTs = isObject(cfg.transfer) && 'tailscale' in cfg.transfer ? on(cfg.transfer.tailscale) : null;
  if (devTs !== null || relayTs !== null) {
    const device = devTs !== false && relayTs !== false;
    const from = [devTs !== null && 'devices.tailscale', relayTs !== null && 'transfer.tailscale'].filter(Boolean).join(' + ');
    put(PUBLISH, device, { from, note: relayTs === false && devTs !== false ? 'v2 transfer.tailscale: false also stopped publishing the device port' : undefined });
  }
  // v2's two unscreened switches land on v3's per-type ones (uploads.autoUpload.<type>):
  // approveWithoutImages covered every request with no image; approveUnreviewable
  // (no image, audio or video: meshes, models, pass/product edits) only mattered
  // with it off. v2 always had both on (DEFAULT_AUTO_DECIDE: true,
  // lib/assets/service.js:34), so the narrow one is reported whether or not the
  // config names it. Every combination now carries exactly.
  const WIDE = 'assets.autoDecide.approveWithoutImages';
  const UNREVIEWABLE = 'assets.autoDecide.approveUnreviewable';
  const PLAYABLE_TYPES = ['uploads.autoUpload.audio']; // no video: videos are uploaded by hand (the user, 2026-12-06)
  const UNREVIEWABLE_TYPES = ['uploads.autoUpload.meshes', 'uploads.autoUpload.models', 'uploads.autoUpload.passEdits'];
  const autoDecide = isObject(cfg.assets?.autoDecide) ? cfg.assets.autoDecide : {};
  {
    const wideGiven = 'approveWithoutImages' in autoDecide;
    const wide = wideGiven ? autoDecide.approveWithoutImages !== false : true; // not-a-rule: v2's built-in value
    if (wideGiven) for (const rule of PLAYABLE_TYPES) put(rule, wide, { from: WIDE });
    const given = 'approveUnreviewable' in autoDecide;
    const narrow = given ? autoDecide.approveUnreviewable !== false : true; // not-a-rule: v2's built-in value
    const from = given ? UNREVIEWABLE : `${UNREVIEWABLE} (not set: v2's built-in default)`;
    const said = `v2 ${UNREVIEWABLE}${given ? '' : ' (not set: on)'}`;
    const note = wide ? `${said}; ${WIDE} is on and covers it`
      : narrow ? `${said}, ${WIDE} off: these still go up on their own, audio and video wait`
        : `${said}: both off, so these wait for you as in v2`;
    for (const rule of UNREVIEWABLE_TYPES) put(rule, wide || narrow, { from: wide && wideGiven ? `${WIDE} + ${from}` : from, note });
  }

  // ------------------------------------------------------------ machines
  const backends =Array.isArray(cfg.backends) ? cfg.backends.filter(isObject) : [];
  if (cfg.backends !== undefined && !Array.isArray(cfg.backends)) unmapped('backends', undefined, 'not a list; v2 starts no machines from it');
  const names = new Set(backends.map((b) => String(b.name)));
  const remote = (/** @type {*} */ b) => b.remote === true || isSsh(b.command);
  /** Machines with v2's openPlace: false. @type {Set<string>} */
  const openPlaceOff = new Set();
  /** Machines with v2's autoPick: false. @type {Set<string>} */
  const autoPickOff = new Set();
  for (const b of backends) {
    const id = String(b.name);
    const from = (/** @type {string} */ k) => `backends[${id}].${k}`;
    /** @type {Record<string, string>} */
    const env = {};
    /** @type {string[]} */
    const secretEnv = [];
    for (const [k, v] of Object.entries(isObject(b.env) ? b.env : {})) {
      if (SECRET_KEY.test(k)) {
        secretEnv.push(k);
        if (v !== '' && v != null) secret(`Environment variable ${k} for machine '${id}'`, `config.json ${from('env')}.${k}`, `machines.${id}.env.${k}`, { file: 'config.json', path: ['backends', cfg.backends.indexOf(b), 'env', k] });
      } else env[k] = String(v);
    }
    if (secretEnv.length) unmapped(from('env'), Object.fromEntries(secretEnv.map((k) => [k, b.env[k]])), 'secret-looking environment values go to the secret store; v3 does not pass them to a machine yet, so set them again on that machine');
    out.machines.push({
      id, label: String(b.label || ''), enabled: b.enabled !== false,
      ...(b.os === 'windows' || b.os === 'mac' ? { os: b.os } : {}),
      transport: { kind: isSsh(b.command) ? 'ssh' : 'local', command: String(b.command || ''), args: Array.isArray(b.args) ? b.args.map(String) : [], env },
      ...(secretEnv.length ? { secretEnv } : {}),
    });
    const m = { scope: /** @type {const} */ ('machine'), target: id };
    if (!new RegExp(MACHINES_NAME_PATTERN).test(id)) {
      unmapped(from('name'), id, 'machine name breaks the allowed-name pattern; v3 will refuse it until renamed');
    }
    if (b.label) put('machines.label', String(b.label), { ...m, from: from('label') });
    if ('enabled' in b) put('machines.enabled', b.enabled !== false, { ...m, from: from('enabled') });
    // autoPick: false = "Playtests here" off (playtests.autoPick merged into playtests.allowed 2026-12-04), below with playtestMachine.
    if (b.autoPick === false) autoPickOff.add(id);
    // openPlace: false becomes the machine's tool switches (machines.allowOpenPlace retired 2026-12-04), below with disabledTools.
    if (b.openPlace === false) openPlaceOff.add(id);
    if ('remote' in b) {
      const value = b.remote === true && !isSsh(b.command) ? 'remote' : 'auto';
      put('machines.MACHINES_REMOTE', value, { ...m, from: from('remote'), note: value === 'auto' ? (isSsh(b.command) ? 'ssh command: auto already means remote' : 'v2 only reads remote: true') : undefined });
    }
    if ('os' in b) {
      const ok = b.os === 'windows' || b.os === 'mac';
      put('machines.os', ok ? b.os : 'auto', { ...m, from: from('os'), note: ok ? undefined : 'v2 ignores values other than windows/mac' });
    }
    if ('maxTestCopies' in b) {
      const n = Number(b.maxTestCopies); // lib/test-copies.js testCopyLimit: a positive whole number, else no limit
      const limit = b.maxTestCopies != null && b.maxTestCopies !== '' && Number.isInteger(n) && n > 0 ? n : null;
      // v3 always caps a machine's test copies ("Test copies at once", one cap for agents' and run_playtest's since 2026-12-07).
      if (limit === null) unmapped(from('maxTestCopies'), b.maxTestCopies, 'v2 reads this as no limit; v3 always caps a machine\'s test copies (Test copies at once, its default)');
      else put('testCopies.maxPerMachine', limit, { ...m, from: from('maxTestCopies') });
    }
    if ('relayForward' in b) {
      if (b.relayForward === false) put('transfer.TRANSFER_FORWARD_ENABLED', false, { ...m, from: from('relayForward') });
      else if (b.relayForward === true) unmapped(from('relayForward'), true, 'v2 treats the relay port as forwarded some other way (no ssh forward, uses 127.0.0.1); v3 has no rule for that yet');
    }
    if (b.transferUrl) put('transfer.TRANSFER_MACHINE_URL', String(b.transferUrl), { ...m, from: from('transferUrl') });
    for (const [k, v] of Object.entries(b)) if (!BACKEND_KEYS.has(k)) unmapped(from(k), v, 'v2 does not read this machine key and no v3 rule matches it');
  }
  const enabledLocal = backends.filter((b) => b.enabled !== false && !remote(b)).map((b) => String(b.name));

  if (cfg.hub !== undefined && cfg.hub !== null) {
    const hub = String(cfg.hub);
    const note = !names.has(hub) ? `names no machine; v2 uses the first local machine (${enabledLocal[0] ?? 'none'})`
      : !enabledLocal.includes(hub) ? `is remote or turned off; v2 uses the first local machine (${enabledLocal[0] ?? 'none'})` : undefined;
    put('machines.hub', hub, { from: 'hub', note });
  }
  // v2's one playtest machine becomes "Allow playtests" on that machine. v2 plays
  // on the hub with playtestMachine unset, unknown, off or the hub; v3 then plays
  // nowhere until a machine has "Playtests here" on (PLAYTESTS_NONE_ALLOWED_TEXT, the user 2026-12-07).
  // autoPick: false merges into it (the user, 2026-12-04): that machine's "Playtests here" is off.
  const v2Hub = enabledLocal.find((n) => n === String(cfg.hub)) ?? enabledLocal[0];
  let allowedOne = false;
  if (cfg.playtestMachine !== undefined && cfg.playtestMachine !== null && cfg.playtestMachine !== '') {
    const pm = String(cfg.playtestMachine);
    const m = { scope: /** @type {const} */ ('machine'), target: pm, from: 'playtestMachine' };
    if (!names.has(pm)) unmapped('playtestMachine', pm, 'names no machine; v2 then playtests on the hub, v3 nowhere until a machine has Playtests here on');
    else if (pm === v2Hub) put('playtests.allowed', false, { ...m, note: 'the hub: v2 then plays there and lets agents name any machine; v3 plays nowhere until a machine has Playtests here on (turn it on for the hub to play there)' });
    else if (autoPickOff.has(pm)) {
      put('playtests.allowed', false, { ...m, from: `playtestMachine + backends[${pm}].autoPick`, note: 'autoPick: false: "Playtests here" is off there (autoPick merged into it); v3 then plays nowhere until a machine has it on' });
    } else {
      allowedOne = true;
      const off = backends.find((b) => String(b.name) === pm)?.enabled === false;
      put('playtests.allowed', true, { ...m, note: off ? 'that machine is turned off, so v2 playtests on the hub until it is turned on; v3 plays nowhere until then' : undefined });
    }
  }
  for (const id of autoPickOff) {
    if (id === String(cfg.playtestMachine ?? '')) continue;
    if (!allowedOne && id === v2Hub) {
      unmapped(`backends[${id}].autoPick`, false, 'v3 merged autoPick into "Playtests here"; with it off on every machine nothing plays, so turn it on for the machine that should take playtests');
    } else {
      put('playtests.allowed', false, { scope: 'machine', target: id, from: `backends[${id}].autoPick`, note: 'autoPick: false: "Playtests here" is off there (autoPick merged into it)' });
    }
  }

  // ------------------------------------------------------- disabled tools
  // v2 keeps one list: "tool" (off everywhere) and "machine:tool" (off on one
  // machine). start_stop_play there is agent Play (server.js:2353), and the
  // shadowed tools (assets.shadowedBackendTools) are their own rule.
  const disabled = Array.isArray(cfg.disabledTools) ? cfg.disabledTools.map(String) : [];
  if (cfg.disabledTools !== undefined && !Array.isArray(cfg.disabledTools)) unmapped('disabledTools', cfg.disabledTools, 'not a list; v2 would fail on it');
  const globalOff = new Set(disabled.filter((e) => !e.includes(':')));
  /** @type {Map<string, Set<string>>} */
  const machineOff = new Map();
  for (const e of disabled.filter((x) => x.includes(':'))) {
    const i = e.indexOf(':');
    const machine = e.slice(0, i);
    const tool = e.slice(i + 1);
    if (!names.has(machine)) { unmapped(`disabledTools[${e}]`, e, `names machine '${machine}', which is not in backends; v2 ignores it`); continue; }
    if (!machineOff.has(machine)) machineOff.set(machine, new Set());
    machineOff.get(machine)?.add(tool);
  }
  // Shadowed tools: a missing list means v2 turns them off everywhere on its next start (server.js:791-796).
  const recorded = Array.isArray(cfg.assets?.shadowedBackendTools);
  const shadowList = recorded ? cfg.assets.shadowedBackendTools.map(String) : constant('tools.TOOLS_SHADOWED').value;
  const shadowed = [];
  for (const tool of shadowList) {
    const everywhere = !recorded || globalOff.has(tool) || (backends.length > 0 && backends.every((b) => machineOff.get(String(b.name))?.has(tool)));
    if (!everywhere) continue; // turned back on somewhere: any per-machine "off" stays an ordinary disabled tool
    shadowed.push(tool);
    globalOff.delete(tool);
    for (const set of machineOff.values()) set.delete(tool);
  }
  put('tools.TOOLS_SHADOWED', shadowed, { from: 'assets.shadowedBackendTools + disabledTools', note: !recorded ? 'not recorded yet: v2 turns these off everywhere on its next start' : shadowed.length === shadowList.length ? undefined : 'turned back on on some machine in v2' });
  // start_stop_play stays a tool switch, as in v2 (v3's own rule for it, playtests.agentPlay, was retired 2026-12-04).
  const globalList = [...globalOff].sort();
  // TOOLS_OFF_BY_DEFAULT: Studio's generate tools and subagent stay off, as v3 starts them (the user, 2026-12-06).
  put('tools.disabled', [...new Set([...globalList, ...TOOLS_OFF_BY_DEFAULT])].sort(), { from: 'disabledTools' });
  // openPlace: false = open_place and open_test_copy off on that machine (TOOLS_MACHINE_ARGUMENT).
  for (const machine of openPlaceOff) {
    if (!machineOff.has(machine)) machineOff.set(machine, new Set());
    for (const tool of TOOLS_MACHINE_ARGUMENT) machineOff.get(machine)?.add(tool);
  }
  for (const [machine, set] of machineOff) {
    if (!set.size) continue;
    // A tool off globally is off on every machine (router.toolsOff adds the global list); the machine value holds both lists as v2 showed them.
    const opened = openPlaceOff.has(machine);
    put('tools.disabled', [...new Set([...globalList, ...set])].sort(), {
      scope: 'machine', target: machine, from: `disabledTools[${machine}:*]${opened ? ` + backends[${machine}].openPlace` : ''}`,
      note: `includes the tools turned off everywhere${opened ? '; openPlace: false turns open_place and open_test_copy off here' : ''}`,
    });
  }

  // ------------------------------------------------------------ devices.json
  const devFile = readJson(path.join(dir, 'devices.json'));
  if (devFile?.problem) unmapped('devices.json', undefined, devFile.problem);
  const dev = isObject(devFile?.data) ? devFile?.data : {};
  // devices.json's allowLan wins over config.json's devices.allowLan (lib/devices.js:104-105).
  const lanFrom = 'allowLan' in dev ? 'devices.json allowLan' : cfg.devices && 'allowLan' in cfg.devices ? 'devices.allowLan' : null;
  if (lanFrom) {
    const lan = Boolean('allowLan' in dev ? dev.allowLan : cfg.devices.allowLan);
    put('devices.allowLan', lan, { from: lanFrom });
  }
  const thisPcName = backends.find((b) => !remote(b))?.name;
  for (const [k, v] of Object.entries(dev)) if (k !== 'allowLan' && k !== 'devices') unmapped(`devices.json ${k}`, v, 'v2 does not read this key and no v3 rule matches it');
  for (const [name, rec] of Object.entries(isObject(dev.devices) ? dev.devices : {})) {
    if (!isObject(rec)) { unmapped(`devices.json devices.${name}`, rec, 'not a device record'); continue; }
    const tokens = Array.isArray(rec.tokens) ? rec.tokens.length : 0;
    if (tokens) secret(`Device pairing token hashes for '${name}' (${tokens})`, `devices.json devices.${name}.tokens`, `${DEVICES_TOKEN_SECRET_PREFIX}${name}.`, { file: 'devices.json', path: ['devices', name, 'tokens'], kind: 'deviceTokenHashes' });
    // v3 has no per-device switch or hand-added routes: a device is a machine, reached through its own app's link.
    if (rec.enabled === false) unmapped(`devices.json devices.${name}.enabled`, false, "v3 has no switch for a paired device's link; turn the machine off, or unpair it, in v3");
    if (Array.isArray(rec.manualRoutes) && rec.manualRoutes.length) unmapped(`devices.json devices.${name}.manualRoutes`, rec.manualRoutes, 'v3 has no hand-added routes; the app dials the tailnet, then the LAN (DEVICES_HUB_URL_PREFER)');
    // Devices paired before canApprove existed keep approving (lib/devices.js:116-122).
    const canApprove = typeof rec.canApprove === 'boolean' ? rec.canApprove : tokens > 0;
    // The hub's own PC (the first local machine) always approves from its own window, so its flag is moot (lib/devices.js:210, 264).
    const thisPc = name === thisPcName;
    if (!thisPc) {
      const notes = [typeof rec.canApprove === 'boolean' ? '' : 'not saved yet: v2 lets a device paired before the switch existed approve', names.has(name) ? '' : `no machine is named '${name}'`].filter(Boolean);
      put('devices.canApprove', canApprove, { scope: 'machine', target: name, from: `devices.json devices.${name}.canApprove`, note: notes.join('; ') || undefined });
    }
    out.records.devices.push({
      name, enabled: rec.enabled !== false, canApprove: thisPc ? 'always (the hub PC)' : canApprove, manualRoutes: Array.isArray(rec.manualRoutes) ? rec.manualRoutes.map(String) : [],
      tokenCount: tokens, pairedAt: rec.pairedAt ?? null, lastSeen: rec.lastSeen ?? null,
    });
    for (const [k, v] of Object.entries(rec)) {
      if (!['enabled', 'manualRoutes', 'tokens', 'canApprove', 'pairedAt', 'lastSeen'].includes(k)) unmapped(`devices.json devices.${name}.${k}`, v, 'v2 does not read this device key');
    }
  }

  // ------------------------------------------------------------ accounts.json
  const accFile = readJson(path.join(dir, 'accounts.json'));
  if (accFile?.problem) unmapped('accounts.json', undefined, accFile.problem);
  const acc = isObject(accFile?.data) ? accFile?.data : {};
  const accounts = Array.isArray(acc.accounts) ? acc.accounts.filter(isObject) : [];
  const SEALED = '(sealed by Windows for this user)';
  for (const [i, a] of accounts.entries()) {
    const label = String(a.label || a.identity?.displayName || a.identity?.name || `account ${i + 1}`);
    const where = `accounts.json accounts[${i}]`;
    const id = typeof a.id === 'string' && a.id ? a.id : V2_IDS.account(i);
    const at = (/** @type {(string|number)[]} */ ...p) => ({ file: 'accounts.json', path: ['accounts', acc.accounts.indexOf(a), ...p] });
    const keys = (Array.isArray(a.keys) ? a.keys.filter(isObject) : []).map((k, j) => {
      const has = Boolean(k.value || k.sealedValue);
      const keyId = typeof k.id === 'string' && k.id ? k.id : V2_IDS.key(j);
      const field = k.sealedValue ? 'sealedValue' : 'value';
      if (has) secret(`Open Cloud key '${k.label || `key ${j + 1}`}' (${(k.uses || []).join(', ') || 'no uses'}) of account '${label}'`, `${where}.keys[${j}].${field}${k.sealedValue ? ` ${SEALED}` : ''}`, secretName.key(id, keyId), { ...at('keys', a.keys.indexOf(k), field), ...(k.sealedValue ? { sealed: true } : {}) });
      for (const kk of Object.keys(k)) if (!['id', 'label', 'value', 'sealedValue', 'uses'].includes(kk)) unmapped(`${where}.keys[${j}].${kk}`, k[kk], 'v2 does not read this key field');
      return { id: keyId, label: String(k.label || ''), uses: Array.isArray(k.uses) ? k.uses.map(String) : [], hasValue: has };
    });
    if (a.apiKey) secret(`Open Cloud key (legacy, unscoped) of account '${label}'`, `${where}.apiKey`, secretName.key(id, V2_IDS.legacyKey), at('apiKey'));
    const hasCookie = Boolean(a.cookie || a.sealedCookie);
    if (hasCookie) secret(`.ROBLOSECURITY cookie of account '${label}'`, `${where}${a.sealedCookie ? `.sealedCookie ${SEALED}` : '.cookie'}`, secretName.cookie(id), { ...at(a.sealedCookie ? 'sealedCookie' : 'cookie'), ...(a.sealedCookie ? { sealed: true } : {}) });
    const identity = isObject(a.identity) ? { id: a.identity.id ?? null, name: a.identity.name ?? null, displayName: a.identity.displayName ?? null } : null;
    out.records.accounts.push({
      id, label, userId: String(a.userId || a.identity?.id || ''), identity, active: a.id === acc.activeId || (!accounts.some((x) => x.id === acc.activeId) && i === 0),
      keys, hasLegacyKey: Boolean(a.apiKey), hasCookie, cookieValid: a.cookieValid ?? null, cookieCheckedAt: a.cookieCheckedAt ?? null, createdAt: a.createdAt ?? null,
    });
    const known = ['id', 'label', 'userId', 'identity', 'keys', 'apiKey', 'cookie', 'sealedCookie', 'createdAt', 'cookieValid', 'cookieCheckedAt'];
    for (const [k, v] of Object.entries(a)) if (!known.includes(k)) unmapped(`${where}.${k}`, v, 'v2 does not read this account field');
  }
  // sealedWith names how v2 sealed the values (lib/secret-protector.js SEALED_WITH), not a secret: the unsealer reads the values.
  for (const [k, v] of Object.entries(acc)) if (!['accounts', 'activeId', 'sealedWith'].includes(k)) unmapped(`accounts.json ${k}`, v, 'v2 does not read this key');

  // ------------------------------------------------------------ sign-in.json
  const signFile = readJson(path.join(dir, 'sign-in.json'));
  if (signFile?.problem) unmapped('sign-in.json', undefined, signFile.problem);
  const sign = isObject(signFile?.data) ? signFile?.data : {};
  for (const [machine, s] of Object.entries(isObject(sign.machines) ? sign.machines : {})) {
    // Loaded as never checked: a signed-out machine stays refused until a check says otherwise (lib/studio-signin.js:101-108).
    if (isObject(s) && ['signed_in', 'signed_out'].includes(s.state)) out.records.signIn.push({ machine, state: s.state, since: s.since ?? null, at: s.at ?? null, log: s.log ?? null, place: s.place ?? null, label: s.label ?? null });
    else unmapped(`sign-in.json machines.${machine}`, s, 'not a signed_in/signed_out state; v2 ignores it');
  }
  for (const [k, v] of Object.entries(sign)) if (k !== 'machines') unmapped(`sign-in.json ${k}`, v, 'v2 does not read this key');

  // ------------------------------------------------------------ other files
  // ------------------------------------------------------------ data files
  for (const [file, d] of Object.entries(DATA_FILES)) {
    const f = readJson(path.join(dir, file));
    if (!f) continue;
    if (f.problem) { unmapped(file, undefined, `${f.problem}; not carried`); continue; }
    const note = file === 'requests.json' ? requestsNote(f.data) : undefined;
    out.files.push({ file, to: d.to, what: d.what, count: d.count(f.data), ...(note ? { note } : {}) });
  }

  // ------------------------------------------------------------ other files
  const read = new Set(['config.json', 'devices.json', 'accounts.json', 'sign-in.json', ...Object.keys(DATA_FILES)]);
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!e.isFile() || read.has(e.name)) continue;
    if (KNOWN_FILES[e.name]) out.notRead.push({ file: e.name, reason: KNOWN_FILES[e.name] });
    else if (/^config\.json\.bak/.test(e.name) || /\.bak(-|$)/.test(e.name)) out.notRead.push({ file: e.name, reason: 'a hand-made backup; not read' });
    else if (/\.json$/i.test(e.name)) out.notRead.push({ file: e.name, reason: 'not a v2 settings file; not read' });
  }

  // The plan must load into a registry exactly as rules.json would.
  new Registry(registry.list()).useValues(out.values);
  return out;
}

/** What becomes of v2's upload requests that were not finished. @param {*} data */
function requestsNote(data) {
  const open = (Array.isArray(data?.items) ? data.items : []).filter((r) => ['pending', 'approved', 'running'].includes(r?.state)).length;
  const media = 'their media stays in the v2 folder (snapshots), which the cards read';
  return open ? `${open} not finished in v2: carried as expired (v3 cannot run v2's uploads); ${media}` : media;
}

export const TABLES = { TOP, OPEN_PLACE, PLAYTEST, SIGN_IN, HEALTH, TEST_COPIES, SCRIPTED, ROJO, UPDATES, DEVICES_BLOCK, DOORWAY, TRANSFER, INSERT, ASSETS };
