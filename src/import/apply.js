// @ts-check
// Writes a v2 import (importV2's result) into v3's data folder: the rule
// values (rules.json through the RuleStore, each change attributed
// DATA_V2_IMPORT_BY), the machines (DATA_MACHINES_FILE), the secrets (v3's
// secret store), the upload accounts, the sign-in states, the Rojo projects,
// and the upload requests and ledger, each in v3's shape. Then a readable
// report (DATA_V2_IMPORT_REPORT_FILE: every value, name, v2 value, v3 value;
// secret names only) and a record (DATA_V2_IMPORT_RECORD_FILE).
//
// It only ever fills in what v3 does not have yet: a rule value, machine,
// secret, account or file already in v3 is kept, and the report says so. So
// a second run changes nothing and says so (nothing is written, not even the
// report), except to carry a secret that was waiting (an Open Cloud key that
// needs the desktop app to unseal it).
//
// v2's data folder is only read. Before anything is written, v3's data
// folder is copied to a sibling backup (DATA_V2_IMPORT_BACKUP_SUFFIX) when it
// holds anything. Secret values are read from the v2 folder at the moment
// they are stored and never appear in the result, the report or an error.
import fs from 'node:fs';
import path from 'node:path';
import { RuleStore } from '../rules/store.js';
import { createRegistry } from '../rules/catalog/index.js';
import { constant, isConstantRef } from '../constants/index.js';
import {
  DATA_MACHINES_FILE, DATA_V2_IMPORT_BACKUP_SUFFIX, DATA_V2_IMPORT_BY, DATA_V2_IMPORT_RECORD_FILE, DATA_V2_IMPORT_REPORT_FILE, DATA_V2_IMPORT_UNFINISHED_TEXT,
} from '../constants/data.js';
import { SecretsUnavailable } from '../secrets/errors.js';
import { DATA_FILES, V2_IDS } from './v2.js';

/**
 * @typedef {import('./v2.js').ImportResult} ImportResult
 * @typedef {import('../secrets/index.js').SecretStore} SecretStore
 * @typedef {'carried'|'already'|'kept'|'waiting'|'skipped'|'default'|'fixed'|'merged'} Status
 *   carried: written now; already: v3 had the same; kept: v3 had something else and keeps it;
 *   waiting: a secret that could not be carried here (a later run carries it); skipped: can never be carried (the reason says why);
 *   default/fixed: v2's value is v3's default or constant, nothing to write; merged: a v2 setting folded into another one
 * @typedef {{name: string, where: string, v2: *, v3: *, status: Status, note?: string}} SettingLine
 * @typedef {{name: string, what: string, source: string, status: Status, why?: string, count?: number}} SecretLine  names only, never values
 * @typedef {{name: string, status: Status, detail?: string}} ItemLine
 * @typedef {object} ApplyOutcome
 * @property {boolean} changed          whether anything was written
 * @property {string} from              the v2 folder (read only)
 * @property {string} to                v3's data folder
 * @property {string|null} backup       the backup folder, or null (nothing to back up, or nothing written)
 * @property {string[]} [backupSkipped] files the backup left out because the running app held them open
 * @property {SettingLine[]} settings   every v2 setting: name, v2 value, v3 value
 * @property {ItemLine[]} machines
 * @property {SecretLine[]} secrets
 * @property {ItemLine[]} accounts
 * @property {ItemLine[]} files         sign-in states, Rojo projects, upload requests, the ledger
 * @property {{key: string, value?: *, reason: string}[]} unmapped
 * @property {{key: string, reason: string}[]} skipped  left behind on purpose (the user's decisions)
 * @property {Record<string, number>} counts
 * @property {string[]} waiting         secret names still waiting
 * @property {string[]} reenter         what the user must re-enter by hand if a waiting upload key or cookie never arrives (each secret's description, no value)
 * @property {string|null} reportFile
 * @property {{type: string, message: string, [k: string]: *}} activity  the one Activity entry ("Migrated from v2: ...")
 * @property {string} summary           one line, for a CLI or a log
 */

const isObject = (/** @type {*} */ v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const same = (/** @type {*} */ a, /** @type {*} */ b) => JSON.stringify(a) === JSON.stringify(b);
const SHA256_HEX = /^[0-9a-f]{64}$/i; // not-a-rule: a SHA-256 hex digest
const UPLOADS = 'uploads'; // v3 keeps upload data in <data>/uploads (features/uploads/service.js)
const SIGN_IN_FILE = 'sign-in.json'; // features/signIn/index.js
const ACCOUNTS_FILE = path.join(UPLOADS, 'accounts.json'); // features/uploads/accounts.js
const UNFINISHED = new Set(['pending', 'approved', 'running']);

/** @param {string} file @returns {*} null when absent or unreadable */
function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

/** Writes JSON whole or not at all. @param {string} file @param {*} data */
function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

/** A value at a path in parsed JSON, or undefined. @param {*} data @param {(string|number)[]} at */
const pick = (data, at) => at.reduce((/** @type {*} */ o, k) => (o != null && typeof o === 'object' ? o[k] : undefined), data);

/** An ISO time or a number as ms, else null (v3's sign-in file keeps ms). @param {*} v */
function toMs(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const t = Date.parse(String(v ?? ''));
  return Number.isFinite(t) ? t : null;
}

/** For the report: strings quoted, everything else as JSON. @param {*} v */
const show = (v) => (v === undefined ? '(unset)' : typeof v === 'string' ? `"${v}"` : JSON.stringify(v));

/** Whether a folder exists and holds anything. @param {string} dir */
const hasContents = (dir) => fs.existsSync(dir) && fs.readdirSync(dir).length > 0;

// Electron's own lock on its data folder (userData), held open while the app runs.
const APP_LOCK_FILES = new Set(['lockfile']);
// Errors that mean "another process holds this file" on Windows and elsewhere.
const IN_USE = new Set(['EBUSY', 'EACCES', 'EPERM']);

/**
 * Copies v3's data folder to its backup, file by file. At the app's first start the folder is Electron's userData,
 * so it holds files the running app keeps locked (its lockfile, caches). Those are skipped and named, never
 * fatal: a backup that throws would stop the whole import (it did at the first cut-over attempt).
 * @param {string} from @param {string} to
 * @returns {string[]} the paths skipped, relative to from
 */
export function backupFolder(from, to) {
  /** @type {string[]} */
  const skipped = [];
  /** @param {string} rel */
  const walk = (rel) => {
    const src = path.join(from, rel);
    fs.mkdirSync(path.join(to, rel), { recursive: true });
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
      const r = path.join(rel, entry.name);
      if (APP_LOCK_FILES.has(entry.name)) { skipped.push(r); continue; }
      if (entry.isDirectory()) { walk(r); continue; }
      try { fs.copyFileSync(path.join(from, r), path.join(to, r), fs.constants.COPYFILE_EXCL); }
      catch (e) { if (IN_USE.has(/** @type {*} */ (e).code)) skipped.push(r); else throw e; }
    }
  };
  walk('');
  return skipped;
}

/**
 * Carries a v2 import into v3's data folder. Only fills in what v3 lacks (see the file comment).
 * @param {ImportResult} result  importV2's result
 * @param {object} o
 * @param {string} o.dataDir          v3's data folder
 * @param {SecretStore} o.secrets     v3's secret store (the OS keychain in the app; tests pass a MemorySecretStore)
 * @param {RuleStore} [o.store]       v3's rule store; default: one on dataDir
 * @param {import('../rules/registry.js').Registry} [o.registry]  for a store made here; default: the full catalog
 * @param {(sealed: string) => string|Promise<string>} [o.unseal]  opens a value v2 sealed (accounts.json sealedValue/sealedCookie):
 *   only the desktop app can (unseal.js); without it those secrets wait, and a later run carries them
 * @param {() => number} [o.now]
 * @returns {Promise<ApplyOutcome>}
 */
export async function applyImport(result, { dataDir, secrets, store, registry, unseal, now = Date.now }) {
  const from = path.resolve(result.from);
  const to = path.resolve(dataDir);
  if (from === to) throw new Error(`v3's data folder is v2's (${from}); give v3 its own folder. v2's folder is never written to.`);
  if (fs.existsSync(path.join(to, 'config.json'))) throw new Error(`${to} holds a config.json, so it looks like a v2 data folder; v3 never writes to one.`);
  const iso = () => new Date(now()).toISOString();
  const v2 = (/** @type {string} */ file) => readJson(path.join(from, file));

  /** Writes, run in order after the backup. @type {(() => void|Promise<void>)[]} */
  const writes = [];

  // ------------------------------------------------------------ rules
  const rules = store ?? new RuleStore(to, registry ?? createRegistry());
  const reg = rules.registry;
  /** @type {Map<string, Status>} 'scope|target|rule' → what happens to a carried value */
  const ruleStatus = new Map();
  /** @type {Map<string, *>} the value v3 keeps where it differs */
  const keptValue = new Map();
  const stored = (/** @type {string} */ rule, /** @type {string|undefined} */ target) =>
    (target ? rules.data.values.machines?.[target] : rules.data.values.global)?.[rule];
  /** @param {string} rule @param {*} value @param {string} [target] */
  function planRule(rule, value, target) {
    const k = `${target ?? ''}|${rule}`;
    const current = stored(rule, target);
    if (current === undefined) {
      ruleStatus.set(k, 'carried');
      writes.push(() => { rules.set({ rule, value, by: DATA_V2_IMPORT_BY, unlock: true, ...(target ? { scope: 'machine', target } : {}) }); });
    } else if (same(current, value)) ruleStatus.set(k, 'already');
    else { ruleStatus.set(k, 'kept'); keptValue.set(k, current); }
  }
  for (const [rule, value] of Object.entries(result.values.global)) planRule(rule, value);
  for (const [machine, map] of Object.entries(result.values.machines)) for (const [rule, value] of Object.entries(map)) planRule(rule, value, machine);

  // ------------------------------------------------------------ machines
  const machinesFile = path.join(to, DATA_MACHINES_FILE);
  const savedMachines = readJson(machinesFile);
  const savedList = Array.isArray(savedMachines) ? savedMachines : Array.isArray(savedMachines?.machines) ? savedMachines.machines : [];
  const haveMachine = new Set(savedList.map((/** @type {*} */ m) => m?.id));
  /** @type {ItemLine[]} */
  const machineLines = [];
  const newMachines = [];
  for (const m of result.machines) {
    if (haveMachine.has(m.id)) { machineLines.push({ name: m.id, status: 'already' }); continue; }
    newMachines.push({ id: m.id, label: m.label, enabled: m.enabled, ...(m.os ? { os: m.os } : {}), transport: { kind: m.transport.kind, command: m.transport.command, args: m.transport.args, env: m.transport.env } });
    machineLines.push({ name: m.id, status: 'carried', detail: `${m.transport.kind}${m.enabled ? '' : ', turned off'}` });
  }
  if (newMachines.length) {
    writes.push(() => {
      // Keep the file's shape and anything else in it (machines/registry.js does the same).
      const data = readJson(machinesFile);
      if (Array.isArray(data)) writeJson(machinesFile, [...data, ...newMachines]);
      else writeJson(machinesFile, { ...(isObject(data) ? data : {}), machines: [...savedList, ...newMachines] });
    });
  }

  // ------------------------------------------------------------ secrets
  /** @type {SecretLine[]} */
  const secretLines = [];
  /** v2 files with secrets, read once. @type {Map<string, *>} */
  const secretFiles = new Map();
  const secretFile = (/** @type {string} */ file) => { if (!secretFiles.has(file)) secretFiles.set(file, v2(file)); return secretFiles.get(file); };
  /** Says why a secret store call failed, without the value. @param {*} e */
  const storeProblem = (e) => `the secret store is not available here (${e instanceof SecretsUnavailable ? 'run the import from the desktop app' : 'it refused'})`;
  // The OS keychain works only inside the desktop app (secrets/os.js): from plain node every secret waits, and nothing is attempted.
  const usable = /** @type {*} */ (secrets).kind !== 'osKeychain' || Boolean(/** @type {*} */ (secrets).safeStorage?.isEncryptionAvailable?.());
  const unusable = storeProblem(new SecretsUnavailable());
  for (const s of result.secrets) {
    const data = secretFile(s.ref.file);
    const raw = pick(data, s.ref.path);
    if (s.ref.kind === 'deviceTokenHashes') {
      // v2 and v3 keep the same SHA-256 of each device token; v3 keeps it as the secret's name (core/auth.js).
      const hashes = (Array.isArray(raw) ? raw : []).map((t) => String(t?.hash ?? '').toLowerCase());
      const good = hashes.filter((h) => SHA256_HEX.test(h));
      const machine = String(s.ref.path[1]); // ['devices', <machine>, 'tokens']
      const bad = hashes.length - good.length;
      /** @type {SecretLine} */
      const line = { name: `${s.name}*`, what: s.what, source: s.source, count: good.length, status: good.length ? 'already' : 'skipped', ...(bad ? { why: `${bad} not a SHA-256 hash; not carried` } : {}) };
      secretLines.push(line);
      const wait = (/** @type {string} */ why) => { line.status = 'waiting'; line.why = [why, line.why].filter(Boolean).join('; '); };
      /** @type {string[]} */
      const missing = [];
      try {
        for (const h of good) if (!(await secrets.has(`${s.name}${h}`))) missing.push(`${s.name}${h}`);
      } catch (e) { wait(storeProblem(e)); continue; }
      if (!missing.length) continue;
      if (!usable) { wait(unusable); continue; }
      line.status = 'carried';
      writes.push(async () => {
        try { for (const name of missing) await secrets.set(name, machine); } catch (e) { wait(storeProblem(e)); }
      });
      continue;
    }
    /** @type {SecretLine} */
    const line = { name: s.name, what: s.what, source: s.source, status: 'carried' };
    secretLines.push(line);
    try {
      if (await secrets.has(s.name)) { line.status = 'already'; continue; }
    } catch (e) { line.status = 'waiting'; line.why = storeProblem(e); continue; }
    if (typeof raw !== 'string' || !raw) { line.status = 'waiting'; line.why = 'not found in the v2 folder any more'; continue; }
    if (!usable) { line.status = 'waiting'; line.why = unusable; continue; }
    if (s.ref.sealed && !unseal) { line.status = 'waiting'; line.why = 'sealed by Windows for v2: only the desktop app can unseal it'; continue; }
    let value = raw;
    if (s.ref.sealed && unseal) {
      try { value = String(await unseal(raw)); } catch { line.status = 'waiting'; line.why = 'could not be unsealed here'; continue; }
      if (!value) { line.status = 'waiting'; line.why = 'unsealed to nothing'; continue; }
    }
    const kept = value;
    writes.push(async () => {
      try { await secrets.set(s.name, kept); } catch (e) { line.status = 'waiting'; line.why = storeProblem(e); }
    });
  }

  // ------------------------------------------------------------ accounts
  const accountsFile = path.join(to, ACCOUNTS_FILE);
  const savedAccounts = readJson(accountsFile);
  const haveAccount = new Set((Array.isArray(savedAccounts?.accounts) ? savedAccounts.accounts : []).map((/** @type {*} */ a) => a?.id));
  /** @type {ItemLine[]} */
  const accountLines = [];
  const newAccounts = [];
  let activeId = null;
  for (const a of /** @type {*[]} */ (result.records.accounts)) {
    if (a.active) activeId = a.id;
    if (haveAccount.has(a.id)) { accountLines.push({ name: a.label, status: 'already' }); continue; }
    const keys = a.keys.map((/** @type {*} */ k) => ({ id: k.id, label: k.label, uses: k.uses }));
    if (a.hasLegacyKey) keys.push({ id: V2_IDS.legacyKey, label: 'Legacy key (v2)', uses: [] });
    newAccounts.push({
      id: a.id, label: a.label, userId: a.userId, identity: a.identity, keys,
      createdAt: a.createdAt ?? iso(), cookieValid: a.cookieValid ?? null, cookieCheckedAt: a.cookieCheckedAt ?? null,
    });
    accountLines.push({ name: a.label, status: 'carried', detail: `${keys.length} key(s)${a.hasCookie ? ', a cookie' : ''}${a.active ? ', active' : ''}` });
  }
  if (newAccounts.length) {
    writes.push(() => {
      const data = readJson(accountsFile);
      const list = Array.isArray(data?.accounts) ? data.accounts : [];
      writeJson(accountsFile, { activeId: data?.activeId || activeId || newAccounts[0].id, accounts: [...list, ...newAccounts] });
    });
  }

  // ------------------------------------------------------------ files
  /** @type {ItemLine[]} */
  const fileLines = [];
  /** Plans one whole file: written only when v3 has none. @param {string} what @param {string} rel @param {() => *} make @param {string} [detail] */
  function planFile(what, rel, make, detail) {
    const file = path.join(to, rel);
    if (fs.existsSync(file)) { fileLines.push({ name: what, status: 'kept', detail: `v3 already has ${rel}` }); return; }
    fileLines.push({ name: what, status: 'carried', detail: detail ? `${detail} → ${rel}` : rel });
    writes.push(() => writeJson(file, make()));
  }
  const signIn = /** @type {*[]} */ (result.records.signIn);
  if (signIn.length) {
    planFile('Sign-in states', SIGN_IN_FILE, () => ({
      machines: Object.fromEntries(signIn.map((s) => [s.machine, { state: s.state, at: toMs(s.at), since: toMs(s.since), log: s.log ?? null, place: s.place ?? null, label: s.label || s.machine }])),
    }), signIn.map((s) => `${s.machine} ${s.state.replace('_', ' ')}`).join(', '));
  }
  for (const f of result.files) {
    const spec = DATA_FILES[f.file];
    if (!spec) continue;
    if (f.file === 'rojo-projects.json') {
      planFile(f.what, spec.to, () => {
        const data = v2(f.file);
        // v2's entries are v3's without a host (every v2 project runs on the hub).
        const keep = ['id', 'name', 'projectPath', 'port', 'desiredRunning', 'pid', 'startedAt'];
        return { projects: (Array.isArray(data?.projects) ? data.projects : []).filter(isObject).map((/** @type {*} */ p) => Object.fromEntries(keep.filter((k) => p[k] !== undefined).map((k) => [k, p[k]]))) };
      }, `${f.count}`);
    } else if (f.file === 'requests.json') {
      planFile(f.what, spec.to, () => {
        const data = v2(f.file);
        const items = (Array.isArray(data?.items) ? data.items : []).filter(isObject).map((/** @type {*} */ r) => (UNFINISHED.has(r.state)
          ? { ...r, state: 'expired', error: DATA_V2_IMPORT_UNFINISHED_TEXT, finishedAt: iso() }
          : r));
        return { nextId: Number(data?.nextId) || items.length + 1, items };
      }, `${f.count}${f.note ? `; ${f.note}` : ''}`);
    } else if (f.file === 'ledger.json') {
      planFile(f.what, spec.to, () => {
        const data = v2(f.file);
        return Object.fromEntries(Object.entries(isObject(data) ? data : {}).filter(([, e]) => isObject(e)));
      }, `${f.count}`);
    }
  }

  // ------------------------------------------------------------ the diff
  /** @type {SettingLine[]} */
  const settings = result.report.map((r) => {
    const where = r.scope === 'machine' ? `machine ${r.target}` : 'everywhere';
    const v2Value = 'v2' in r ? r.v2 : r.value;
    if (r.constant || (r.rule && isConstantRef(r.rule))) {
      const c = constant(/** @type {string} */ (r.constant ?? r.rule));
      return { name: r.title, where, v2: v2Value, v3: c.value, status: /** @type {Status} */ ('fixed'), note: r.note };
    }
    const rule = /** @type {string} */ (r.rule);
    if ('v2' in r) return { name: `v2 ${r.from}`, where, v2: r.v2, v3: r.value, status: /** @type {Status} */ ('merged'), ...(r.note ? { note: r.note } : {}) };
    const k = `${r.scope === 'machine' ? r.target : ''}|${rule}`;
    const status = ruleStatus.get(k) ?? 'default';
    const v3 = status === 'kept' ? keptValue.get(k) : status === 'default' ? reg.def(rule).default : r.value;
    return { name: `${r.title} (${rule})`, where, v2: v2Value, v3, status, ...(r.note ? { note: r.note } : {}) };
  });

  const waitingNow = () => secretLines.filter((s) => s.status === 'waiting').map((s) => s.name);
  const reenterNow = () => secretLines.filter((s) => s.status === 'waiting' && s.name.startsWith('uploads.account.')).map((s) => s.what);
  const counts = () => ({
    settings: settings.filter((s) => s.status === 'carried').length,
    settingsAlready: settings.filter((s) => s.status === 'already').length,
    settingsKept: settings.filter((s) => s.status === 'kept').length,
    machines: machineLines.length,
    secrets: secretLines.filter((s) => s.status === 'carried').length,
    secretsWaiting: waitingNow().length,
    accounts: accountLines.length,
    rojoProjects: result.files.find((f) => f.file === 'rojo-projects.json')?.count ?? 0,
    requests: result.files.find((f) => f.file === 'requests.json')?.count ?? 0,
    ledger: result.files.find((f) => f.file === 'ledger.json')?.count ?? 0,
    unmapped: result.unmapped.length,
  });

  /** @type {ApplyOutcome} */
  const outcome = {
    changed: writes.length > 0, from, to, backup: null,
    settings, machines: machineLines, secrets: secretLines, accounts: accountLines, files: fileLines, unmapped: result.unmapped, skipped: result.skipped ?? [],
    counts: counts(), waiting: waitingNow(), reenter: reenterNow(), reportFile: null,
    activity: { type: 'migration', message: '' }, summary: '',
  };

  if (!writes.length) {
    const waiting = outcome.waiting.length ? ` ${outcome.waiting.length} secret(s) still waiting: ${outcome.waiting.join(', ')}.` : '';
    outcome.summary = `Nothing to do: everything from v2 is already in v3.${waiting}`;
    outcome.activity = { type: 'migration', message: `${DATA_V2_IMPORT_BY}: nothing new to carry`, from };
    return outcome;
  }

  // ------------------------------------------------------------ write
  if (hasContents(to)) {
    const backup = `${to}${DATA_V2_IMPORT_BACKUP_SUFFIX}${iso().replace(/[:.]/g, '-')}`;
    const skipped = backupFolder(to, backup);
    outcome.backup = backup;
    if (skipped.length) outcome.backupSkipped = skipped;
  }
  fs.mkdirSync(to, { recursive: true });
  for (const w of writes) await w();

  outcome.counts = counts();
  outcome.waiting = waitingNow();
  outcome.reenter = reenterNow();
  // The carried lines are now in v3: show the values in force.
  const c = outcome.counts;
  const parts = [
    `${c.settings} setting(s)`, `${result.machines.length} machine(s)`,
    `${c.secrets} secret(s)${c.secretsWaiting ? ` (${c.secretsWaiting} waiting)` : ''}`,
    `${c.accounts} account(s)`, `${c.rojoProjects} Rojo project(s)`, `${c.requests} upload request(s)`,
  ];
  outcome.summary = `${DATA_V2_IMPORT_BY}: ${parts.join(', ')}.`;
  outcome.reportFile = path.join(to, DATA_V2_IMPORT_REPORT_FILE);
  outcome.activity = { type: 'migration', message: outcome.summary, from, report: outcome.reportFile, waiting: outcome.waiting };
  fs.writeFileSync(outcome.reportFile, reportText(outcome, iso()), 'utf8');
  const recordFile = path.join(to, DATA_V2_IMPORT_RECORD_FILE);
  const previous = readJson(recordFile);
  writeJson(recordFile, {
    at: iso(), from, backup: outcome.backup, counts: outcome.counts, waiting: outcome.waiting,
    runs: [...(Array.isArray(previous?.runs) ? previous.runs : []), { at: iso(), backup: outcome.backup, counts: outcome.counts }],
  });
  return outcome;
}

/**
 * The readable report: every value (name, v2 value, v3 value), secret names only.
 * @param {ApplyOutcome} o @param {string} at
 */
export function reportText(o, at) {
  const label = /** @type {Record<Status, string>} */ ({
    carried: 'carried', already: 'already in v3', kept: "kept v3's value", waiting: 'WAITING', skipped: 'not carried', default: 'same as the default', fixed: 'fixed in code', merged: 'merged',
  });
  const L = [];
  L.push(`${DATA_V2_IMPORT_BY}, ${at}`, `From (read only): ${o.from}`, `To: ${o.to}`, `Backup of v3's folder before: ${o.backup ?? 'none (it was empty)'}`, ...(o.backupSkipped?.length ? [`  not in the backup (held open by the running app): ${o.backupSkipped.join(', ')}`] : []), '');
  L.push(`Settings (${o.settings.length}): name [where]: v2 value -> v3 value`);
  for (const s of o.settings) L.push(`  ${s.name} [${s.where}]: ${show(s.v2)} -> ${show(s.v3)}  (${label[s.status]})${s.note ? `\n      ${s.note}` : ''}`);
  L.push('', `Machines (${o.machines.length})`);
  for (const m of o.machines) L.push(`  ${m.name}: ${label[m.status]}${m.detail ? ` (${m.detail})` : ''}`);
  L.push('', `Secrets (${o.secrets.length}), names only, never values`);
  for (const s of o.secrets) L.push(`  ${s.name}${s.count !== undefined ? ` (${s.count})` : ''}: ${label[s.status]}${s.why ? `: ${s.why}` : ''}\n      ${s.what}, from ${s.source}`);
  const keys = o.secrets.filter((s) => s.status === 'waiting' && s.name.startsWith('uploads.account.'));
  if (keys.length) L.push('', `CUT-OVER STEP: re-enter ${keys.length} upload key(s) in v3 (Settings, upload accounts; they show as not set):`, ...keys.map((s) => `  ${s.what}`));
  L.push('', `Upload accounts (${o.accounts.length})`);
  for (const a of o.accounts) L.push(`  ${a.name}: ${label[a.status]}${a.detail ? ` (${a.detail})` : ''}`);
  L.push('', 'Data');
  for (const f of o.files) L.push(`  ${f.name}: ${label[f.status]}${f.detail ? ` (${f.detail})` : ''}`);
  L.push('', `Skipped on purpose (${o.skipped.length})`);
  for (const k of o.skipped) L.push(`  ${k.key}: ${k.reason}`);
  L.push('', `Not carried (${o.unmapped.length})`);
  for (const u of o.unmapped) L.push(`  ${u.key}${u.value === undefined ? '' : ` = ${show(u.value)}`}: ${u.reason}`);
  return `${L.join('\n')}\n`;
}
