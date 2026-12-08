import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRegistry } from '../src/rules/catalog/index.js';
import { RuleStore } from '../src/rules/store.js';
import { importV2 } from '../src/import/v2.js';
import { applyImport } from '../src/import/apply.js';
import { migrateFromV2OnFirstRun, importState, defaultV2Folder } from '../src/import/firstRun.js';
import { LOCAL_STATE_FILE, safeStorageUnsealer, seedV2SafeStorageKey } from '../src/import/unseal.js';
import { MemorySecretStore, OsKeychainStore } from '../src/secrets/index.js';
import { AccountStore } from '../src/features/uploads/accounts.js';
import { createAuth } from '../src/core/auth.js';
import { loadMachines } from '../src/core/gateway.js';
import { Activity } from '../src/core/activity.js';
import { createFakeRunner } from '../src/machines/hosts/fakeRun.js';
import { DATA_MACHINES_FILE, DATA_V2_IMPORT_BY, DATA_V2_IMPORT_RECORD_FILE, DATA_V2_IMPORT_REPORT_FILE, DATA_V2_IMPORT_UNFINISHED_TEXT } from '../src/constants/data.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const MULTI = path.join(here, 'fixtures', 'v2-multi');
const CLI = path.join(here, '..', 'scripts', 'import-v2.mjs');
const sha256 = (v) => crypto.createHash('sha256').update(v).digest('hex');
const TOKENS = { win: 'win-device-token', agent: 'agent-device-token' };
/** Temp folders made here, removed when the file's tests end. */
const made = [];
const tempDir = (prefix) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); made.push(d); return d; };
test.after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

/** v2-multi in a temp folder, with real device token hashes so the tokens can be checked after the import. */
function v2Folder() {
  const dir = tempDir('v2-apply-from-');
  fs.cpSync(MULTI, dir, { recursive: true });
  const devices = JSON.parse(fs.readFileSync(path.join(dir, 'devices.json'), 'utf8'));
  for (const [name, token] of Object.entries(TOKENS)) devices.devices[name].tokens = [{ hash: sha256(token), label: name, at: '2026-10-29T00:00:00.000Z' }];
  fs.writeFileSync(path.join(dir, 'devices.json'), JSON.stringify(devices));
  return dir;
}
const v3Folder = () => path.join(tempDir('v2-apply-to-'), 'v3');
/** Every "FAKE-..." placeholder secret in a folder. */
const fakes = (dir) => [...new Set(fs.readdirSync(dir).filter((f) => f.endsWith('.json')).flatMap((f) => [...fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/FAKE-[A-Z0-9-]+/g)].map((m) => m[0])))];
/** A stand-in for opening v2's sealed values (the fixture's "sealed" value is plain text). */
const unseal = async (sealed) => `opened:${sealed}`;
const snapshot = (dir) => fs.readdirSync(dir).map((f) => `${f}:${fs.statSync(path.join(dir, f)).mtimeMs}:${fs.statSync(path.join(dir, f)).size}`).sort();
const read = (dir, file) => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
const run = (from) => importV2(from, createRegistry());

test('apply carries everything into an empty v3 folder, in v3 shapes, and never writes the v2 folder', async () => {
  const from = v2Folder();
  const to = v3Folder();
  const before = snapshot(from);
  const secrets = new MemorySecretStore();
  const result = run(from);
  const o = await applyImport(result, { dataDir: to, secrets, unseal });
  assert.equal(o.changed, true);
  assert.equal(o.backup, null, 'nothing to back up in an empty folder');
  assert.deepEqual(snapshot(from), before, 'v2 folder untouched');

  // Rules: every value, each change attributed to the import.
  const store = new RuleStore(to, createRegistry());
  assert.deepEqual(store.data.values.global, result.values.global);
  assert.deepEqual(store.data.values.machines, result.values.machines);
  const history = store.history();
  assert.equal(history.length, Object.keys(result.values.global).length + Object.values(result.values.machines).reduce((n, m) => n + Object.keys(m).length, 0));
  assert.ok(history.every((c) => c.by === DATA_V2_IMPORT_BY));
  assert.equal(history.find((c) => c.rule === 'machines.hub').unlocked, 'machines.MACHINES_HUB_LOCKED', 'the locked hub is set by the import, recorded as unlocked');

  // Machines: loadMachines' shape, no secret in env.
  const machines = loadMachines(path.join(to, DATA_MACHINES_FILE));
  assert.deepEqual(machines.map((m) => `${m.id}:${m.transport.kind}:${m.enabled}`), ['win:local:true', 'agent:ssh:true', 'igloo:ssh:true', 'spare:local:false']);
  assert.equal(machines.find((m) => m.id === 'igloo').transport.env.SSH_AUTH_TOKEN, undefined);
  assert.equal(machines.find((m) => m.id === 'spare').os, 'windows');

  // Secrets: the relay token, the env value, the device token hashes, the keys (the sealed one opened), the cookie.
  assert.equal(await secrets.get('transfer:relayToken'), 'FAKE-RELAY-TOKEN-1111');
  assert.equal(await secrets.get('machines.igloo.env.SSH_AUTH_TOKEN'), 'FAKE-ENV-SECRET-5555');
  assert.equal(await secrets.get('uploads.account.acc-1.key.k2'), 'opened:FAKE-SEALED-KEY-BBBB');
  assert.equal(await secrets.get('uploads.account.acc-1.cookie'), 'FAKE-ROBLOSECURITY-CCCC');
  const auth = createAuth({ secrets, adminToken: 'admin', machines: () => machines.map((m) => m.id) });
  assert.deepEqual(await auth.callerOf({ headers: { authorization: `Bearer ${TOKENS.agent}` } }), { device: 'agent' }, "v2's device token still signs that device in");
  assert.deepEqual(await auth.callerOf({ headers: { authorization: `Bearer ${TOKENS.win}` } }), { device: 'win' });
  assert.equal(await auth.callerOf({ headers: { authorization: 'Bearer nope' } }), null);
  assert.deepEqual(o.waiting, []);

  // Accounts: v3's store reads them, and picks keys by use as v2 did.
  const accounts = new AccountStore(path.join(to, 'uploads'), { secrets });
  const account = accounts.active();
  assert.equal(account.id, 'acc-1');
  assert.equal(await accounts.keyFor(account, 'image'), 'FAKE-OPEN-CLOUD-KEY-AAAA');
  assert.equal(await accounts.keyFor(account, 'audio'), 'opened:FAKE-SEALED-KEY-BBBB');
  assert.equal(await accounts.keyFor(account, 'badge'), '', "v2's lone apiKey lands in no slot and signs nothing by itself (no Generic slot since 2026-12-06)");
  assert.deepEqual(account.keys.find((k) => k.id === 'v2-legacy-key')?.uses, [], 'it is kept, in no slot');
  assert.equal(await accounts.cookieFor(account), 'FAKE-ROBLOSECURITY-CCCC');
  const view = JSON.stringify(await accounts.list());
  assert.ok(!view.includes('FAKE-'), 'the view never holds a secret');

  // Sign-in, Rojo, requests, ledger.
  const signIn = read(to, 'sign-in.json').machines;
  assert.equal(signIn.agent.state, 'signed_out');
  assert.equal(signIn.agent.at, Date.parse('2026-12-01T10:00:00.000Z'), 'times kept as ms, as v3 saves them');
  assert.deepEqual(read(to, 'rojo-projects.json').projects.map((p) => [p.id, p.port, p.desiredRunning]), [['proj-a', 34900, true], ['proj-b', 34901, false]]);
  const requests = read(to, 'uploads/requests.json');
  assert.equal(requests.nextId, 12, 'new requests go on from v2 numbers');
  assert.deepEqual(requests.items.map((r) => `${r.id}:${r.state}`), ['9:completed', '10:cancelled', '11:expired']);
  assert.equal(requests.items[2].error, DATA_V2_IMPORT_UNFINISHED_TEXT);
  assert.equal(Object.keys(read(to, 'uploads/ledger.json')).length, 2);

  // The report and the record: every value, secret names only.
  const report = fs.readFileSync(path.join(to, DATA_V2_IMPORT_REPORT_FILE), 'utf8');
  assert.match(report, /Screening model \(screening\.model\) \[everywhere\]: "gpt-5\.6-luna" -> "gpt-5\.6-luna"  \(carried\)/);
  assert.match(report, /transfer:relayToken: carried/);
  assert.match(report, /devices\.token\.agent\.\* \(1\): carried/);
  assert.match(report, /v2 assets\.autoDecide\.approveUnreviewable/);
  for (const text of [report, fs.readFileSync(path.join(to, DATA_V2_IMPORT_RECORD_FILE), 'utf8'), JSON.stringify(o)]) {
    for (const fake of fakes(from)) assert.ok(!text.includes(fake), `${fake} leaked`);
    for (const token of Object.values(TOKENS)) assert.ok(!text.includes(sha256(token)), 'no token hash in the report');
  }
  assert.match(o.activity.message, /^Migrated from v2: \d+ setting/);
  assert.deepEqual(o.counts, { settings: o.settings.filter((s) => s.status === 'carried').length, settingsAlready: 0, settingsKept: 0, machines: 4, secrets: 8, secretsWaiting: 0, accounts: 1, rojoProjects: 2, requests: 3, ledger: 2, unmapped: result.unmapped.length });
});

test('a second run changes nothing and says so', async () => {
  const from = v2Folder();
  const to = v3Folder();
  const secrets = new MemorySecretStore();
  await applyImport(run(from), { dataDir: to, secrets, unseal });
  const before = snapshot(to);
  const names = await secrets.names();
  const again = await applyImport(run(from), { dataDir: to, secrets, unseal });
  assert.equal(again.changed, false);
  assert.match(again.summary, /^Nothing to do/);
  assert.equal(again.backup, null);
  assert.deepEqual(snapshot(to), before, 'not even the report is rewritten');
  assert.deepEqual(fs.readdirSync(path.dirname(to)), ['v3'], 'no backup folder');
  assert.deepEqual(await secrets.names(), names);
  assert.ok(again.settings.every((s) => s.status !== 'carried'));
});

test("into a folder that holds something: backed up first, and v3's own values, secrets and files are kept", async () => {
  const from = v2Folder();
  const to = v3Folder();
  fs.mkdirSync(path.join(to, 'cache'), { recursive: true });
  fs.writeFileSync(path.join(to, 'cache', 'win.tools.json'), '[]');
  const own = new RuleStore(to, createRegistry());
  own.set({ rule: 'screening.effort', value: 'low', by: 'dashboard' });
  fs.writeFileSync(path.join(to, 'rojo-projects.json'), JSON.stringify({ projects: [] }));
  const secrets = new MemorySecretStore();
  await secrets.set('transfer:relayToken', 'v3-own-token');
  const o = await applyImport(run(from), { dataDir: to, secrets, unseal });
  assert.ok(o.backup && fs.existsSync(path.join(o.backup, 'cache', 'win.tools.json')), 'backup holds what was there');
  assert.equal(JSON.parse(fs.readFileSync(path.join(o.backup, 'rules.json'), 'utf8')).values.global['screening.effort'], 'low');
  assert.equal(new RuleStore(to, createRegistry()).data.values.global['screening.effort'], 'low', "v3's value kept");
  const line = o.settings.find((s) => s.name.includes('screening.effort'));
  assert.deepEqual([line.v2, line.v3, line.status], ['xhigh', 'low', 'kept']);
  assert.equal(await secrets.get('transfer:relayToken'), 'v3-own-token');
  assert.equal(o.secrets.find((s) => s.name === 'transfer:relayToken').status, 'already');
  assert.deepEqual(read(to, 'rojo-projects.json').projects, [], "v3's own Rojo list kept");
  assert.equal(o.files.find((f) => f.name === 'Rojo projects').status, 'kept');
});

test('a sealed key waits without the desktop app, and a later run with it carries the key and nothing else', async () => {
  const from = v2Folder();
  const to = v3Folder();
  const secrets = new MemorySecretStore();
  const first = await applyImport(run(from), { dataDir: to, secrets });
  assert.deepEqual(first.waiting, ['uploads.account.acc-1.key.k2']);
  assert.match(first.secrets.find((s) => s.status === 'waiting').why, /only the desktop app can unseal it/);
  assert.equal(importState(to), 'waiting');
  const later = await migrateFromV2OnFirstRun({ dataDir: to, v2Dir: from, secrets, unseal });
  assert.equal(later.ran, true);
  assert.equal(later.outcome.counts.secrets, 1, 'only the waiting key');
  assert.equal(later.outcome.counts.settings, 0);
  assert.equal(await secrets.get('uploads.account.acc-1.key.k2'), 'opened:FAKE-SEALED-KEY-BBBB');
  assert.equal(importState(to), 'done');
  assert.equal(read(to, DATA_V2_IMPORT_RECORD_FILE).runs.length, 2);
  // An unseal that fails says so without the value.
  const to2 = v3Folder();
  const failed = await applyImport(run(from), { dataDir: to2, secrets: new MemorySecretStore(), unseal: () => { throw new Error('FAKE-SEALED-KEY-BBBB'); } });
  assert.equal(failed.secrets.find((s) => s.status === 'waiting').why, 'could not be unsealed here');
  assert.ok(!JSON.stringify(failed).includes('FAKE-SEALED-KEY-BBBB'));
});

test('from plain node the OS keychain is out of reach: every secret waits, nothing throws, and a re-run is still a no-op', async () => {
  const from = v2Folder();
  const to = v3Folder();
  const secrets = new OsKeychainStore(to); // no safeStorage: SecretsUnavailable on every write
  const o = await applyImport(run(from), { dataDir: to, secrets, unseal });
  assert.equal(o.changed, true, 'everything else is carried');
  assert.equal(o.counts.secrets, 0);
  assert.equal(o.waiting.length, 8);
  assert.ok(o.secrets.every((s) => /run the import from the desktop app/.test(s.why)));
  assert.equal(fs.existsSync(path.join(to, 'keychain.json')), false);
  const again = await applyImport(run(from), { dataDir: to, secrets, unseal });
  assert.equal(again.changed, false);
  assert.match(again.summary, /8 secret\(s\) still waiting/);
});

test('the first-run hook: runs once on a fresh folder with one Activity entry, and stays out of the way otherwise', async () => {
  const from = v2Folder();
  const to = v3Folder();
  const secrets = new MemorySecretStore();
  const activity = new Activity(createRegistry());
  const first = await migrateFromV2OnFirstRun({ dataDir: to, v2Dir: from, secrets, unseal });
  assert.equal(first.ran, true);
  first.announce(activity);
  assert.deepEqual(activity.list().map((e) => e.type), ['migration']);
  assert.match(activity.list()[0].message, /^Migrated from v2: /);
  const second = await migrateFromV2OnFirstRun({ dataDir: to, v2Dir: from, secrets, unseal });
  assert.deepEqual([second.ran, second.why], [false, 'already migrated from v2']);
  second.announce(activity);
  assert.equal(activity.list().length, 1);

  const setUp = v3Folder();
  new RuleStore(setUp, createRegistry()).set({ rule: 'screening.effort', value: 'low', by: 'dashboard' });
  assert.deepEqual((await migrateFromV2OnFirstRun({ dataDir: setUp, v2Dir: from, secrets })).why, 'v3 was set up without an import');
  assert.match((await migrateFromV2OnFirstRun({ dataDir: v3Folder(), v2Dir: path.join(from, 'missing'), secrets })).why, /^no v2 data folder/);
  assert.equal((await migrateFromV2OnFirstRun({ dataDir: from, v2Dir: from, secrets })).ran, false, "never into v2's own folder");
  await assert.rejects(applyImport(run(from), { dataDir: from, secrets }), /never written to/);
  const looksV2 = v3Folder();
  fs.mkdirSync(looksV2, { recursive: true });
  fs.writeFileSync(path.join(looksV2, 'config.json'), '{}');
  await assert.rejects(applyImport(run(from), { dataDir: looksV2, secrets }), /looks like a v2 data folder/);
});

test('the CLI applies once, then says there is nothing to do; secret values never printed', () => {
  const from = v2Folder();
  const to = v3Folder();
  const first = execFileSync(process.execPath, [CLI, '--apply', '--from', from, '--to', to, '--secrets', 'memory'], { encoding: 'utf8' });
  assert.match(first, /^Migrated from v2: /);
  assert.match(first, /waiting: uploads\.account\.acc-1\.key\.k2: sealed by Windows/);
  const json = execFileSync(process.execPath, [CLI, '--apply', '--from', from, '--to', to, '--secrets', 'memory', '--json'], { encoding: 'utf8' });
  assert.equal(JSON.parse(json).changed, true, 'a new process has an empty memory store: the secrets are carried again');
  const plain = execFileSync(process.execPath, [CLI, '--apply', '--from', from, '--to', to], { encoding: 'utf8' });
  assert.match(plain, /^Nothing to do/);
  for (const text of [first, json, plain]) for (const fake of fakes(from)) assert.ok(!text.includes(fake), `${fake} leaked`);
});

// A stand-in for Electron's safeStorage: "sealed" is 'sealed:' + the value.
const fakeSafeStorage = (available = true) => ({
  isEncryptionAvailable: () => available,
  decryptString: (/** @type {Buffer} */ data) => { const t = data.toString('utf8'); if (!t.startsWith('sealed:')) throw new Error('not sealed with this key'); return t.slice(7); },
});
const sealFake = (/** @type {string} */ value) => Buffer.from(`sealed:${value}`).toString('base64');

test("v3's first start takes v2's safeStorage key into its fresh Local State, and never replaces a key of its own (parity N1)", () => {
  const v2 = tempDir('v2-ls-');
  fs.writeFileSync(path.join(v2, LOCAL_STATE_FILE), JSON.stringify({ os_crypt: { encrypted_key: 'RFBBUEkv2key' }, other: 1 }));
  const fresh = tempDir('v3-ls-');
  assert.deepEqual(seedV2SafeStorageKey({ dataDir: fresh, v2Dir: v2, platform: 'win32' }).seeded, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(fresh, LOCAL_STATE_FILE), 'utf8')), { os_crypt: { encrypted_key: 'RFBBUEkv2key' } }, "only the key: nothing else of v2's");
  assert.match(seedV2SafeStorageKey({ dataDir: fresh, v2Dir: v2, platform: 'win32' }).why, /already uses v2's key/);

  const own = tempDir('v3-own-');
  fs.writeFileSync(path.join(own, LOCAL_STATE_FILE), JSON.stringify({ os_crypt: { encrypted_key: 'RFBBUEkv3own' }, browser: { x: 1 } }));
  assert.equal(seedV2SafeStorageKey({ dataDir: own, v2Dir: v2, platform: 'win32' }).seeded, false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(own, LOCAL_STATE_FILE), 'utf8')).os_crypt.encrypted_key, 'RFBBUEkv3own', "v3's own key stays: its secrets need it");

  const started = tempDir('v3-started-');
  fs.writeFileSync(path.join(started, LOCAL_STATE_FILE), JSON.stringify({ browser: { x: 1 } }));
  assert.equal(seedV2SafeStorageKey({ dataDir: started, v2Dir: v2, platform: 'win32' }).seeded, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(started, LOCAL_STATE_FILE), 'utf8')), { browser: { x: 1 }, os_crypt: { encrypted_key: 'RFBBUEkv2key' } }, 'other Local State fields kept');

  assert.equal(seedV2SafeStorageKey({ dataDir: tempDir('v3-mac-'), v2Dir: v2, platform: 'darwin' }).seeded, false, 'a Mac shares the Keychain key by product name');
  assert.equal(seedV2SafeStorageKey({ dataDir: tempDir('v3-none-'), v2Dir: tempDir('v2-none-'), platform: 'win32' }).seeded, false);
});

test("v2's sealed values open in the app's own process with safeStorage; never through PowerShell or another process (parity N1)", async () => {
  const open = safeStorageUnsealer(fakeSafeStorage());
  assert.equal(await open(sealFake('an-open-cloud-key')), 'an-open-cloud-key');
  await assert.rejects(open(Buffer.from('v10other').toString('base64')), /not sealed with this key/);
  await assert.rejects(safeStorageUnsealer(fakeSafeStorage(false))('x'), /safeStorage is not available/);
  await assert.rejects(safeStorageUnsealer(null)('x'), /safeStorage is not available/);
  for (const file of ['unseal.js', 'firstRun.js', 'apply.js', 'v2.js']) {
    assert.doesNotMatch(fs.readFileSync(new URL(`../src/import/${file}`, import.meta.url), 'utf8'), /['"]powershell|ProtectedData|child_process|\brun\(/i, `${file} starts no process`);
  }
  assert.doesNotMatch(fs.readFileSync(new URL('../app/main.js', import.meta.url), 'utf8'), /dpapi/i);
});

test("v2's data folder on each OS", () => {
  assert.equal(defaultV2Folder({ platform: 'win32', env: { APPDATA: 'C:\\Users\\t\\AppData\\Roaming' }, home: 'C:\\Users\\t' }), path.join('C:\\Users\\t\\AppData\\Roaming', 'roblox-agent-gateway'));
  assert.equal(defaultV2Folder({ platform: 'darwin', env: {}, home: '/Users/t' }), path.join('/Users/t', 'Library', 'Application Support', 'roblox-agent-gateway'));
});

test("v2's screening prompt is never carried (Alex, P10 B): v3 keeps its own, and the report lists it as skipped on purpose", async () => {
  const from = v2Folder();
  const cfg = JSON.parse(fs.readFileSync(path.join(from, 'config.json'), 'utf8'));
  cfg.assets.review.prompt = 'This account has already been terminated once. Be strict.';
  fs.writeFileSync(path.join(from, 'config.json'), JSON.stringify(cfg));
  const result = run(from);
  assert.ok(!JSON.stringify(result.values).includes('terminated'), 'no override of the prompt');
  assert.ok(!result.unmapped.some((u) => u.key.includes('prompt')));
  assert.deepEqual(result.skipped.map((k) => k.key), ["v2's screening prompt (lib/assets/review.js), with its \"already terminated once\" account-history line", 'assets.review.prompt']);
  const to = v3Folder();
  const o = await applyImport(result, { dataDir: to, secrets: new MemorySecretStore(), unseal });
  const report = fs.readFileSync(path.join(to, DATA_V2_IMPORT_REPORT_FILE), 'utf8');
  assert.match(report, /Skipped on purpose \(2\)\n.*P10 B: v3 keeps its own/);
  assert.ok(!report.includes('Be strict'), "the prompt's text is not copied into the report");
  assert.ok(!fs.readFileSync(path.join(to, 'rules.json'), 'utf8').includes('terminated'));
  assert.equal(o.skipped.length, 2);
});

test("the first-run hook opens v2's sealed keys with the unsealer the app passes (its safeStorage); without one they wait", async () => {
  const from = v2Folder();
  const accounts = JSON.parse(fs.readFileSync(path.join(from, 'accounts.json'), 'utf8'));
  accounts.accounts[0].keys[1].sealedValue = sealFake('sealed-key-value');
  fs.writeFileSync(path.join(from, 'accounts.json'), JSON.stringify(accounts));
  const secrets = new MemorySecretStore();
  const r = await migrateFromV2OnFirstRun({ dataDir: v3Folder(), v2Dir: from, secrets, unseal: safeStorageUnsealer(fakeSafeStorage()) });
  assert.equal(await secrets.get('uploads.account.acc-1.key.k2'), 'sealed-key-value');
  assert.deepEqual(r.outcome.waiting, []);
  assert.deepEqual(r.outcome.reenter, []);
  // Without an unsealer the key waits, and the report names the cut-over step.
  const to = v3Folder();
  const waiting = await migrateFromV2OnFirstRun({ dataDir: to, v2Dir: from, secrets: new MemorySecretStore() });
  assert.deepEqual(waiting.outcome.reenter, ["Open Cloud key 'sealed key' (audio, place) of account 'Test Creator'"]);
  assert.match(fs.readFileSync(path.join(to, DATA_V2_IMPORT_REPORT_FILE), 'utf8'), /CUT-OVER STEP: re-enter 1 upload key\(s\)/);
});

test("the first start imports into Electron's live data folder: the backup skips the app's lockfile and files held open, and the import still runs (2026-12-05 cut-over)", async () => {
  const from = v2Folder();
  const to = v3Folder();
  fs.mkdirSync(to, { recursive: true });
  fs.writeFileSync(path.join(to, 'lockfile'), '');
  fs.writeFileSync(path.join(to, 'Local State'), '{}');
  fs.writeFileSync(path.join(to, 'desktop.log'), 'First start');
  fs.mkdirSync(path.join(to, 'doorway'));
  fs.writeFileSync(path.join(to, 'doorway', 'doorway.json'), '{}');
  const r = await migrateFromV2OnFirstRun({ dataDir: to, v2Dir: from, secrets: new MemorySecretStore(), unseal });
  assert.equal(r.ran, true);
  assert.ok(r.outcome.backup, 'backed up first');
  assert.deepEqual(r.outcome.backupSkipped, ['lockfile']);
  assert.ok(fs.existsSync(path.join(r.outcome.backup, 'doorway', 'doorway.json')) && fs.existsSync(path.join(r.outcome.backup, 'Local State')));
  assert.ok(fs.existsSync(path.join(to, DATA_MACHINES_FILE)), 'the import wrote the machines');
  assert.match(fs.readFileSync(path.join(to, DATA_V2_IMPORT_REPORT_FILE), 'utf8'), /not in the backup \(held open by the running app\): lockfile/);
});
