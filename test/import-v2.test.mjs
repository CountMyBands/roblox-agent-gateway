import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Registry } from '../src/rules/registry.js';
import { importV2, TABLES, V2_BUILT_IN } from '../src/import/v2.js';
import { constant, isConstantRef } from '../src/constants/index.js';
import { TOOLS_OFF_BY_DEFAULT } from '../src/constants/tools.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const EXAMPLE = path.join(here, 'fixtures', 'v2-example');
const MULTI = path.join(here, 'fixtures', 'v2-multi');
const CLI = path.join(here, '..', 'scripts', 'import-v2.mjs');

const run = (dir) => importV2(dir, createRegistry());
/** What the import carries for keys a v2 config leaves out (v2's built-in values, the user's setup). */
const BUILT_IN_VALUES = { ...Object.fromEntries(Object.values(V2_BUILT_IN).map((b) => [b.rule, b.value])), 'screening.fallbackEngine': 'codex' }; // v2's built-in fallback model is a Codex one
/** The report line for a rule id, or a constant ('area.NAME'). */
const line = (r, rule, target) => r.report.find((x) => (x.rule === rule || x.constant === rule) && (target ? x.target === target : x.scope === 'global'));
const tmpFolder = (config, extra = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-import-'));
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config));
  for (const [f, v] of Object.entries(extra)) fs.writeFileSync(path.join(dir, f), JSON.stringify(v));
  return dir;
};
// v2 as it runs: upload_image shadowed and still off (TOOLS_SHADOWED).
const BASE = { port: 4747, backends: [{ name: 'win', command: 'StudioMCP.exe', args: [], enabled: true }], disabledTools: ['upload_image'], assets: { shadowedBackendTools: ['upload_image'] } };

/** Every "FAKE-..." placeholder secret written in the fixture folder. */
function fakeSecrets(dir) {
  const found = new Set();
  for (const f of fs.readdirSync(dir)) for (const m of fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/FAKE-[A-Z0-9-]+/g)) found.add(m[0]);
  return [...found];
}

test('every target the mapping tables name is a declared rule or an existing constant', () => {
  const registry = createRegistry();
  const ids = [];
  const collect = (table) => {
    for (const e of Object.values(table)) {
      if (typeof e === 'string' || Array.isArray(e)) ids.push(...[e].flat());
      else if (e.rules) ids.push(...[e.rules].flat());
      else if (e.nested) collect(e.nested);
    }
  };
  for (const t of Object.values(TABLES)) collect(t);
  assert.ok(ids.length > 60, `only ${ids.length} mapped targets`);
  const constants = ids.filter(isConstantRef);
  assert.ok(constants.length > 0, 'values now fixed in code are mapped to their constants');
  for (const ref of constants) constant(ref); // throws on an unknown one
  assert.deepEqual(ids.filter((id) => !isConstantRef(id) && !registry.rules.has(id)), []);
});

test('each v2 setting carries onto one rule, not a duplicate pair', () => {
  // Except v2's approval switches, split on purpose onto one rule per asset type (uploads.autoUpload.<type>).
  const split = (/** @type {string} */ key) => key.startsWith('assets.autoDecide.approve');
  const multi = [];
  const collect = (table, prefix) => {
    for (const [k, e] of Object.entries(table)) {
      const rules = typeof e === 'string' || Array.isArray(e) ? [e].flat() : e.rules ? [e.rules].flat() : [];
      if (rules.length > 1 && !split(`${prefix}${k}`)) multi.push(`${prefix}${k}`);
      if (e.nested) collect(e.nested, `${prefix}${k}.`);
    }
  };
  collect(TABLES.TOP, '');
  assert.deepEqual(multi, []);

  // The specially handled keys (hub, playtestMachine, backends, disabledTools...) too:
  // every report line names its v2 key, and no key lands on two rules, except
  // the values whose v2 default follows another setting (carried with it).
  const derived = {
    port: 'transfer.TRANSFER_RELAY_PORT', 'health.probeTimeoutMs': 'health.HEALTH_PLACES_FIRST_LIST_WAIT_MS', 'rojo.pollMs': 'rojo.ROJO_IDLE_POLL_MS',
    'assets.review.fallbackModel': 'screening.fallbackEngine', // a v2 fallback model was a Codex one
  };
  for (const dir of [EXAMPLE, MULTI]) {
    /** @type {Map<string, Set<string>>} */
    const rulesByKey = new Map();
    for (const l of run(dir).report) {
      const target = l.rule ?? l.constant;
      if (derived[l.from] === target || split(l.from)) continue;
      if (!rulesByKey.has(l.from)) rulesByKey.set(l.from, new Set());
      rulesByKey.get(l.from).add(target);
    }
    const two = [...rulesByKey].filter(([, set]) => set.size > 1).map(([k, set]) => `${k} -> ${[...set].join(', ')}`);
    assert.deepEqual(two, [], path.basename(dir));
    assert.deepEqual([...(rulesByKey.get('playtestMachine') ?? [])], ['playtests.allowed']);
  }
});

test("v2's playtest machine becomes Allow playtests on that machine, and none allowed plays on the hub as v2 did", () => {
  const machines = [...BASE.backends, { name: 'mac', command: 'ssh', args: [] }, { name: 'pc2', command: 'ssh', args: [] }];
  const allowed = (r) => Object.entries(r.values.machines ?? {}).filter(([, v]) => v['playtests.allowed']).map(([k]) => k);
  // unset: nothing carried; the defaults (none allowed, hub plays) are v2's behaviour
  const unset = run(tmpFolder({ ...BASE, backends: machines }));
  assert.deepEqual(allowed(unset), []);
  assert.equal(line(unset, 'playtests.allowed', 'mac'), undefined);
  const registry = createRegistry();
  assert.equal(registry.get('playtests.allowed', { machine: 'win' }), false);
  assert.equal(registry.rules.has('playtests.hubWhenNoneAllowed'), false, 'the hub plays when none is allowed: fixed in code');
  // a remote machine: allowed there only
  assert.deepEqual(allowed(run(tmpFolder({ ...BASE, backends: machines, playtestMachine: 'mac' }))), ['mac']);
  // the hub: same as unset (v2 plays on the hub and refuses no named machine)
  const hub = run(tmpFolder({ ...BASE, backends: machines, hub: 'win', playtestMachine: 'win' }));
  assert.deepEqual(allowed(hub), []);
  assert.match(line(hub, 'playtests.allowed', 'win').note, /the hub/);
  // unknown: unmapped, v2 plays on the hub
  const ghost = run(tmpFolder({ ...BASE, backends: machines, playtestMachine: 'ghost' }));
  assert.deepEqual(allowed(ghost), []);
  assert.ok(ghost.unmapped.some((u) => u.key === 'playtestMachine'));
});

test('the committed example config imports cleanly', () => {
  const r = run(EXAMPLE);
  assert.deepEqual(r.machines.map((m) => [m.id, m.transport.kind, m.enabled]), [['win', 'local', true], ['mac', 'ssh', false]]);
  assert.deepEqual(r.values.global, { ...BUILT_IN_VALUES, 'machines.hub': 'win' }, "v2's built-in the user values are carried for keys the config leaves out");
  assert.deepEqual(r.values.machines, {
    win: { 'machines.label': 'Windows PC (local)' },
    mac: { 'machines.label': 'Remote Mac (SSH) - example', 'machines.enabled': false, 'playtests.allowed': true },
  });
  assert.match(line(r, 'playtests.allowed', 'mac').note, /turned off/);
  // assets: {} has no shadowed list yet, so v2 turns upload_image off on its next start: the default
  assert.equal(line(r, 'tools.TOOLS_SHADOWED').changed, false);
  assert.deepEqual(r.unmapped, []);
  assert.deepEqual(r.secrets, []);
  new Registry(createRegistry().list()).useValues(r.values);
});

test('a multi-machine setup keeps every machine-specific choice', () => {
  const r = run(MULTI);
  assert.deepEqual(r.machines.map((m) => `${m.id}:${m.transport.kind}:${m.enabled}`), ['win:local:true', 'agent:ssh:true', 'igloo:ssh:true', 'spare:local:false']);
  const g = r.values.global;
  assert.equal(g['machines.hub'], 'win');
  assert.equal(g['playtests.allowed'], undefined, 'allowed per machine, not everywhere');
  assert.deepEqual(g['tools.disabled'], [...new Set(['upload_models', 'upload_videos', ...TOOLS_OFF_BY_DEFAULT])].sort());
  assert.ok(!g['tools.disabled'].includes('start_stop_play'), 'Play is off per machine, not everywhere');
  assert.equal(g['screening.effort'], 'xhigh');
  for (const type of ['audio', 'meshes', 'models', 'passEdits']) assert.equal(g[`uploads.autoUpload.${type}`], false, `${type}: both v2 switches off, so it waits`);
  for (const type of ['images', 'icons', 'animations']) assert.equal(g[`uploads.autoUpload.${type}`], undefined, `${type}: same as the default, so not stored`);
  assert.equal(g['playtests.warmupSeconds'], 45);
  assert.equal(g['studio.launch.gapMs'], 20000);
  assert.equal(r.unmapped.find((u) => u.key === 'doorway.holdSeconds').reason, 'fixed in code (constants/network.js NETWORK_DOORWAY_HOLD_MS)', 'a value fixed in code is never carried');
  assert.equal(g['devices.allowLan'], false);
  assert.equal(line(r, 'tools.TOOLS_SHADOWED').value[0], 'upload_image', 'upload_image is off on every machine: still shadowed, as fixed in code');

  const m = r.values.machines;
  // autoPick: false merged into "Playtests here" (2026-12-04): off on win, which it already is (agent plays).
  assert.equal(m.win['playtests.autoPick'], undefined, 'never the retired rule');
  assert.ok(r.report.some((x) => x.rule === 'playtests.allowed' && x.target === 'win' && x.value === false && x.from === 'backends[win].autoPick'));
  // Play off stays the start_stop_play tool switch, as in v2 (playtests.agentPlay was retired 2026-12-04).
  assert.ok(m.win['tools.disabled'].includes('start_stop_play'));
  assert.ok(m.igloo['tools.disabled'].includes('start_stop_play'));
  assert.ok(!(m.agent['tools.disabled'] ?? []).includes('start_stop_play'));
  assert.equal(Object.values(m).some((x) => 'playtests.agentPlay' in x), false, 'never the retired rule');
  assert.equal(m.agent['testCopies.maxPerMachine'], undefined, "v2's 3 is v3's default (Test copies at once): nothing to carry");
  assert.deepEqual(Object.keys(m).filter((x) => m[x]['playtests.allowed']), ['agent'], 'playtests allowed on agent only');
  assert.equal(m.win['devices.canApprove'], undefined, 'the hub PC always approves; nothing to carry');
  assert.equal(m.agent['devices.canApprove'], undefined, 'saved as false: the default');
  assert.equal(m.spare['machines.enabled'], false);
  // openPlace: false = the machine's open_place and open_test_copy switches off (machines.allowOpenPlace retired 2026-12-04).
  assert.ok(['open_place', 'open_test_copy'].every((x) => m.spare['tools.disabled'].includes(x)), 'openPlace: false turns both tools off on spare');
  assert.equal(m.spare['machines.allowOpenPlace'], undefined, 'never the retired rule');
  assert.ok(!(m.win['tools.disabled'] ?? []).includes('open_place'), 'only there');
  assert.equal(m.spare['machines.os'], 'windows');
  // remote: true on a local command and relayForward: false have no setting in v3 (fixed in code)
  assert.equal(r.unmapped.find((u) => u.key === 'backends[spare].remote').reason, 'fixed in code (constants/machines.js MACHINES_REMOTE)');
  assert.equal(r.unmapped.find((u) => u.key === 'backends[spare].relayForward').reason, 'fixed in code (constants/transfer.js TRANSFER_FORWARD_ENABLED)');
  // Only Play and shadowed tools were off per machine: Play stays a tool switch, so win and igloo get a list (the global one plus start_stop_play).
  for (const machine of ['agent']) assert.equal(m[machine]['tools.disabled'], undefined, `${machine}: nothing off of its own`);
  for (const machine of ['win', 'igloo']) assert.deepEqual(m[machine]['tools.disabled'], ['start_stop_play', 'upload_models', 'upload_videos'], `${machine}: Play off there`);

  assert.deepEqual(r.unmapped.map((u) => u.key).sort(), [
    'assets.migratedFrom', 'backends[igloo].env', 'backends[spare].colour', 'backends[spare].relayForward', 'backends[spare].remote',
    'devices.json devices.igloo.enabled', 'devices.json devices.igloo.manualRoutes', 'doorway.holdSeconds', 'jev', 'mystery',
  ]);
  assert.equal(r.unmapped.find((u) => u.key === 'backends[igloo].env').value.SSH_AUTH_TOKEN, '(secret, not shown)');
  assert.deepEqual(r.machines.find((x) => x.id === 'igloo').secretEnv, ['SSH_AUTH_TOKEN'], 'a secret-looking variable is kept out of env');
  assert.equal(r.machines.find((x) => x.id === 'igloo').transport.env.SSH_AUTH_TOKEN, undefined);
  // approveUnreviewable is reported (both off here: nothing lost).
  assert.match(r.report.find((x) => x.from === 'assets.autoDecide.approveUnreviewable').note, /both off/);
  assert.deepEqual(r.report.filter((x) => x.from === 'assets.autoDecide.approveClear').map((x) => x.rule), ['uploads.autoUpload.images', 'uploads.autoUpload.icons']);
  // Each secret names where v3 keeps it.
  assert.deepEqual(r.secrets.map((x) => x.name), [
    'transfer:relayToken', 'machines.igloo.env.SSH_AUTH_TOKEN', 'devices.token.win.', 'devices.token.agent.',
    'uploads.account.acc-1.key.k1', 'uploads.account.acc-1.key.k2', 'uploads.account.acc-1.key.v2-legacy-key', 'uploads.account.acc-1.cookie',
  ]);
  assert.deepEqual(r.files.map((f) => [f.file, f.to, f.count]), [['rojo-projects.json', 'rojo-projects.json', 2], ['requests.json', 'uploads/requests.json', 3], ['ledger.json', 'uploads/ledger.json', 2]]);
  assert.equal(r.unmapped.find((u) => u.key === 'mystery').value.apiToken, '(secret, not shown)');
  assert.equal(r.secrets.length, 8);
  assert.ok(r.secrets.every((s) => s.to === 'osKeychain'));
  assert.deepEqual(r.records.signIn.map((s) => `${s.machine}:${s.state}`), ['agent:signed_out', 'win:signed_in']);
  assert.deepEqual(r.records.accounts.map((a) => [a.label, a.active, a.keys.map((k) => k.uses.join('+'))]), [['Test Creator', true, ['image+model', 'audio+place']]]);
  assert.equal(r.machines.find((x) => x.id === 'igloo').transport.env.LANG, 'en_US.UTF-8');
  assert.ok(r.notRead.some((f) => f.file === 'jev-keys.json'));
});

test('no secret value appears in the import result or the CLI output', () => {
  const fakes = fakeSecrets(MULTI);
  assert.ok(fakes.length >= 9, `fixture should hold the placeholder secrets, found ${fakes.length}`);
  const outputs = [
    JSON.stringify(run(MULTI)),
    execFileSync(process.execPath, [CLI, '--from', MULTI], { encoding: 'utf8' }),
    execFileSync(process.execPath, [CLI, '--from', MULTI, '--json'], { encoding: 'utf8' }),
  ];
  for (const text of outputs) for (const fake of fakes) assert.ok(!text.includes(fake), `${fake} leaked`);
  assert.match(outputs[1], /Transfer relay token/);
  assert.match(outputs[1], /\.ROBLOSECURITY cookie/);
});

test('the import reads only: the folder is unchanged afterwards', () => {
  const snapshot = () => fs.readdirSync(MULTI).map((f) => `${f}:${fs.statSync(path.join(MULTI, f)).mtimeMs}:${fs.readFileSync(path.join(MULTI, f), 'utf8').length}`).sort();
  const before = snapshot();
  run(MULTI);
  execFileSync(process.execPath, [CLI, '--from', MULTI], { encoding: 'utf8' });
  assert.deepEqual(snapshot(), before);
});

test('values whose v2 default follows another setting are carried with it', () => {
  const r = run(tmpFolder({ ...BASE, port: 5000, health: { probeTimeoutMs: 10000 }, rojo: { pollMs: 3000 } }));
  assert.equal(r.values.global['network.port'], 5000);
  // ...unless the follower is fixed in code: then it keeps its constant and the import says so.
  assert.deepEqual(r.unmapped.filter((u) => u.key === 'port').map((u) => [u.value, u.reason]), [[5003, 'fixed in code (constants/transfer.js TRANSFER_RELAY_PORT)']]);
  assert.deepEqual(r.unmapped.filter((u) => u.key === 'rojo.pollMs').map((u) => [u.value, u.reason]), [
    [3000, 'fixed in code (constants/rojo.js ROJO_POLL_MS)'],
    [15000, 'fixed in code (constants/rojo.js ROJO_IDLE_POLL_MS)'],
  ]);
  assert.equal(r.unmapped.find((u) => u.key === 'health.probeTimeoutMs').reason, 'fixed in code (constants/health.js HEALTH_PLACES_FIRST_LIST_WAIT_MS)');
  assert.deepEqual(Object.keys(r.values.global).filter((k) => !(k in BUILT_IN_VALUES)).sort(), ['health.probeTimeoutMs', 'network.port'], 'nothing carried for the constants');
});

test('a shadowed tool turned back on in v2 is reported: v3 always shadows it (fixed in code)', () => {
  const r = run(tmpFolder({ ...BASE, disabledTools: ['win:upload_image', 'upload_models'], backends: [...BASE.backends, { name: 'mac', command: 'ssh', args: [] }] }));
  assert.equal(r.unmapped.find((u) => u.key === 'assets.shadowedBackendTools + disabledTools').reason, 'fixed in code (constants/tools.js TOOLS_SHADOWED)');
  assert.deepEqual(r.values.machines.win['tools.disabled'], ['upload_image', 'upload_models'], 'a machine list includes the global one');
});

test('values a rule cannot hold, and Play off everywhere, are handled', () => {
  const r = run(tmpFolder({ ...BASE, playWarmupSeconds: 999, disabledTools: ['start_stop_play', 'ghost:upload_audios'], insertInstance: { maxBytes: 32 * 1024 * 1024 } }));
  assert.equal(r.values.global['playtests.warmupSeconds'], undefined);
  assert.match(r.unmapped.find((u) => u.key === 'playWarmupSeconds').reason, /at most 300/);
  assert.ok(r.unmapped.some((u) => u.key === 'disabledTools[ghost:upload_audios]'));
  assert.equal(r.values.global['playtests.agentPlay'], undefined, 'never the retired rule');
  assert.deepEqual(r.values.global['tools.disabled'], [...new Set(['start_stop_play', ...TOOLS_OFF_BY_DEFAULT])].sort(), 'Play off everywhere stays the tool switch');
  assert.equal(r.unmapped.find((u) => u.key === 'insertInstance.maxBytes').reason, 'fixed in code (constants/transfer.js TRANSFER_INSERT_MAX_MB)');
});

test('a value fixed in code: a v2 value equal to the constant is reported, any other goes to unmapped', () => {
  const r = run(tmpFolder({ ...BASE, openPlace: { pollMs: 3000, identifyPollMs: 999 } }));
  const same = r.report.find((x) => x.constant === 'launches.STUDIO_LAUNCH_POLL_MS');
  assert.deepEqual([same.rule, same.title, same.changed, same.default, same.note], [undefined, 'STUDIO_LAUNCH_POLL_MS', false, 3000, 'fixed in code (constants/launches.js STUDIO_LAUNCH_POLL_MS)']);
  assert.equal(r.report.find((x) => x.constant === 'launches.STUDIO_LAUNCH_IDENTIFY_POLL_MS'), undefined);
  const u = r.unmapped.find((x) => x.key === 'openPlace.identifyPollMs');
  assert.equal(u.value, 999);
  assert.equal(u.reason, 'fixed in code (constants/launches.js STUDIO_LAUNCH_IDENTIFY_POLL_MS)');
  assert.deepEqual(Object.keys(r.values.global).filter((k) => k.startsWith('studio.')), [], 'nothing carried for the constants');
});

test('devices.tailscale and transfer.tailscale: one switch in v3 (devices.tailscalePublish), off when either was off', () => {
  const publish = (devices, transfer) => {
    const r = run(tmpFolder({ ...BASE, ...(devices === undefined ? {} : { devices: { tailscale: devices } }), ...(transfer === undefined ? {} : { transfer: { tailscale: transfer } }) }));
    return { line: line(r, 'devices.tailscalePublish'), value: r.values.global?.['devices.tailscalePublish'], unmapped: r.unmapped.filter((u) => /tailscale/.test(u.key)).map((u) => [u.key, u.reason]) };
  };
  assert.deepEqual(publish(), { line: undefined, value: undefined, unmapped: [] }, 'unset: the default');
  assert.deepEqual(publish(true, true).unmapped, []);
  assert.equal(publish(true, true).line.changed, false);
  for (const [devices, transfer] of [[undefined, false], [false, false], [false, undefined]]) {
    const out = publish(devices, transfer);
    assert.deepEqual(out.unmapped, [], `${devices}/${transfer}: carried, nothing left behind`);
    assert.equal(out.line.value, false, `${devices}/${transfer}: off`);
  }
  assert.match(publish(undefined, false).line.note, /transfer\.tailscale: false also stopped publishing the device port/);
});

test("v2's approval switches land on the per-type rules; every combination carries exactly", () => {
  const ad = (autoDecide) => run(tmpFolder({ ...BASE, assets: { ...BASE.assets, autoDecide } }));
  /** Which unscreened types wait after the import. */
  const waiting = (r) => ['audio', 'meshes', 'models', 'passEdits'].filter((t) => r.values.global[`uploads.autoUpload.${t}`] === false);
  const cases = [
    [{}, []],
    [{ approveUnreviewable: true }, []],
    [{ approveWithoutImages: true, approveUnreviewable: false }, []],
    [{ approveWithoutImages: false, approveUnreviewable: false }, ['audio', 'meshes', 'models', 'passEdits']],
    // Not representable before the split: only audio waits.
    [{ approveWithoutImages: false, approveUnreviewable: true }, ['audio']],
    // v2 always had approveUnreviewable on, so leaving it out is the same.
    [{ approveWithoutImages: false }, ['audio']],
  ];
  for (const [autoDecide, waits] of cases) {
    const r = ad(autoDecide);
    assert.deepEqual(r.unmapped, [], JSON.stringify(autoDecide));
    assert.deepEqual(waiting(r), waits, JSON.stringify(autoDecide));
  }
  const silent = ad({ approveWithoutImages: false }).report.find((x) => x.rule === 'uploads.autoUpload.meshes');
  assert.equal(silent.from, "assets.autoDecide.approveUnreviewable (not set: v2's built-in default)");
  assert.match(silent.note, /audio and video wait/);
  const covered = ad({}).report.find((x) => x.from.startsWith('assets.autoDecide.approveUnreviewable'));
  assert.deepEqual([covered.rule, covered.value, covered.changed], ['uploads.autoUpload.meshes', true, false]);
  assert.match(covered.note, /is on and covers it/);
  const clearOff = ad({ approveClear: false }).values.global;
  assert.deepEqual([clearOff['uploads.autoUpload.images'], clearOff['uploads.autoUpload.icons'], clearOff['uploads.autoUpload.audio']], [false, false, undefined]);
});

test('a device paired before canApprove existed keeps approving', () => {
  const devices = { devices: { mac: { enabled: true, manualRoutes: [], tokens: [{ hash: 'FAKE-HASH-9999' }] }, pc: { enabled: true, manualRoutes: [], tokens: [] } } };
  const r = run(tmpFolder({ ...BASE, backends: [...BASE.backends, { name: 'mac', command: 'ssh', args: [] }, { name: 'pc', command: 'ssh', args: [] }] }, { 'devices.json': devices }));
  assert.equal(r.values.machines.mac['devices.canApprove'], true);
  assert.equal(r.values.machines.pc?.['devices.canApprove'], undefined);
  assert.ok(!JSON.stringify(r).includes('FAKE-HASH-9999'));
});

test("the user's own values arrive through the import: his config's screening models, and v2's built-in folders and models where his config is silent", () => {
  const reg = createRegistry();
  // A fresh install names no one's folders or models.
  for (const id of ['screening.model', 'screening.fallbackModel', 'playtests.scripted.reportDir']) assert.equal(reg.get(id), '', `${id} is empty by default`);
  assert.deepEqual(reg.get('transfer.insert.allowedFolders'), []);
  // His config sets the review models (as v2-multi does) and leaves insertInstance and scriptedPlaytests out.
  const r = run(MULTI);
  const g = r.values.global;
  assert.equal(g['screening.model'], 'gpt-5.6-luna');
  assert.equal(g['screening.fallbackModel'], 'gpt-reserve');
  assert.equal(g['screening.fallbackEngine'], 'codex', 'his fallback is a Codex model');
  assert.equal(g['screening.engine'], undefined, 'Codex is the default engine: nothing to store');
  assert.equal(line(r, 'screening.engine').value, 'codex');
  assert.deepEqual(g['transfer.insert.allowedFolders'], ['~/Documents/GitHub', '~/.t3/userdata/attachments']);
  assert.equal(g['playtests.scripted.reportDir'], '~/.t3/userdata/attachments/release-checks');
  assert.match(line(r, 'transfer.insert.allowedFolders').from, /not set: v2's built-in default/);
  assert.equal(line(r, 'screening.model').from, 'assets.review.model', 'a value his config sets is carried from there, not from the built-in');
  // A config that sets a key wins over v2's built-in value.
  const own = run(tmpFolder({ ...BASE, insertInstance: { roots: ['D:/Models'] }, scriptedPlaytests: { reportDir: 'D:/Reports' }, assets: { review: { model: 'm1', fallbackModel: '' } } }));
  assert.deepEqual(own.values.global['transfer.insert.allowedFolders'], ['D:/Models']);
  assert.equal(own.values.global['playtests.scripted.reportDir'], 'D:/Reports');
  assert.equal(own.values.global['screening.model'], 'm1');
  assert.equal(own.values.global['screening.fallbackModel'], undefined, 'an empty fallback is the default: nothing to carry');
  assert.equal(own.values.global['screening.fallbackEngine'], undefined, 'and no fallback engine either');
  // A config silent on the review: v2's built-in models, both Codex.
  const silent = run(tmpFolder({ ...BASE }));
  assert.equal(silent.values.global['screening.model'], 'gpt-5.6-luna');
  assert.equal(silent.values.global['screening.fallbackModel'], 'gpt-reserve');
  assert.equal(silent.values.global['screening.fallbackEngine'], 'codex');
  // The plan loads as rules.json would, and gives his gateway his values.
  reg.useValues(r.values);
  assert.equal(reg.get('screening.fallbackModel'), 'gpt-reserve');
  assert.deepEqual(['screening.engine', 'screening.model', 'screening.fallbackEngine', 'screening.fallbackModel'].map((id) => reg.get(id)), ['codex', 'gpt-5.6-luna', 'codex', 'gpt-reserve'], 'engine Codex, model gpt-5.6-luna, fallback Codex gpt-reserve');
});

test('autoPick: false merges into "Playtests here": the playtest machine is turned off; the hub with nothing allowed is reported', () => {
  const two = (over) => ({ ...BASE, backends: [{ name: 'win', command: 'StudioMCP.exe', args: [], ...over.win }, { name: 'lap', command: 'ssh', args: ['lap'], ...over.lap }] });
  const kept = run(tmpFolder({ ...two({ lap: { autoPick: false } }), playtestMachine: 'lap' }));
  assert.equal(kept.values.machines.lap?.['playtests.allowed'], undefined, 'off: the default, so not stored');
  assert.match(line(kept, 'playtests.allowed', 'lap').note, /autoPick: false: "Playtests here" is off there/);
  const hub = run(tmpFolder(two({ win: { autoPick: false } })));
  assert.match(hub.unmapped.find((u) => u.key === 'backends[win].autoPick').reason, /nothing plays, so turn it on/);
  const open = run(tmpFolder({ ...two({ win: { openPlace: false } }) }));
  assert.deepEqual(open.values.machines.win['tools.disabled'], ['open_place', 'open_test_copy'], 'openPlace: false = both tools off on win');
});
