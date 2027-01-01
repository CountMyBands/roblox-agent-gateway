// Every run_playtest tests one frozen set of code (src/features/scripted: sources.js, codeCheck.js, index.js): a copy
// that does not hold exactly that code tests nothing, files saved while a run goes never reach it, and a file missing
// from the source answers before a copy opens. The copies here hold real sources: what the run's own (fake) Rojo server
// serves of the frozen folder is put in each, what a test plants goes in after, and the check's answer is compared from
// that as check-sources.luau does it (copy-code.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { discoverTests, nodeFiles } from '../src/features/scripted/harness.js';
import { sourceHash } from '../src/features/scripted/layers.js';
import { PLAYTESTS_SCRIPTED_CLIENT_SEES_TEXT, PLAYTESTS_SCRIPTED_DELIVERY_REQUEUES, PLAYTESTS_SCRIPTED_EXPORTS_SUBDIR, PLAYTESTS_SCRIPTED_REMOVED_TEXT } from '../src/constants/playtests.js';
import { compared, served } from './copy-code.mjs';
import { oneProject, setup, text, tmp } from './scripted-fakes.mjs';

const TREE = { $className: 'DataModel', ServerStorage: { Server: { $path: 'src/Server' } }, ReplicatedStorage: { Client: { $path: 'src/Client' } } };
const SERVER_ONLY = /^(ServerStorage|ServerScriptService)\./;
const until = async (cond) => { while (!cond()) await new Promise((r) => setTimeout(r, 2)); };

/**
 * A game with its code mapped, and copies that hold sources.
 *   plant(scripts, n): changes copy n's scripts once its sync is done; inPlay(side, scripts, n): what a side has in Play
 *   place: scripts only the place has; sync(n): the sync's own answer for copy n; opened(n): as copy n opens, before its sync
 */
function world({ tree = TREE, plant, inPlay, place = {}, sync, opened, studio, repo: repoOptions, files = {}, dataDir = tmp(), liveOff = false, listing, ...rest } = {}) {
  const root = tmp();
  const made = oneProject(root, repoOptions);
  const write = (rel, source) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), source); };
  write('src/Server/Round.luau', 'return "round"');
  write('src/Client/Hud.luau', 'return "hud"');
  for (const [rel, source] of Object.entries(files)) write(rel, source);
  fs.writeFileSync(made.repo.projectPath, JSON.stringify({ name: 'Hollow Game', servePlaceIds: [555], tree }));
  const copies = new Map(); // target -> {n, scripts, synced: the id it synced from}
  const servers = []; // each export opened: {init, uses, closed}
  const exports = {
    // The live sync serves the project folder as it is on disk now.
    async live() { if (liveOff) throw new Error("Hollow Game's live Rojo server is stopped"); return [served(made.repo.projectPath).root]; },
    open(init) {
      const s = { init, uses: 0, most: 0, closed: false };
      servers.push(s);
      return {
        id: init.id,
        async use() { assert.ok(!s.closed, 'used after it closed'); s.uses++; s.most = Math.max(s.most, s.uses); let on = true; return async () => { if (on) { on = false; s.uses--; } }; },
        async scripts() { await listing?.(init.id); return served(init.projectFile).root; },
        async close() { s.closed = true; },
      };
    },
  };
  const open = async (args, before, callCtx) => {
    callCtx.room?.onClaimed?.();
    await callCtx.room?.beforeLaunch?.();
    callCtx.room?.onLaunched?.();
    const n = copies.size + 1;
    const target = `${args.machine ?? 'agent'}:copy${n}`;
    opened?.(n);
    await callCtx.codeFrom?.ready();
    const from = servers.find((s) => s.init.id === callCtx.codeFrom?.id);
    assert.ok(from?.uses > 0, "its server runs while the copy syncs");
    const scripts = new Map([...Object.entries(place).map(([p, source]) => [p, { class: 'ModuleScript', source }]), ...served(from.init.projectFile).scripts]);
    copies.set(target, { n, scripts, synced: callCtx.codeFrom.id, projectFile: from.init.projectFile });
    plant?.(scripts, n);
    return {
      ok: true, purpose: args.purpose, snapshot: { sha256: 'place-hash' }, rojo_sync: sync?.(n) ?? { synced: true, method: 'once', changes: { added: 1, updated: 0, removed: 0, unapplied: 0 } },
      opened: { ok: true, status: 'connected', target_studio_id: target },
    };
  };
  const s = setup({
    projects: made.projects, exports, open, dataDir, ...rest,
    studio(kind, target, code, dm) {
      const own = studio?.(kind, target, code, dm);
      if (own !== undefined) return own;
      const [, base, side = dm === 'Client' ? 'client1' : dm === 'Server' ? 'server' : 'edit'] = /^(.*?)(?:-(server|client\d+))?$/.exec(target);
      const copy = copies.get(base);
      if (kind === 'checkSources') {
        const seen = new Map([...copy.scripts].filter(([p]) => !side.startsWith('client') || !SERVER_ONLY.test(p)));
        if (side !== 'edit') inPlay?.(side, seen, copy.n, copy);
        return compared(code, seen, copy);
      }
      if (kind === 'overrides') {
        const at = 'ReplicatedStorage.Client.Settings';
        const was = copy.scripts.get(at).source;
        const now = `-- wrapped\n${was}`;
        copy.scripts.set(at, { class: 'ModuleScript', source: now });
        const short = (x) => sourceHash(x).slice(0, 16);
        return `OVERRIDES [{"Key":"Fast","Old":false}]\nWRAPPED ${JSON.stringify([{ Path: at.split('.'), Was: short(was), Now: short(now) }])}`;
      }
      if (kind === 'inject') {
        const tests = discoverTests(path.dirname(copy.projectFile), nodeFiles);
        const put = (p, m) => copy.scripts.set(p, { class: 'ModuleScript', source: m });
        put('ServerScriptService.PlayTest.Service', tests.harness.Service);
        for (const name of ['Controller', 'Runner']) put(`ReplicatedStorage.PlayTest.${name}`, tests.harness[name]);
        for (const m of tests.units) put(`ServerScriptService.PlayTest.Units.${m.name}`, m.source);
        for (const m of tests.serverSuites) put(`ServerScriptService.PlayTest.Suites.${m.name}`, m.source);
        for (const m of tests.clientSuites) put(`ReplicatedStorage.PlayTest.Suites.${m.name}`, m.source);
      }
      return undefined;
    },
  });
  const frozen = () => { const dir = path.join(dataDir, PLAYTESTS_SCRIPTED_EXPORTS_SUBDIR); return fs.existsSync(dir) ? fs.readdirSync(dir) : []; };
  const opens = () => s.calls.filter((c) => c.tool === 'open_test_copy');
  const ran = () => s.calls.filter((c) => ['units', 'request', 'multiStart', 'start_stop_play'].includes(c.tool));
  return { ...s, root, write, copies, servers, frozen, opens, ran };
}

test("a copy that holds exactly the run's code is tested, and the answer says which code that was", async () => {
  const w = world({ place: { 'Workspace.Model.Spin': 'return "spin"' } });
  const { shown, value } = await w.run({ project: 'Game' });
  assert.equal(shown.verdict, 'passed', shown.reason);
  assert.equal(w.opens().length, 1);
  assert.equal(w.copies.get('agent:copy1').synced, value.run, "synced from the run's own server");
  assert.ok(!w.calls.some((c) => c.tool === 'inject'), 'the sync brought the harness and tests too');
  // In Edit before anything runs, then the server and the client before the first suite.
  assert.deepEqual(w.checks.map((c) => c.datamodel), ['Edit', 'Server', 'Client']);
  const order = w.calls.map((c) => c.tool);
  assert.ok(w.checks[0].at <= order.indexOf('units'), 'before the unit tests');
  assert.ok(w.checks[2].at <= order.indexOf('request') && w.checks[1].at > order.indexOf('ready'), 'after boot, before the first suite');

  const { code } = shown;
  assert.equal(code.source, 'folder');
  assert.match(code.hash, /^[0-9a-f]{64}$/);
  assert.equal(code.place_file, 'place-hash');
  assert.equal(code.scripts.count, 10);
  assert.deepEqual(code.checked, {
    copies: 1, before_play: { confirmed: 10 }, server: { confirmed: 10 }, clients: { confirmed: 4, not_there: { ServerStorage: 6 } }, note: PLAYTESTS_SCRIPTED_CLIENT_SEES_TEXT,
  });
  assert.deepEqual([code.place_only.count, code.place_only.names], [1, ['Workspace.Model.Spin']], "a script only the place has, where the project leaves room, is stated");
  assert.match(code.place_only_list, /default\.place-scripts\.json/, 'and so is that the project has no list of them');
  assert.deepEqual(value.copies[0].code_check.place_only.scripts, [{ path: 'Workspace.Model.Spin', class: 'ModuleScript' }], 'the whole answer has every one, as the list takes them');

  assert.deepEqual([w.servers.length, w.servers[0].uses, w.servers[0].closed], [1, 0, true], 'its server ended');
  assert.deepEqual(w.frozen(), [], 'and its folder is gone');
});

const PLANTS = {
  'a broken file': [(s) => s.set('ServerStorage.Server.Round', { class: 'ModuleScript', source: 'return "half' }), /1 different: ServerStorage\.Server\.Round \(src\/Server\/Round\.luau\)/],
  'a missing file': [(s) => s.delete('ReplicatedStorage.Client.Hud'), /1 missing: ReplicatedStorage\.Client\.Hud \(src\/Client\/Hud\.luau\)/],
  'an extra script': [(s) => s.set('ServerStorage.Server.Old', { class: 'ModuleScript', source: 'return "old"' }), /1 extra: ServerStorage\.Server\.Old/],
  'a script of another kind': [(s) => s.set('ServerStorage.Server.Round', { class: 'Script', source: 'return "round"' }), /1 different: ServerStorage\.Server\.Round/],
};
for (const [what, [plant, said]] of Object.entries(PLANTS)) {
  test(`${what} in the copy: nothing runs, one fresh copy, then untested, naming it`, async () => {
    const w = world({ plant, machines: () => ['win', 'home'] });
    const { shown, value, result } = await w.run({ project: 'Game' });
    assert.equal(shown.verdict, 'untested');
    assert.equal(result.isError, true);
    assert.equal(shown.fault, 'gateway');
    assert.match(shown.reason, said);
    assert.deepEqual(w.ran(), [], 'no test ran');
    assert.equal(w.opens().length, 1 + PLAYTESTS_SCRIPTED_DELIVERY_REQUEUES);
    assert.equal(new Set(w.opens().map((c) => c.args.machine)).size, 2, 'the fresh copy is on another machine');
    assert.equal(value.requeued, 1);
    assert.equal(w.closed.length, w.opens().length);
    assert.deepEqual(w.frozen(), []);
  });

  test(`${what} in the first copy only: the fresh one is tested`, async () => {
    const w = world({ plant: (s, n) => { if (n === 1) plant(s); } });
    const { shown } = await w.run({ project: 'Game' });
    assert.equal(shown.verdict, 'passed', shown.reason);
    assert.equal(shown.requeued, 1);
    const [a, b] = [...w.copies.values()];
    assert.equal(a.synced, b.synced, 'the same frozen code');
    assert.ok(w.activity.list().some((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_DELIVERY_REQUEUES' && said.test(e.summary)), 'a Decision names it');
  });
}

test('files edited while the run goes never reach it, not even in the fresh copy of a requeue', async () => {
  const w = world({
    opened: (n) => {
      if (n !== 1) return;
      w.write('src/Server/Round.luau', 'return "edited"');
      w.write('src/Server/New.luau', 'return "new"');
      w.write('src/Server/Services/Core/PlayTest/Suites/Round.lua', 'return "edited suite"');
      w.write('src/Server/Services/Core/PlayTest/Suites/Late.lua', 'return "late suite"');
      fs.rmSync(path.join(w.root, 'src/Client/Hud.luau'));
    },
    plant: (s, n) => { if (n === 1) s.delete('ServerStorage.Server.Round'); },
  });
  const { shown, value } = await w.run({ project: 'Game' });
  assert.equal(shown.verdict, 'passed', shown.reason);
  assert.equal(shown.requeued, 1);
  const { scripts } = w.copies.get('agent:copy2');
  assert.equal(scripts.get('ServerStorage.Server.Round').source, 'return "round"');
  assert.equal(scripts.get('ServerStorage.Server.Services.Core.PlayTest.Suites.Round').source, 'return "Round"');
  assert.equal(scripts.get('ReplicatedStorage.Client.Hud').source, 'return "hud"');
  assert.ok(!scripts.has('ServerStorage.Server.New'));
  assert.deepEqual(value.suites.lines ?? [], []);
  assert.equal(value.suites.passed, 2, 'only the suites there were when it started');
  // The next run has them.
  const next = await w.run({ project: 'Game' });
  assert.notEqual(next.value.code.hash, value.code.hash);
  assert.equal(next.value.suites.passed, 3);
});

test('every copy of a run has the same code, and one server serves them', async () => {
  const w = world({ repo: { serverSuites: ['A', 'B', 'C'], clientSuites: ['D'] } });
  const { shown, value } = await w.run({ project: 'Game', copies: 2 });
  assert.equal(shown.verdict, 'passed', shown.reason);
  assert.equal(w.copies.size, 2);
  assert.equal(new Set([...w.copies.values()].map((c) => c.synced)).size, 1);
  assert.equal(w.servers.length, 1);
  assert.equal(value.code.checked.copies, 2);
});

test("a file missing from the source is the caller's: it answers before a copy opens", async () => {
  const w = world({ tree: { ...TREE, ServerScriptService: { Main: { $path: 'src/Gone' } } } });
  const { shown } = await w.run({ project: 'Game' });
  assert.deepEqual([shown.verdict, shown.fault], ['untested', 'yours']);
  assert.match(shown.reason, /src\/Gone/);
  assert.equal(w.opens().length, 0);
  assert.deepEqual(w.frozen(), []);
});

test("code Rojo cannot build opens no copy, and Rojo's reason comes back", async () => {
  const w = world();
  const s = w.feature;
  s.setHooks({ exports: { open: () => ({ id: 'x', use: async () => async () => {}, scripts: async () => { throw Object.assign(new Error('[ERROR rojo] bad meta file'), { fault: 'yours' }); }, close: async () => {} }) } });
  const { shown } = await w.run({ project: 'Game' });
  assert.deepEqual([shown.verdict, shown.fault], ['untested', 'yours']);
  assert.match(shown.reason, /bad meta file/);
  assert.equal(w.opens().length, 0);
});

test("a gateway that cannot serve the frozen code never tests the place's saved code instead", async () => {
  const w = world();
  w.feature.setHooks({ exports: undefined });
  const { shown } = await w.run({ project: 'Game' });
  assert.equal(shown.verdict, 'untested');
  assert.equal(w.opens().length, 0);
  assert.deepEqual(w.frozen(), []);
});

test('a sync that failed, was skipped, left changes out or never ran is a delivery fault: one fresh copy, then untested with the reason', async () => {
  const cases = [
    [{ synced: false, skipped: 'another sync holds it' }, /was skipped: another sync holds it/],
    [{ synced: true, method: 'once', changes: { added: 1, updated: 2, removed: 0, unapplied: 3 }, not_applied: 'ServerStorage.Server.Main' }, /3 of its changes could not be applied: ServerStorage\.Server\.Main/],
    [{ synced: false, error: 'Timed out connecting' }, /did not finish: Timed out connecting/],
  ];
  for (const [answer, why] of cases) {
    const w = world({ sync: () => answer });
    const { shown } = await w.run({ project: 'Game' });
    assert.deepEqual([shown.verdict, shown.fault], ['untested', 'gateway'], JSON.stringify(answer));
    assert.match(shown.reason, why);
    assert.equal(w.opens().length, 2);
    assert.deepEqual(w.ran(), []);
    assert.equal(w.closed.length, 2, 'both closed');
    assert.equal(w.feature.summary().running, 0);

    const once = world({ sync: (n) => (n === 1 ? answer : undefined) });
    const second = await once.run({ project: 'Game' });
    assert.deepEqual([second.shown.verdict, second.shown.requeued], ['passed', 1]);
  }
});

test('after boot: a server or client running other code, or a Play that did not come from the checked copy, stops the suites', async () => {
  const cases = [
    [(side, seen) => { if (side === 'server') seen.set('ServerStorage.Server.Round', { class: 'ModuleScript', source: 'other' }); }, /the server .*1 different: ServerStorage\.Server\.Round \(src\/Server\/Round\.luau\)/],
    [(side, seen) => { if (side === 'client1') seen.set('ReplicatedStorage.Client.Hud', { class: 'ModuleScript', source: 'other' }); }, /the client .*1 different: ReplicatedStorage\.Client\.Hud/],
    [(side, _seen, _n, copy) => { if (side === 'server') copy.stamp = 'run_other:x'; }, /does not come from the copy that was checked/],
  ];
  for (const [inPlay, said] of cases) {
    const w = world({ inPlay });
    const { shown, value } = await w.run({ project: 'Game' });
    assert.deepEqual([shown.verdict, shown.fault], ['untested', 'gateway'], String(said));
    assert.match(shown.reason, said);
    assert.equal(w.calls.filter((c) => c.tool === 'request').length, 0, 'no suite ran');
    assert.equal(w.opens().length, 2);
    assert.equal(value.units.passed, 2, 'the unit tests ran on code that was checked: they stand');
    assert.equal(w.calls.filter((c) => c.tool === 'units').length, 1, 'and are not run again');
  }
  // A script the game removes as it boots is stated, not a mismatch.
  const w = world({ inPlay: (_side, seen) => { seen.delete('ReplicatedStorage.Client.Hud'); } });
  const { shown } = await w.run({ project: 'Game' });
  assert.equal(shown.verdict, 'passed', shown.reason);
  assert.deepEqual(shown.code.checked.server, { confirmed: 9, not_there: { ReplicatedStorage: 1 } });
});

test('a copy that goes away while its code is checked, before Play or in it: another one runs the tests', async () => {
  for (const side of ['Edit', 'Server']) {
    const w = world({
      machines: () => ['win', 'home'],
      studio: (kind, target, _code, dm) => (kind === 'checkSources' && dm === side && w.copies.get(target).n === 1 ? text("could not run 'execute_luau': MCP error -32000: Connection closed", true) : undefined),
    });
    const { shown } = await w.run({ project: 'Game' });
    assert.deepEqual([shown.verdict, shown.requeued], ['passed', 1], `${side}: ${shown.reason}`);
    assert.equal(w.opens().length, 2);
  }
});

const DUEL = { repo: { serverSuites: ['Duel'], clientSuites: [] }, files: { 'src/Server/Services/Core/PlayTest/Suites/Duel.lua': '-- clients = 2\nreturn "duel"' } };
const states = (w) => w.checks.filter((c) => c.tool === 'codeState').map((c) => /local SET = "([^"]+)"/.exec(c.code)?.[1]).filter(Boolean);

test("a multi-client test's server and every client confirm the code before its suites are let go", async () => {
  const w = world(DUEL);
  const { shown } = await w.run({ project: 'Game', unit: false });
  assert.equal(shown.verdict, 'passed', shown.reason);
  assert.deepEqual(w.checks.filter((c) => c.tool === 'checkSources').map((c) => c.target), ['agent:copy1', 'agent:copy1-server', 'agent:copy1-client1', 'agent:copy1-client2']);
  assert.deepEqual(states(w), ['go']);
  assert.deepEqual(shown.code.checked.clients, { confirmed: 3, not_there: { ServerStorage: 6 } });
});

test('a multi-client test with one client on other code is ended before a suite runs', async () => {
  let ended = false;
  const w = world({
    ...DUEL, inPlay: (side, seen) => { if (side === 'client2') seen.set('ReplicatedStorage.Client.Hud', { class: 'ModuleScript', source: 'other' }); },
    // The test's server reports no case once it is told to stop (multi-server.luau).
    studio: (kind, _t, code) => {
      if (kind === 'codeState' && /local SET = "stop"/.test(code)) ended = true;
      if (kind === 'multiStart') ended = false;
      return kind === 'multiPoll' ? (ended ? JSON.stringify({ Ok: false, Seconds: 1, Clients: 2, Cases: [], Errors: [] }) : new Promise((r) => setTimeout(() => r('WAITING'), 1))) : undefined;
    },
  });
  const { shown } = await w.run({ project: 'Game', unit: false });
  assert.deepEqual([shown.verdict, shown.fault], ['untested', 'gateway'], JSON.stringify(shown));
  assert.match(shown.reason, /client 2 .*1 different: ReplicatedStorage\.Client\.Hud/);
  assert.deepEqual(states(w), ['stop', 'stop']);
  assert.equal(w.opens().length, 2);
});

test("a settings module the run overrides is the one difference that is meant to be; one that was not the run's code is a mismatch", async () => {
  const files = { 'src/Client/Settings.luau': 'return { Fast = false }' };
  const args = { project: 'Game', overrides: { Fast: true }, overrides_module: 'src/Client/Settings.luau' };
  const w = world({ files });
  const { shown, value } = await w.run(args);
  assert.equal(shown.verdict, 'passed', shown.reason);
  assert.equal(value.code.overridden, 'ReplicatedStorage.Client.Settings');
  const bad = world({ files, plant: (s) => s.set('ReplicatedStorage.Client.Settings', { class: 'ModuleScript', source: 'return { Fast = 1 }' }) });
  const r = await bad.run(args);
  assert.equal(r.shown.verdict, 'untested');
  assert.match(r.shown.reason, /1 different: ReplicatedStorage\.Client\.Settings/);
  assert.deepEqual(bad.ran(), []);
});

test("a project that does not map its tests gets them from the frozen code, and they are checked like the rest", async () => {
  const w = world({
    tree: { $className: 'DataModel', ServerStorage: { Server: { $path: 'src/Server/Round.luau' } }, ServerScriptService: { PlayTest: { $className: 'Folder' } }, ReplicatedStorage: { PlayTest: { $className: 'Folder' } } },
    opened: () => w.write('src/Server/Services/Core/PlayTest/Suites/Round.lua', 'return "edited suite"'),
  });
  const { shown } = await w.run({ project: 'Game' });
  assert.equal(shown.verdict, 'passed', shown.reason);
  const inject = w.calls.find((c) => c.tool === 'inject');
  assert.match(inject.args.code, /return "Round"/);
  assert.doesNotMatch(inject.args.code, /edited suite/);
  assert.equal(shown.code.checked.before_play.confirmed, 8);
});

test('a run that is cancelled, or whose tests fail, leaves no server and no frozen code', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const w = world({ turn: async () => { await gate; return text({ ok: true, status: 'granted', ticket: 'pt_1' }); } });
  const call = async (args) => JSON.parse((await w.feature.tools[0].handler(args, { intent: 'x', session: 's' })).content[0].text);
  const started = await call({ project: 'Game' });
  await until(() => w.calls.some((c) => c.tool === 'wait_for_playtest'));
  assert.equal(w.frozen().length, 1);
  await call({ project: 'Game', cancel: started.run });
  release();
  await until(() => w.feature.runs.list().every((r) => r.state !== 'running'));
  await w.feature.idle();
  assert.deepEqual([w.frozen(), w.servers.map((s) => [s.uses, s.closed])], [[], [[0, true]]]);

  const failing = world({ studio: (kind) => (kind === 'poll' ? 'not json' : undefined) });
  await failing.run({ project: 'Game' });
  assert.deepEqual([failing.frozen(), failing.servers.every((s) => s.closed && s.uses === 0)], [[], true]);
});

test('ref: a pushed branch merged with the newest main is what the copy holds; one that is not pushed opens nothing; it goes with no other source', async () => {
  const w = world();
  const main = onMain(w);
  const work = path.join(tmp(), 'work');
  git(w.root, 'worktree', 'add', '-b', 'feature', work, main);
  fs.writeFileSync(path.join(work, 'src/Client/Hud.luau'), 'return "branch"');
  git(work, 'commit', '-am', 'hud');
  git(work, 'push', 'origin', 'feature');
  w.write('src/Server/Round.luau', 'return "half done');
  const { shown } = await w.run({ project: 'Game', ref: 'feature' });
  assert.equal(shown.verdict, 'passed', shown.reason);
  const { scripts } = w.copies.get('agent:copy1');
  assert.deepEqual([scripts.get('ReplicatedStorage.Client.Hud').source, scripts.get('ServerStorage.Server.Round').source], ['return "branch"', 'return "round"']);
  assert.deepEqual([shown.code.source, shown.code.ref, shown.code.ref_commit], ['ref', 'feature', git(work, 'rev-parse', 'HEAD').toString().trim()]);
  const none = await w.run({ project: 'Game', ref: 'not-pushed' });
  assert.deepEqual([none.shown.verdict, none.shown.fault], ['untested', 'yours']);
  assert.match(none.shown.reason, /remote has no not-pushed: push it first/);
  for (const [args, said] of [[{ ref: 'feature', change: ['a.luau'] }, /without change/], [{ ref: 'feature', source_dir: work }, /without change/], [{ ref: 'feature', project: 'all' }, /one project, not 'all'/], [{ ref: ' ' }, /ref is empty/], [{ linked_refs: { a: 'b' } }, /goes with ref/]]) {
    const refused = await w.run({ project: 'Game', ...args });
    assert.equal(refused.shown.verdict, 'refused', JSON.stringify(args));
    assert.match(refused.shown.error ?? refused.shown.reason, said);
  }
  assert.equal(w.opens().length, 1);
});

test('codeAt (a test copy at a ref): served until it is closed, and then nothing of it is left', async () => {
  const w = world();
  const main = onMain(w);
  const at = await w.feature.codeAt('Game', { ref: 'main', linkedRefs: {} });
  assert.equal(at.code.ref_commit, main);
  assert.ok(fs.existsSync(path.join(at.repoDir, 'src/Server/Round.luau')));
  await at.ready();
  await at.close();
  assert.equal(fs.existsSync(at.repoDir), false);
  await assert.rejects(w.feature.codeAt('Game', { ref: 'nope', linkedRefs: {} }), (e) => e.fault === 'yours' && /remote has no nope/.test(e.message));
});

test('change and source_dir name one game, one at a time, and change lists files', async () => {
  const w = world();
  for (const [args, said] of [
    [{ change: ['a.luau'], source_dir: 'x' }, /not both/], [{ project: 'all', change: ['a.luau'] }, /one project, not 'all'/], [{ change: [] }, /lists the files/], [{ change: [' '] }, /lists the files/], [{ source_dir: ' ' }, /is empty/],
  ]) {
    const { shown } = await w.run({ project: 'Game', ...args });
    assert.equal(shown.verdict, 'refused', JSON.stringify(args));
    assert.match(shown.error ?? shown.reason, said);
  }
  assert.equal(w.opens().length, 0);
});

const git = (cwd, ...args) => execFileSync('git', args, { cwd, windowsHide: true, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'a', GIT_AUTHOR_EMAIL: 'a@b.c', GIT_COMMITTER_NAME: 'a', GIT_COMMITTER_EMAIL: 'a@b.c' } }).trim();
/** Puts a world's project folder on main, as it is; answers the commit. */
function onMain(w) {
  const origin = tmp();
  git(origin, 'init', '--bare', '-b', 'main');
  git(w.root, 'init', '-b', 'main');
  git(w.root, 'add', '-A');
  git(w.root, 'commit', '-m', 'one');
  git(w.root, 'remote', 'add', 'origin', origin);
  git(w.root, 'push', 'origin', 'main');
  return git(w.root, 'rev-parse', 'HEAD');
}

/** A staged folder: a changed file, and a model that goes under one of the project's folders. */
function stagedWorld(o = {}) {
  const inserted = [];
  const models = { readModelFile: (file) => ({ bytes: fs.readFileSync(file) }), insertModels: async (target, list) => { inserted.push({ target, list }); return o.problem?.(inserted.length) ?? null; } };
  const w = world({ models, ...o });
  onMain(w);
  w.write('src/Client/Hud.luau', 'return "half done');
  const staged = tmp();
  const put = (rel, text) => { fs.mkdirSync(path.dirname(path.join(staged, rel)), { recursive: true }); fs.writeFileSync(path.join(staged, rel), text); };
  put('src/src/Server/Round.luau', 'return "staged"');
  put('Shop.rbxmx', '<roblox version="4"><Item class="Folder" referent="R0"><Properties><string name="Name">Shop</string></Properties></Item></roblox>');
  put('staged.json', JSON.stringify({ code: 'src', models: [{ file: 'Shop.rbxmx', parent: 'ReplicatedStorage.Client', roots: 'Shop', instances: 1, replace: true }] }));
  return { ...w, staged, put, inserted };
}

test("staged_dir: the copy gets the folder's code and models before anything is checked, and the answer says what it took", async () => {
  const w = stagedWorld();
  const { shown, value } = await w.run({ project: 'Game', staged_dir: w.staged });
  assert.equal(shown.verdict, 'passed', shown.reason);
  const { scripts } = w.copies.get('agent:copy1');
  assert.deepEqual([scripts.get('ServerStorage.Server.Round').source, scripts.get('ReplicatedStorage.Client.Hud').source], ['return "staged"', 'return "hud"'], "the folder's code on main, not the project folder's unfinished work");
  assert.deepEqual(w.inserted.map((i) => [i.target, i.list.map((m) => [m.name, m.bytes.length > 0])]), [['agent:copy1', [['Shop.rbxmx', true]]]]);
  const order = w.calls.map((c) => c.tool);
  assert.ok(order.indexOf('modelsStage') >= 0 && order.indexOf('modelsStage') < order.indexOf('modelsPlace') && w.checks[0].at > order.indexOf('modelsPlace'), 'boxes, then their places, then the check');
  assert.equal(shown.code.source, 'staged_dir');
  assert.deepEqual(shown.code.staged.models.map((m) => [m.file, m.parent, m.instances]), [['Shop.rbxmx', 'ReplicatedStorage.Client', 1]]);
  assert.deepEqual(value.copies[0].staged_models, [{ file: 'Shop.rbxmx', parent: 'ReplicatedStorage.Client', replaced: 1 }]);
});

test("staged_dir: models that did not reach a copy get a fresh one; ones its place does not take are the caller's, in one copy", async () => {
  const once = stagedWorld({ problem: (n) => (n === 1 ? 'Shop.rbxmx: the link dropped' : null) });
  const again = await once.run({ project: 'Game', staged_dir: once.staged });
  assert.equal(again.shown.verdict, 'passed', again.shown.reason);
  assert.equal(once.opens().length, 2);

  const taken = stagedWorld({ studio: (kind) => (kind === 'modelsPlace' ? text('MODELS_ERROR Shop.rbxmx: ReplicatedStorage.Client has 2 children named Assets') : undefined) });
  const { shown } = await taken.run({ project: 'Game', staged_dir: taken.staged });
  assert.deepEqual([shown.verdict, shown.fault], ['untested', 'yours']);
  assert.match(shown.reason, /Shop\.rbxmx: ReplicatedStorage\.Client has 2 children named Assets/);
  assert.deepEqual([taken.opens().length, taken.ran()], [1, []]);
});

test('staged_dir is refused at once with source_dir, as a relative path, or without its list', async () => {
  const w = stagedWorld();
  for (const [args, said] of [[{ staged_dir: w.staged, source_dir: w.root }, /not both/], [{ staged_dir: 'staged' }, /full path/], [{ staged_dir: tmp() }, /staged\.json/], [{ project: 'all', staged_dir: w.staged }, /one project, not 'all'/]]) {
    const { shown } = await w.run({ project: 'Game', ...args });
    assert.equal(shown.verdict, 'refused', JSON.stringify(args));
    assert.match(shown.error ?? shown.reason, said);
  }
  assert.equal(w.opens().length, 0);
});

test("change and source_dir: the newest main plus only the files named; the folder's other unfinished work is not tested", async () => {
  const w = world();
  const main = onMain(w);
  w.write('src/Server/Round.luau', 'return "mine"');
  w.write('src/Client/Hud.luau', 'return "half done');
  const { shown } = await w.run({ project: 'Game', change: ['src/Server/Round.luau'] });
  assert.equal(shown.verdict, 'passed', shown.reason);
  const { scripts } = w.copies.get('agent:copy1');
  assert.equal(scripts.get('ServerStorage.Server.Round').source, 'return "mine"');
  assert.equal(scripts.get('ReplicatedStorage.Client.Hud').source, 'return "hud"');
  assert.equal(shown.code.source, 'change');
  assert.deepEqual(shown.code.main, { branch: 'main', commit: main });

  // source_dir: a worktree's own files, not the project folder's; a conflict opens nothing.
  const work = path.join(tmp(), 'work');
  git(w.root, 'worktree', 'add', '-b', 'feature', work, main);
  fs.writeFileSync(path.join(work, 'src/Client/Hud.luau'), 'return "worktree"');
  const tree = await w.run({ project: 'Game', source_dir: work });
  assert.equal(tree.shown.verdict, 'passed', tree.shown.reason);
  assert.equal(w.copies.get('agent:copy2').scripts.get('ReplicatedStorage.Client.Hud').source, 'return "worktree"');
  assert.equal(w.copies.get('agent:copy2').scripts.get('ServerStorage.Server.Round').source, 'return "round"');
  assert.deepEqual([tree.shown.code.source, tree.shown.code.main, tree.shown.code.source_commit], ['source_dir', { branch: 'main', commit: main }, main]);
  git(w.root, 'commit', '-am', 'two');
  git(w.root, 'push', 'origin', 'main');
  const clash = await w.run({ project: 'Game', source_dir: work });
  assert.deepEqual([clash.shown.verdict, clash.shown.fault], ['untested', 'yours']);
  assert.match(clash.shown.reason, /conflicts to resolve first: src\/Client\/Hud\.luau/);
  assert.equal(w.opens().length, 2, 'no copy opened for it');

  const missing = await w.run({ project: 'Game', change: ['src/Server/Nope.luau'] });
  assert.deepEqual([missing.shown.verdict, missing.shown.fault], ['untested', 'yours']);
  assert.match(missing.shown.reason, /Nope\.luau/);
  assert.equal(w.opens().length, 2, 'nor for that');
});

// A script saved in the place itself: old code nobody's project has. A project that lists the ones it expects is stopped by any other.
const LIST = 'default.place-scripts.json';
const listing = (...scripts) => JSON.stringify({ scripts });
const SPIN = { path: 'Workspace.Model.Spin', class: 'ModuleScript' };
const PLACE = { 'Workspace.Model.Spin': 'return "spin"' };

test("a script only the place has that is not on the project's list: untested, naming it, and no second copy", async () => {
  for (const [what, place, list, said] of [
    ['a stale script on a service', { ...PLACE, 'ServerScriptService.OldRound': 'return "old"' }, listing(SPIN), /1 .*ServerScriptService\.OldRound \(ModuleScript\)/],
    ['an empty list', PLACE, listing(), /1 .*Workspace\.Model\.Spin \(ModuleScript\)/],
    ['another class', PLACE, listing({ ...SPIN, class: 'Script' }), /1 .*Workspace\.Model\.Spin \(ModuleScript\)/],
  ]) {
    const w = world({ place, files: { [LIST]: list }, machines: () => ['win', 'home'] });
    const { shown, result } = await w.run({ project: 'Game' });
    assert.deepEqual([shown.verdict, result.isError, shown.fault], ['untested', true, 'yours'], what);
    assert.match(shown.reason, said, what);
    assert.match(shown.reason, /default\.place-scripts\.json/, what);
    assert.deepEqual(w.ran(), [], what);
    assert.equal(w.opens().length, 1, 'another copy of the same place would hold it too');
    assert.equal(w.closed.length, 1);
    assert.deepEqual(w.frozen(), []);
  }
});

// The place is saved with what the live sync had put in it: work in the project folder that is not in the run's code. A
// folder whose own settings keep what Rojo does not know (init.meta.json) still has it after the copy's own sync.
const KEEPS = { [LIST]: listing(SPIN), 'src/Server/Util/init.meta.json': '{ "ignoreUnknownInstances": true }', 'src/Server/Util/Old.luau': 'return "old"' };
const UTIL = 'ServerStorage.Server.Util';

test("the live folder's scripts that are not in the run's code are taken out of the copy before the check, and named", async () => {
  for (const [what, { place, live = {}, gone = [], opened = {}, dropped = [] }, removed] of [
    ['a new file', { place: { [`${UTIL}.Club`]: 'return "club"' }, live: { 'Util/Club.luau': 'return "club"' } }, ['Club']],
    ['one saved again since', { place: { [`${UTIL}.Club`]: 'return "club"' }, live: { 'Util/Club.luau': 'return "club 2"' } }, ['Club']],
    ['a renamed file', { place: { [`${UTIL}.Newer`]: 'return "old"' }, live: { 'Util/Newer.luau': 'return "old"' }, gone: ['Util/Old.luau'] }, ['Newer']],
    ['a deleted file: the run has it, and brings it', { place: {}, gone: ['Util/Old.luau'] }, []],
    ['one with children', { place: { [`${UTIL}.Club`]: 'return "club"', [`${UTIL}.Club.Dance`]: 'return "dance"' }, live: { 'Util/Club/init.luau': 'return "club"', 'Util/Club/Dance.luau': 'return "dance"' } }, ['Club', 'Club.Dance']],
    ['one written as the run waits, which may be on main by now', { place: { [`${UTIL}.Late`]: 'return "late"' }, opened: { 'Util/Late.luau': 'return "late"' } }, ['Late']],
    ['one deleted since the place was saved', { place: { [`${UTIL}.Brief`]: 'return "brief"' }, live: { 'Util/Brief.luau': 'return "brief"' }, dropped: ['Util/Brief.luau'] }, ['Brief']],
  ]) {
    const w = world({ place: { ...PLACE, ...place }, files: KEEPS, opened: () => { for (const [rel, source] of Object.entries(opened)) w.write(`src/Server/${rel}`, source); for (const rel of dropped) fs.rmSync(path.join(w.root, 'src/Server', rel)); } });
    onMain(w);
    for (const [rel, source] of Object.entries(live)) w.write(`src/Server/${rel}`, source);
    for (const rel of gone) fs.rmSync(path.join(w.root, 'src/Server', rel));
    w.write('src/Server/Round.luau', 'return "mine"');
    const { shown, value } = await w.run({ project: 'Game', change: ['src/Server/Round.luau'] });
    assert.equal(shown.verdict, 'passed', `${what}: ${shown.reason}`);
    const names = removed.map((n) => `${UTIL}.${n} (ModuleScript)`);
    assert.deepEqual(shown.code.removed, names.length ? { count: names.length, names: names.join(', '), why: PLAYTESTS_SCRIPTED_REMOVED_TEXT } : undefined, what);
    assert.deepEqual((value.copies[0].code_check.removed?.names ?? []).sort(), names, what);
    const { scripts } = w.copies.get('agent:copy1');
    for (const n of removed) assert.ok(!scripts.has(`${UTIL}.${n}`), `${what}: ${n} is gone from the copy`);
    assert.equal(scripts.get(`${UTIL}.Old`).source, 'return "old"', what);
    assert.equal(shown.code.place_only.count, 1, "the place's own script is still there, and still counted");
  }
});

test('a script neither the run\'s code nor the live folder has still stops the run, and keeps one of the folder\'s that holds it', async () => {
  const club = { 'src/Server/Util/Club.luau': 'return "club"' };
  for (const [what, place, said, more = {}] of [
    ['beside one of the folder\'s', { [`${UTIL}.Club`]: 'return "club"', [`${UTIL}.Stale`]: 'return "?"' }, /has 1 script that .*: ServerStorage\.Server\.Util\.Stale \(ModuleScript\)/],
    ['inside one of the folder\'s', { [`${UTIL}.Club`]: 'return "club"', [`${UTIL}.Club.Stale`]: 'return "?"' }, /has 2 scripts that .*Util\.Club\.Stale \(ModuleScript\), .*Util\.Club \(ModuleScript\)/],
    ['the live sync is off, so nobody knows', { [`${UTIL}.Club`]: 'return "club"' }, /has 1 script that .*Util\.Club .*could not be told apart from these: .*is stopped/, { liveOff: true }],
  ]) {
    const w = world({ place: { ...PLACE, ...place }, files: KEEPS, ...more });
    onMain(w);
    for (const [rel, source] of Object.entries(club)) w.write(rel, source);
    w.write('src/Server/Round.luau', 'return "mine"');
    const { shown } = await w.run({ project: 'Game', change: ['src/Server/Round.luau'] });
    assert.deepEqual([shown.verdict, shown.fault], ['untested', 'yours'], what);
    assert.match(shown.reason, said, what);
    assert.deepEqual(w.ran(), [], what);
  }
});

test("a script the project lists as the place's own is never taken out, also when the live folder has one like it", async () => {
  const own = { path: `${UTIL}.Rig`, class: 'ModuleScript' };
  const w = world({ place: { ...PLACE, [own.path]: 'return "rig"' }, files: { ...KEEPS, [LIST]: listing(SPIN, own) } });
  onMain(w);
  w.write('src/Server/Util/Rig.luau', 'return "rig"');
  w.write('src/Server/Round.luau', 'return "mine"');
  const { shown } = await w.run({ project: 'Game', change: ['src/Server/Round.luau'] });
  assert.equal(shown.verdict, 'passed', shown.reason);
  assert.equal(shown.code.removed, undefined);
  assert.equal(shown.code.place_only.count, 2);
});

test("scripts only the place has that are all on the project's list: tested, and the answer names the list and what it lists that is gone", async () => {
  const w = world({ place: PLACE, files: { [LIST]: listing(SPIN, { path: 'Workspace.Model.Gone', class: 'Script' }) } });
  const { shown } = await w.run({ project: 'Game' });
  assert.equal(shown.verdict, 'passed', shown.reason);
  assert.deepEqual(shown.code.place_only_list, { file: LIST, scripts: 2 });
  assert.deepEqual([shown.code.place_only.count, shown.code.place_only.not_there], [1, { count: 1, names: ['Workspace.Model.Gone (Script)'] }]);
});

test("a mistake in the project's list of place-only scripts answers before a copy opens", async () => {
  const w = world({ place: PLACE, files: { [LIST]: '{ "scripts": [{ "path": "Workspace.Model.Spin" }] }' } });
  const { shown } = await w.run({ project: 'Game' });
  assert.deepEqual([shown.verdict, shown.fault], ['untested', 'yours']);
  assert.match(shown.reason, /default\.place-scripts\.json.*entry 1/);
  assert.equal(w.opens().length, 0);
});

test('the list is part of the frozen code: one saved while the run goes is the next run\'s', async () => {
  const w = world({ place: PLACE, files: { [LIST]: listing(SPIN) }, opened: () => w.write(LIST, listing()) });
  const first = await w.run({ project: 'Game' });
  assert.equal(first.shown.verdict, 'passed', first.shown.reason);
  const second = await w.run({ project: 'Game' });
  assert.equal(second.shown.verdict, 'untested');
  assert.notEqual(second.value.code?.hash, first.value.code.hash);
});

/** A game with a dead folder link in its code, and three runs of it holding every slot: free[i]() lets one end. */
async function unquiet({ full = true, values = {}, ...o } = {}) {
  const free = [];
  let open = false;
  const w = world({
    ...o, values: { global: values },
    turn: async () => { if (!open && free.length < 3 && full) await new Promise((r) => free.push(r)); return text({ ok: true, status: 'granted', ticket: 'pt_1' }); },
  });
  const going = full ? [0, 1, 2].map((i) => w.run({ project: 'Game', suites: ['Round'] }, { intent: `run ${i}` })) : [];
  await until(() => free.length === going.length);
  const at = path.join(w.root, 'src/Server/Framework');
  const to = path.join(w.root, 'elsewhere');
  fs.mkdirSync(to);
  fs.symlinkSync(to, at, process.platform === 'win32' ? 'junction' : 'dir');
  fs.rmdirSync(to);
  const start = async (args, session = 'mine') => JSON.parse((await w.feature.tools[0].handler({ project: 'Game', suites: ['Round'], ...args }, { session, intent: 'waits' })).content[0].text);
  /** Its answer once it has ended (the fake clock makes playtest_result's own wait no wait). */
  const result = async (run) => {
    for (;;) {
      const a = JSON.parse((await w.feature.tools.find((t) => t.name === 'playtest_result').handler({ run, wait_seconds: 0 }, { session: 'mine' })).content[0].text);
      if (a.verdict) return a;
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  return { w, free, start, result, put: () => { w.write('elsewhere/Knit.lua', 'return "knit"'); }, async end() { open = true; for (const f of free) f(); await Promise.all(going); } };
}

test('a folder that is not quiet yet keeps its place in line, and the answer says first when a suite it asked for changed meanwhile', async () => {
  const u = await unquiet();
  const a = await u.start({});
  assert.equal(a.state, 'queued');
  assert.equal(a.queue.position, 1);
  assert.match(a.doing, /not quiet yet: src\/Server\/Framework \(a link to nothing: .*elsewhere.*waiting in line for a test copy: next/);
  assert.equal(u.w.opens().length, 3);
  u.w.write('src/Server/Services/Core/PlayTest/Suites/Round.lua', 'return "Round, edited"');
  u.w.write('src/Server/Other.luau', 'return "other"');
  u.put();
  await until(() => u.w.servers.length === 4);
  const b = await u.start({});
  assert.equal(b.queue.position, 2, 'one that comes later is behind it');
  u.free[0]();
  await until(() => u.w.opens().length >= 4);
  assert.equal(u.w.opens()[3].callCtx.codeFrom.id, a.run, 'the slot that frees is its');
  await u.end();
  const done = await u.result(a.run);
  assert.equal(done.verdict, 'passed', done.reason);
  assert.match(done.asked_changed, /^suite Round changed after this run was asked for: it tested the project folder as it was at \d\d:\d\d:\d\d UTC/);
  assert.ok(Object.keys(done).indexOf('asked_changed') < Object.keys(done).indexOf('suites'), 'before what it found');
  assert.equal(done.code.changed_since_call.count, 3);
  assert.match(done.code.changed_since_call.names, /Knit\.lua.*Other\.luau.*Round\.lua/);
  assert.equal(done.code.changed_files, undefined);
  const other = await u.result(b.run);
  assert.equal(other.asked_changed, undefined, 'nothing changed since that one was asked for');
  assert.equal(other.code.changed_since_call, undefined);
});

test('a run whose code took longer to read joins the line at the place it was asked for, before a newer run that was ready sooner', async () => {
  let slow = null;
  let go;
  const read = new Promise((r) => { go = r; });
  const u = await unquiet({ listing: (id) => (id === slow ? read : undefined) });
  u.put();
  const before = new Set(u.w.feature.runs.list().map((r) => r.id));
  const older = u.start({});
  slow = u.w.feature.runs.list().find((r) => !before.has(r.id)).id;
  await until(() => u.w.servers.length === 4);
  const newer = await u.start({});
  assert.equal(newer.queue.position, 1, 'the older one is not in line yet');
  go();
  assert.equal((await older).run, slow);
  await until(() => u.w.feature.summary().inLine === 2);
  const state = async (run) => JSON.parse((await u.w.feature.tools.find((t) => t.name === 'playtest_result').handler({ run, wait_seconds: 0 }, { session: 'mine' })).content[0].text);
  assert.deepEqual([(await state(slow)).queue.position, (await state(newer.run)).queue.position], [1, 2]);
  u.free[0]();
  await until(() => u.w.opens().length >= 4);
  assert.equal(u.w.opens()[3].callCtx.codeFrom.id, slow, 'the slot that frees is the older one\'s');
  await u.end();
  for (const run of [slow, newer.run]) assert.equal((await u.result(run)).verdict, 'passed');
});

test('a folder still not quiet as a machine is free ends untested, opens nothing and leaves its slot to the next', async () => {
  const u = await unquiet({ full: false, values: { 'playtests.scripted.settleSeconds': 0 } });
  const done = await u.w.run({ project: 'Game' });
  assert.equal(done.shown.verdict, 'untested');
  assert.match(done.shown.reason, /Framework \(a link to nothing: /);
  assert.equal(u.w.opens().length, 0);
  assert.deepEqual([u.w.feature.summary().running, u.w.feature.summary().inLine], [0, 0]);
  u.put();
  assert.equal((await u.w.run({ project: 'Game' })).shown.verdict, 'passed');
});

test('a run waiting for its folder is cancelled like any other in line', async () => {
  const u = await unquiet();
  const a = await u.start({});
  const said = JSON.parse((await u.w.feature.tools[0].handler({ project: 'Game', cancel: a.run }, { session: 'mine' })).content[0].text);
  assert.equal(said.cancelled, 'queued', JSON.stringify(said));
  assert.match((await u.result(a.run)).reason, /^Cancelled by the session/);
  assert.equal(u.w.feature.summary().inLine, 0);
  await u.end();
  assert.deepEqual(u.w.frozen(), []);
});

test("the module a run overrides changed while its folder was not quiet: said first", async () => {
  const u = await unquiet({ full: false, files: { 'src/Client/Settings.luau': 'return { Fast = false }' } });
  const run = u.w.run({ project: 'Game', overrides_module: 'src/Client/Settings.luau', overrides: { Fast: true } });
  await until(() => u.w.feature.summary().inLine === 1);
  u.w.write('src/Client/Settings.luau', 'return { Fast = false, Slow = 1 }');
  u.put();
  const { shown } = await run;
  assert.equal(shown.verdict, 'passed', shown.reason);
  assert.match(shown.asked_changed, /^overrides_module src\/Client\/Settings\.luau changed after/);
});
