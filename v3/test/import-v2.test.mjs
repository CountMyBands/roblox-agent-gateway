import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Registry } from '../src/rules/registry.js';
import { importV2, TABLES } from '../src/import/v2.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const EXAMPLE = path.join(here, 'fixtures', 'v2-example');
const MULTI = path.join(here, 'fixtures', 'v2-multi');
const CLI = path.join(here, '..', 'scripts', 'import-v2.mjs');

const run = (dir) => importV2(dir, createRegistry());
const line = (r, rule, target) => r.report.find((x) => x.rule === rule && (target ? x.target === target : x.scope === 'global'));
const tmpFolder = (config, extra = {}) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-import-'));
  fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config));
  for (const [f, v] of Object.entries(extra)) fs.writeFileSync(path.join(dir, f), JSON.stringify(v));
  return dir;
};
const BASE = { port: 4747, backends: [{ name: 'win', command: 'StudioMCP.exe', args: [], enabled: true }], disabledTools: [], assets: { shadowedBackendTools: ['upload_image'] } };

/** Every "FAKE-..." placeholder secret written in the fixture folder. */
function fakeSecrets(dir) {
  const found = new Set();
  for (const f of fs.readdirSync(dir)) for (const m of fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/FAKE-[A-Z0-9-]+/g)) found.add(m[0]);
  return [...found];
}

test('every rule the mapping tables name is declared in the catalog', () => {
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
  assert.ok(ids.length > 60, `only ${ids.length} mapped rules`);
  assert.deepEqual(ids.filter((id) => !registry.rules.has(id)), []);
});

test('each v2 setting carries onto one rule, not a duplicate pair', () => {
  // transfer.tailscale is the one v2 key that drives two behaviours (the relay and the device port).
  const multi = [];
  const collect = (table, prefix) => {
    for (const [k, e] of Object.entries(table)) {
      const rules = typeof e === 'string' || Array.isArray(e) ? [e].flat() : e.rules ? [e.rules].flat() : [];
      if (rules.length > 1) multi.push(`${prefix}${k}`);
      if (e.nested) collect(e.nested, `${prefix}${k}.`);
    }
  };
  collect(TABLES.TOP, '');
  assert.deepEqual(multi, ['transfer.tailscale']);

  // The specially handled keys (hub, playtestMachine, backends, disabledTools...) too:
  // every report line names its v2 key, and no key lands on two rules, except
  // the values whose v2 default follows another setting (carried with it).
  const derived = { port: 'transfer.relay.port', 'health.probeTimeoutMs': 'health.places.firstListWaitMs', 'rojo.pollMs': 'rojo.idlePollMs' };
  for (const dir of [EXAMPLE, MULTI]) {
    /** @type {Map<string, Set<string>>} */
    const rulesByKey = new Map();
    for (const l of run(dir).report) {
      if (derived[l.from] === l.rule) continue;
      if (!rulesByKey.has(l.from)) rulesByKey.set(l.from, new Set());
      rulesByKey.get(l.from).add(l.rule);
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
  assert.equal(registry.get('playtests.hubWhenNoneAllowed'), true);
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
  assert.deepEqual(r.values.global, { 'machines.hub': 'win' });
  assert.deepEqual(r.values.machines, {
    win: { 'machines.label': 'Windows PC (local)' },
    mac: { 'machines.label': 'Remote Mac (SSH) - example', 'machines.enabled': false, 'playtests.allowed': true },
  });
  assert.match(line(r, 'playtests.allowed', 'mac').note, /turned off/);
  // assets: {} has no shadowed list yet, so v2 turns upload_image off on its next start: the default
  assert.equal(line(r, 'tools.shadowed').changed, false);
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
  assert.equal(g['playtests.hubWhenNoneAllowed'], undefined);
  assert.deepEqual(g['tools.disabled'], ['upload_models', 'upload_videos']);
  assert.equal(g['playtests.agentPlay'], undefined, 'Play is off per machine, not everywhere');
  assert.equal(g['screening.effort'], 'xhigh');
  assert.equal(g['uploads.autoDecide.approveWithoutImages'], false);
  assert.equal(g['uploads.autoDecide.approveUnreviewable'], false);
  assert.equal(g['uploads.autoDecide.approveClear'], undefined, 'same as the default, so not stored');
  assert.equal(g['playtests.warmupSeconds'], 45);
  assert.equal(g['studio.launch.gapMs'], 20000);
  assert.equal(g['network.doorway.holdMs'], 90000);
  assert.equal(g['devices.allowLan'], false);
  assert.equal(g['tools.shadowed'], undefined, 'upload_image is off on every machine: still shadowed');

  const m = r.values.machines;
  assert.equal(m.win['playtests.autoPick'], false);
  assert.equal(m.win['playtests.agentPlay'], false);
  assert.equal(m.igloo['playtests.agentPlay'], false);
  assert.equal(m.agent['playtests.agentPlay'], undefined);
  assert.equal(m.agent['testCopies.maxPerMachine'], 3);
  assert.deepEqual(Object.keys(m).filter((x) => m[x]['playtests.allowed']), ['agent'], 'playtests allowed on agent only');
  assert.equal(m.win['devices.canApprove'], undefined, 'the hub PC always approves; nothing to carry');
  assert.equal(m.agent['devices.canApprove'], undefined, 'saved as false: the default');
  assert.equal(m.spare['machines.enabled'], false);
  assert.equal(m.spare['machines.allowOpenPlace'], false);
  assert.equal(m.spare['machines.remote'], 'remote');
  assert.equal(m.spare['machines.os'], 'windows');
  assert.equal(m.spare['transfer.forward.enabled'], false);
  for (const machine of ['win', 'agent', 'igloo', 'spare']) assert.equal(m[machine]['tools.disabled'], undefined, `${machine}: only Play and shadowed tools were off per machine`);

  assert.deepEqual(r.unmapped.map((u) => u.key).sort(), ['assets.migratedFrom', 'backends[spare].colour', 'jev', 'mystery']);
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
  assert.equal(r.values.global['transfer.relay.port'], 5003);
  assert.equal(r.values.global['health.places.firstListWaitMs'], 11000);
  assert.equal(r.values.global['rojo.idlePollMs'], 15000);
});

test('a shadowed tool turned back on in v2 stays on', () => {
  const r = run(tmpFolder({ ...BASE, disabledTools: ['win:upload_image', 'upload_models'], backends: [...BASE.backends, { name: 'mac', command: 'ssh', args: [] }] }));
  assert.deepEqual(r.values.global['tools.shadowed'], []);
  assert.deepEqual(r.values.machines.win['tools.disabled'], ['upload_image', 'upload_models'], 'a machine list includes the global one');
});

test('values a rule cannot hold, and Play off everywhere, are handled', () => {
  const r = run(tmpFolder({ ...BASE, playWarmupSeconds: 999, disabledTools: ['start_stop_play', 'ghost:upload_audios'], insertInstance: { maxBytes: 32 * 1024 * 1024 } }));
  assert.equal(r.values.global['playtests.warmupSeconds'], undefined);
  assert.match(r.unmapped.find((u) => u.key === 'playWarmupSeconds').reason, /at most 300/);
  assert.ok(r.unmapped.some((u) => u.key === 'disabledTools[ghost:upload_audios]'));
  assert.equal(r.values.global['playtests.agentPlay'], false);
  assert.equal(r.values.global['tools.disabled'], undefined);
  assert.equal(r.values.global['transfer.insert.maxMB'], 32);
});

test('a device paired before canApprove existed keeps approving', () => {
  const devices = { devices: { mac: { enabled: true, manualRoutes: [], tokens: [{ hash: 'FAKE-HASH-9999' }] }, pc: { enabled: true, manualRoutes: [], tokens: [] } } };
  const r = run(tmpFolder({ ...BASE, backends: [...BASE.backends, { name: 'mac', command: 'ssh', args: [] }, { name: 'pc', command: 'ssh', args: [] }] }, { 'devices.json': devices }));
  assert.equal(r.values.machines.mac['devices.canApprove'], true);
  assert.equal(r.values.machines.pc?.['devices.canApprove'], undefined);
  assert.ok(!JSON.stringify(r).includes('FAKE-HASH-9999'));
});
