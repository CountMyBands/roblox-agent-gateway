// run_playtest runs still in line stay there through an update, a crash and a restart (src/features/scripted: index.js
// noteHeld, resume; sources.js revive): one gateway stops, the next starts on the same data folder and goes on with them.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PLAYTESTS_SCRIPTED_EXPORTS_SUBDIR, PLAYTESTS_SCRIPTED_KEPT_FORMAT, PLAYTESTS_SCRIPTED_KEPT_FORMAT_PLAIN, PLAYTESTS_SCRIPTED_RUNS_FILE } from '../src/constants/playtests.js';
import { oneProject, setup, text, textOf, tmp } from './scripted-fakes.mjs';

const until = async (cond, what = '') => { const by = Date.now() + 60_000; while (!cond()) { if (Date.now() > by) throw new Error(`still waiting: ${what || cond}`); await new Promise((r) => setTimeout(r, 3)); } };
const SUITES = 'src/Server/Services/Core/PlayTest/Suites';

/** One gateway on a data folder. full: its first runs hold every slot until end(). */
function gateway({ root = tmp(), dataDir = tmp(), ids = 'a', projects = oneProject(root).projects, ...o } = {}) {
  const gates = [];
  let open = false;
  let updating = false;
  const s = setup({ projects, dataDir, ids, turn: async () => { if (!open) await new Promise((r) => gates.push(r)); return text({ ok: true, status: 'granted', ticket: 'pt_1' }); }, ...o });
  s.feature.setHooks({ updatePending: () => updating });
  const call = async (args, ctx = {}) => JSON.parse(textOf(await s.feature.tools[0].handler({ project: 'Game', ...args }, { session: 'mine', ...ctx })));
  const g = {
    s, root, dataDir, projects, gates, call,
    opened: () => s.calls.filter((c) => c.tool === 'open_test_copy').map((c) => c.args.purpose),
    record: (id) => s.feature.runs.list().find((r) => r.id === id),
    async fill() { for (const i of [0, 1, 2]) { await call({ copies: 1 }, { intent: `first ${i}` }); await until(() => gates.length > i, `run ${i} has its turn`); } },
    end() { open = true; for (const go of gates.splice(0)) go(); },
    hold(on = true) { updating = on; if (on) s.feature.updateHeld(); else s.feature.machinesChanged(); },
    async result(id) { await until(() => g.record(id)?.state !== 'running', `${id} ends`); return call({ result_of: id }); },
    /** The update stops the app once nothing with a copy goes on. */
    async stop() { await until(() => !s.feature.detached().length, 'nothing holds the update'); s.feature.drain(); await s.feature.stop(); },
    kept: () => JSON.parse(fs.readFileSync(path.join(g.dataDir, PLAYTESTS_SCRIPTED_RUNS_FILE), 'utf8')),
    folder: (id) => path.join(g.dataDir, PLAYTESTS_SCRIPTED_EXPORTS_SUBDIR, id),
  };
  return g;
}
/** The next gateway, on the same project and data. */
const next = async (g, o = {}) => { const n = gateway({ root: g.root, dataDir: g.dataDir, projects: g.projects, ids: 'b', ...o }); await n.s.feature.start(); return n; };

test('an update that is called off: runs in line took no copy, nothing ended, and they go on in their order', async () => {
  const g = gateway();
  await g.fill();
  const a = await g.call({}, { intent: 'A' });
  const b = await g.call({}, { intent: 'B' });
  await until(() => Object.keys(g.kept().waiting).length === 2);
  g.hold();
  assert.equal(g.s.feature.detached().length, 3, 'only runs with a copy hold the update');
  assert.ok(!g.s.feature.detached().some((t) => t.includes(a.run) || t.includes(b.run)));
  assert.match((await g.call({ result_of: a.run, wait_seconds: 0 })).doing, /waiting for a gateway update to finish; this run keeps its place and its code/);
  g.end();
  await until(() => !g.s.feature.detached().length);
  assert.equal(g.opened().length, 3, 'slots are free, and no run in line takes one');
  assert.equal(g.s.feature.summary().inLine, 2);
  g.hold(false);
  const done = await g.result(a.run);
  assert.equal(done.verdict, 'passed', done.reason);
  assert.match(done.held_in_line ?? 'none', /^none$|waited \d+ s for a gateway update/);
  assert.equal((await g.result(b.run)).verdict, 'passed');
  assert.deepEqual(g.opened().slice(3), ['A', 'B']);
});

test('the next gateway goes on with them: same id, their order, ahead of new calls, on the code they were asked to test', async () => {
  const g = gateway();
  await g.fill();
  const a = await g.call({ idempotency_key: 'key-a' }, { intent: 'A' });
  const b = await g.call({ suites: ['Round'] }, { intent: 'B' });
  await until(() => Object.keys(g.kept().waiting).length === 2);
  g.hold();
  g.end();
  await g.stop();
  assert.equal(g.record(a.run).state, 'running');
  fs.writeFileSync(path.join(g.root, SUITES, 'Late.lua'), 'return "late"');

  const n = await next(g);
  const c = await n.call({}, { intent: 'C' });
  n.end();
  const [ra, rb, rc] = [await n.result(a.run), await n.result(b.run), await n.result(c.run)];
  assert.deepEqual([ra.verdict, rb.verdict, rc.verdict], ['passed', 'passed', 'passed'], JSON.stringify([ra.reason, rb.reason]));
  assert.deepEqual(n.opened(), ['A', 'B', 'C']);
  assert.equal(rc.suites.passed, ra.suites.passed + 1, 'a suite added since is the new run\'s alone');
  assert.match(ra.held_in_line, /^This run (waited \d+ s for a gateway update|was still in line when the gateway restarted, and went on at \d\d:\d\d:\d\d UTC); its code is the project as it was at \d\d:\d\d:\d\d UTC, \d+ min before its copy opened$/);
  assert.equal(rc.held_in_line, undefined);
  assert.equal((await n.call({ idempotency_key: 'key-a' })).run, a.run, 'its key still finds it');
  assert.deepEqual(n.kept().waiting, {});
  await n.s.feature.idle();
  assert.deepEqual(fs.readdirSync(path.join(n.dataDir, PLAYTESTS_SCRIPTED_EXPORTS_SUBDIR)), []);
});

test('a call that waits for its run gets its state as the update waits, so it never holds the update; playtest_result as the gateway stops', async () => {
  const g = gateway();
  await g.fill();
  const waiting = g.call({ async: false }, { intent: 'A' });
  await until(() => g.s.feature.summary().inLine === 1 && Object.keys(g.kept().waiting).length === 1);
  g.hold();
  const state = await waiting;
  assert.equal(state.state, 'queued');
  assert.match(state.next, /playtest_result/);
  let collected = null;
  const collect = g.call({ result_of: state.run, wait_seconds: 300 }).then((r) => { collected = r; });
  g.end();
  await until(() => !g.s.feature.detached().length);
  g.s.feature.drain();
  await collect;
  assert.equal(collected.state, 'queued');
});

test('a run in line is cancelled while the update waits, and in the next gateway, by its own session only', async () => {
  const g = gateway();
  await g.fill();
  const [a, b] = [await g.call({}, { intent: 'A' }), await g.call({}, { intent: 'B' })];
  await until(() => Object.keys(g.kept().waiting).length === 2);
  g.hold();
  assert.equal((await g.call({ cancel: a.run })).cancelled, 'queued');
  assert.match((await g.result(a.run)).reason, /^Cancelled/);
  g.end();
  await g.stop();
  // Its slots are taken there: B waits.
  let full = true;
  const n = await next(g, { machines: () => ['agent'], others: () => (full ? 99 : 0), clients: { sessions: new Map([['mine', {}], ['other', {}]]), list: () => [] } });
  assert.equal(n.record(a.run).state, 'untested', 'cancelled stays cancelled');
  await until(() => n.s.feature.summary().inLine === 1);
  assert.equal((await n.call({ cancel: b.run }, { session: 'other' })).verdict, 'refused');
  assert.equal((await n.call({ cancel: b.run })).cancelled, 'queued');
  assert.match((await n.result(b.run)).reason, /^Cancelled/);
  full = false;
  assert.deepEqual(n.opened(), []);
});

// 2027-01-02 04:11Z: an agent's session had changed, and it could not end the runs it had started itself.
test('an agent whose session changed ends its own run in line with the key it started it with, before and after a restart; another agent can not, and is never shown the key', async () => {
  const g = gateway();
  await g.fill();
  const [a, b] = [await g.call({ idempotency_key: 'key-a' }, { intent: 'A' }), await g.call({ idempotency_key: 'key-b' }, { intent: 'B' })];
  await until(() => Object.keys(g.kept().waiting).length === 2);
  const end = async (x, args, session) => JSON.parse(textOf(await x.s.feature.tools[1].handler({ cancel: true, ...args }, { session })));
  for (const args of [{ run: a.run }, { run: a.run, idempotency_key: 'key-b' }]) {
    const refused = await end(g, args, 'other');
    assert.equal(refused.verdict, 'refused');
    assert.equal(refused.error, `Only the session that started ${a.run} may cancel it. If it is your run, send the idempotency_key you started it with.`);
  }
  // Everything another agent can read: a run's state, the same key with other arguments, the list of runs, History.
  const seen = [await g.call({ result_of: a.run, wait_seconds: 0 }, { session: 'other' }), await g.call({ idempotency_key: 'key-a', suites: ['Round'] }), g.s.feature.runs.list(), g.s.activity.list()];
  assert.doesNotMatch(JSON.stringify(seen), /key-[ab]/);
  assert.equal((await end(g, { run: a.run, idempotency_key: 'key-a' }, 'mine-again')).cancelled, 'queued');
  assert.match((await g.result(a.run)).reason, /^Cancelled/);
  g.hold();
  g.end();
  await g.stop();

  let full = true;
  const n = await next(g, { machines: () => ['agent'], others: () => (full ? 99 : 0), clients: { sessions: new Map([['mine', {}], ['other', {}]]), list: () => [] } });
  await until(() => n.s.feature.summary().inLine === 1);
  assert.equal((await end(n, { run: b.run, idempotency_key: 'key-a' }, 'other')).verdict, 'refused');
  assert.equal((await end(n, { run: b.run, idempotency_key: 'key-b' }, 'mine-again')).cancelled, 'queued');
  assert.match((await n.result(b.run)).reason, /^Cancelled/);
  full = false;
  assert.deepEqual(n.opened(), []);
});

test('after a crash: runs in line go on, a run that had a copy is cut off, and one whose kept files are damaged says so', async () => {
  const g = gateway();
  await g.fill();
  const runs = [];
  for (const intent of ['A', 'B', 'C', 'D']) runs.push(await g.call({}, { intent }));
  const [a, b, c, d] = runs.map((r) => r.run);
  await until(() => runs.every((r) => fs.existsSync(path.join(g.folder(r.run), 'frozen.json'))) && Object.keys(g.kept().waiting).length === 4);
  // Nothing here needs the later form, so an older gateway that is put back goes on with it too.
  const forms = [...Object.values(g.kept().waiting), ...runs.map((r) => JSON.parse(fs.readFileSync(path.join(g.folder(r.run), 'frozen.json'), 'utf8')))].map((v) => v.format);
  assert.deepEqual([...new Set(forms)], [PLAYTESTS_SCRIPTED_KEPT_FORMAT_PLAIN]);
  await g.s.feature.flushRuns();
  // The gateway is gone at once: nothing of stop() runs. What it left is damaged for B, and in another form for C and D.
  const crashed = path.join(tmp(), 'data');
  fs.cpSync(g.dataDir, crashed, { recursive: true });
  g.dataDir = crashed;
  const file = path.join(g.folder(b), 'files', SUITES, 'Round.lua');
  assert.ok(fs.existsSync(file));
  fs.writeFileSync(file, 'return "changed"');
  const manifest = path.join(g.folder(c), 'frozen.json');
  fs.writeFileSync(manifest, JSON.stringify({ ...JSON.parse(fs.readFileSync(manifest, 'utf8')), format: PLAYTESTS_SCRIPTED_KEPT_FORMAT + 1 }));
  const saved = path.join(crashed, PLAYTESTS_SCRIPTED_RUNS_FILE);
  const all = JSON.parse(fs.readFileSync(saved, 'utf8'));
  all.waiting[d].format = 0;
  fs.writeFileSync(saved, JSON.stringify(all));

  const n = await next(g);
  n.end();
  const ra = await n.result(a);
  assert.equal(ra.verdict, 'passed', ra.reason);
  assert.match(ra.held_in_line, /^This run was still in line when the gateway restarted, and went on at \d\d:\d\d:\d\d UTC; its code/);
  for (const [run, why] of [[b, /Round\.lua is not what was frozen/], [c, /written by another version/], [d, /written by another version/]]) {
    const r = await n.result(run);
    assert.equal(r.verdict, 'untested');
    assert.equal(r.fault, 'gateway');
    assert.match(r.reason, /^nothing was tested: the gateway restarted while this run waited in line, and what was kept of it cannot be used/);
    assert.match(r.reason, why);
  }
  assert.match((await n.result('run_a1')).reason, /was cut off: the gateway restarted/);
  assert.deepEqual(n.opened(), ['A']);
  g.end();
});

test('a run that waits for room on its machine gives its slot back for the update and keeps its place in line', async () => {
  let room = null;
  let asked = 0;
  const g = gateway({ open: async (args, _n, callCtx) => {
    if (args.purpose !== 'A' || asked++) return undefined;
    room = callCtx.room;
    room.onWait({ position: 1, machine: 'agent', open: 4, limit: 4 });
    for (;;) { const why = room.giveUp(); if (why) return { ok: false, error: why, ended: true }; await new Promise((r) => setTimeout(r, 3)); }
  } });
  g.end();
  const a = await g.call({}, { intent: 'A' });
  await until(() => room && Object.keys(g.kept().waiting).length === 1);
  g.hold();
  await until(() => g.s.feature.summary().running === 0 && g.s.feature.summary().inLine === 1, 'back in line');
  assert.deepEqual(g.s.feature.detached(), []);
  g.hold(false);
  const r = await g.result(a.run);
  assert.equal(r.verdict, 'passed', r.reason);
  assert.equal(r.requeued, undefined, 'no fault of any machine');
  assert.equal(asked, 2);
});

test('a run whose folder was not quiet yet goes on looking in the next gateway, and names what changed since the call', async () => {
  const g = gateway();
  await g.fill();
  const to = path.join(g.root, 'elsewhere');
  fs.mkdirSync(to);
  fs.symlinkSync(to, path.join(g.root, SUITES, 'Extra'), process.platform === 'win32' ? 'junction' : 'dir');
  fs.rmdirSync(to);
  const a = await g.call({ suites: ['Round'] }, { intent: 'A' });
  assert.match(a.doing, /Extra \(a link to nothing/);
  await until(() => fs.existsSync(path.join(g.folder(a.run), 'at-call.json')) && Object.keys(g.kept().waiting).length === 1);
  g.hold();
  g.end();
  await g.stop();
  fs.writeFileSync(path.join(g.root, SUITES, 'Round.lua'), 'return "Round, edited"');

  const n = await next(g);
  n.end();
  await until(() => /Extra \(a link to nothing/.test(n.s.feature.runs.list()[0] && textOfState(n, a.run)));
  fs.mkdirSync(to);
  const r = await n.result(a.run);
  assert.equal(r.verdict, 'passed', r.reason);
  assert.match(r.asked_changed, /^suite Round changed after this run was asked for/);
  assert.match(r.code.changed_since_call.names, /Suites\/Round\.lua/);
});
let doing = '';
/** What a run says it does, as last asked. */
function textOfState(n, run) { void n.call({ result_of: run, wait_seconds: 0 }).then((s) => { doing = s.doing ?? s.reason ?? ''; }); return doing; }
