// A run_playtest run that has begun, through an update and a restart (src/features/scripted index.js keptParts): an update
// waits only for its copies that are open; the parts still in line go on in the next gateway, and what finished before
// stands, in one answer.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PLAYTESTS_SCRIPTED_EXPORTS_SUBDIR, PLAYTESTS_SCRIPTED_KEPT_PARTS_FORMAT, PLAYTESTS_SCRIPTED_RUNS_FILE } from '../src/constants/playtests.js';
import { oneProject, text, tmp } from './scripted-fakes.mjs';
import { gateway, next, until } from './scripted-gateways.mjs';

/** A game with Round, which plays alone, and Duel, which needs a server and two players: 3 places at once, all there are. */
function duelGame(o = {}) {
  const root = tmp();
  const made = oneProject(root, { serverSuites: ['Round', 'Duel'], clientSuites: ['Hud', 'Duel'] });
  fs.writeFileSync(path.join(made.repo.client, 'Suites', 'Duel.luau'), '-- clients = 2\nreturn function(t) end');
  return gateway({ root, projects: made.projects, ...o });
}
const partsFile = (g, id) => path.join(g.folder(id), 'parts.json');
/** What a gateway really ran: its unit passes, the suites it sent to a copy, and its multiplayer tests. */
const ran = (g) => ({
  units: g.s.calls.filter((c) => c.tool === 'units').length,
  suites: g.s.calls.filter((c) => c.tool === 'request').flatMap((c) => JSON.parse(/\[(=*)\[\n([\s\S]*?)\]\1\]/.exec(c.args.code)[2])),
  duels: g.s.calls.filter((c) => c.tool === 'multiStart').length,
});
/** The whole answer a run keeps. */
const whole = (g, id) => g.s.feature.runs.answer(id);
/** Round plays and Duel waits for its 3 places as an update begins; then Round ends. */
async function begun(o = {}, args = {}) {
  const g = duelGame(o);
  const a = await g.call({ suites: ['Round', 'Duel'], unit: true, ...args }, { intent: 'A' });
  await until(() => g.gates.length === 1, 'Round has its turn');
  g.hold();
  assert.equal(g.s.feature.detached().length, 1, 'the open copy is waited for');
  g.end();
  return { g, id: a.run };
}
/** The gateway is gone at once, with nothing of stop() run: the next one starts on what the disk held then. */
async function crash(g) {
  await g.s.feature.flushRuns();
  const left = path.join(tmp(), 'data');
  fs.cpSync(g.dataDir, left, { recursive: true });
  g.dataDir = left;
}

test('an update waits only for the copy that is open: the part in line goes on in the next gateway, and the run has one answer', async () => {
  const { g, id } = await begun();
  await until(() => !g.s.feature.detached().length, 'only the open copy held the update');
  assert.deepEqual(ran(g), { units: 1, suites: ['Round'], duels: 0 }, 'its places are free, and Duel takes none');
  const held = await g.call({ result_of: id, wait_seconds: 0 });
  assert.equal(held.state, 'queued');
  assert.match(held.doing, /waiting for a gateway update to finish/);
  await g.stop();

  const n = await next(g);
  const r = await n.result(id);
  assert.equal(r.verdict, 'passed', r.reason);
  assert.deepEqual(ran(n), { units: 0, suites: [], duels: 1 }, 'what finished does not run again');
  const value = whole(n, id);
  assert.deepEqual([value.units.passed, value.suites.passed, value.suites.failed], [2, 4, 0], 'Round once, Duel once for its server and each player');
  assert.equal(value.copies.length, 2);
  assert.match(r.held_in_line, /; 1 of its 2 copies had finished before the restart and did not run again$/);
  assert.deepEqual(whole(n, id), value, 'asked again, it is the same answer');
  assert.equal(n.s.feature.runs.list().filter((x) => x.id === id).length, 1);
  await n.s.feature.flushRuns();
  assert.deepEqual(n.kept().waiting, {});
  await n.s.feature.idle();
  assert.deepEqual(fs.readdirSync(path.join(n.dataDir, PLAYTESTS_SCRIPTED_EXPORTS_SUBDIR)), [], 'nothing of it is left behind');
});

test('an update that is called off: the part in line takes its copy, and nothing ran twice', async () => {
  const { g, id } = await begun();
  await until(() => !g.s.feature.detached().length);
  g.hold(false);
  const r = await g.result(id);
  assert.equal(r.verdict, 'passed', r.reason);
  assert.deepEqual(ran(g), { units: 1, suites: ['Round'], duels: 1 });
  assert.doesNotMatch(r.held_in_line ?? '', /had finished before the restart/);
});

test('a call that waits for its run gets its state once only parts in line are left', async () => {
  const g = duelGame();
  const waiting = g.call({ suites: ['Round', 'Duel'], unit: true, async: false }, { intent: 'A' });
  await until(() => g.gates.length === 1);
  g.hold();
  g.end();
  const state = await waiting;
  assert.equal(state.state, 'queued');
  assert.equal(state.soFar.passed, 3, 'the units and Round');
});

test('a copy still closing holds the update; a gateway that is gone meanwhile neither loses its part nor runs it twice', async () => {
  let closed = () => {};
  const closing = new Promise((resolve) => { closed = () => resolve({ ok: true, closed: true }); });
  const { g, id } = await begun({ close: () => closing });
  await until(() => fs.existsSync(partsFile(g, id)) && g.kept().waiting[id], 'its answer is on the disk');
  assert.ok(g.s.feature.detached().length, 'the update waits for the close');
  await crash(g);
  closed();
  await until(() => !g.s.feature.detached().length, 'closed: nothing holds the update');

  const n = await next(g);
  assert.equal((await n.result(id)).verdict, 'passed');
  assert.deepEqual(ran(n), { units: 0, suites: [], duels: 1 });
  assert.deepEqual([whole(n, id).units.passed, whole(n, id).suites.passed], [2, 4]);
});

test('a copy lost as the update waits: what it answered stands, and only the rest runs, on another machine, in the next gateway', async () => {
  const machines = () => ['de', 'agent'];
  let lost = null;
  let s = null;
  const g = duelGame({ machines, studio: (kind, target) => (kind === 'poll' && s.sent.get(target)?.names?.includes('Hud') ? (lost = target, text(`MCP error -32001: execute_luau got no answer from ${target} within 60 s`, true)) : undefined) });
  s = g.s;
  const { run: id } = await g.call({ suites: ['Round', 'Hud'], unit: true, copies: 1 }, { intent: 'A' });
  await until(() => g.gates.length === 1);
  g.hold();
  g.end();
  await until(() => !g.s.feature.detached().length, 'the lost copy no longer holds the update');
  assert.ok(lost);
  assert.equal(g.opened().length, 1, 'it takes no second copy here');
  await g.stop();

  const n = await next(g, { machines });
  n.end();
  const r = await n.result(id);
  assert.equal(r.verdict, 'passed', r.reason);
  assert.deepEqual(ran(n), { units: 0, suites: ['Hud'], duels: 0 });
  const value = whole(n, id);
  assert.deepEqual([value.units.passed, value.suites.passed, value.suites.failed, value.requeued], [2, 2, 0, 1]);
  assert.equal(value.notes.filter((x) => /ran again on/.test(x)).length, 1);
  assert.notEqual(n.record(id).copies[1].split(':')[0], lost.split(':')[0], 'the machine that lost it is still avoided');
});

test('a copy that is still playing when the gateway is gone: the run says it was cut off, and nothing of it runs again', async () => {
  const g = duelGame();
  const { run: id } = await g.call({ suites: ['Round', 'Duel'], unit: true }, { intent: 'A' });
  await until(() => g.gates.length === 1 && g.kept().runs[0].copies.length === 1);
  await crash(g);
  const n = await next(g);
  const r = await n.result(id);
  assert.equal(r.verdict, 'untested');
  assert.match(r.reason, /was cut off: the gateway restarted/);
  assert.deepEqual(ran(n), { units: 0, suites: [], duels: 0 });
  g.end();
});

test('its own session, and no other, asks for its answer and cancels it, before and after the restart', async () => {
  const { g, id } = await begun();
  const b = await begun();
  await until(() => !g.s.feature.detached().length && !b.g.s.feature.detached().length);
  // Cancelled while the update waits: the next gateway does not go on with it.
  assert.equal((await b.g.call({ cancel: b.id })).cancelled, 'queued');
  assert.match((await b.g.result(b.id)).reason, /^Cancelled/);
  await b.g.stop();
  const bn = await next(b.g);
  assert.match((await bn.result(b.id)).reason, /^Cancelled/);
  assert.deepEqual(ran(bn), { units: 0, suites: [], duels: 0 });

  // Cancelled in the next gateway, where its places are taken.
  await g.stop();
  const n = await next(g, { machines: () => ['agent'], others: () => 99, clients: { sessions: new Map([['mine', {}], ['other', {}]]), list: () => [] } });
  await until(() => n.s.feature.summary().inLine === 1);
  // It stands in line before its kept code and results are read back.
  let state = null;
  for (const by = Date.now() + 10_000; !state?.soFar && Date.now() < by; await new Promise((r) => setTimeout(r, 3))) state = await n.call({ result_of: id, wait_seconds: 0 });
  assert.equal(state.state, 'queued');
  assert.equal(state.soFar?.passed, 3, 'what finished before the restart still counts');
  assert.equal((await n.call({ cancel: id }, { session: 'other' })).verdict, 'refused');
  assert.equal((await n.call({ cancel: id })).cancelled, 'queued');
  const r = await n.result(id);
  assert.match(r.reason, /^Cancelled/);
  assert.deepEqual(n.opened(), []);
  await n.stop();
  const last = await next(n);
  assert.match((await last.result(id)).reason, /^Cancelled/, 'cancelled stays cancelled');
  assert.deepEqual(last.opened(), []);
});

test('going back to an older version: a run that has begun is one it ends, never one it starts again', async () => {
  const { g, id } = await begun();
  await until(() => !g.s.feature.detached().length);
  await g.stop();
  const { runs, waiting } = JSON.parse(fs.readFileSync(path.join(g.dataDir, PLAYTESTS_SCRIPTED_RUNS_FILE), 'utf8'));
  assert.ok(waiting[id]);
  // The versions before this one go on only with a run that has no copy listed, and end any other as cut off.
  assert.equal(runs.find((r) => r.id === id).copies.length, 1);
});

test('results kept by another version, or gone: the run ends untested and says why, and nothing of it runs again', async () => {
  for (const [spoil, why] of [
    [(file) => fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), format: PLAYTESTS_SCRIPTED_KEPT_PARTS_FORMAT + 1 })), /written by another version/],
    [(file) => fs.rmSync(file), /not on the disk/],
  ]) {
    const { g, id } = await begun();
    await until(() => !g.s.feature.detached().length);
    await g.stop();
    spoil(partsFile(g, id));
    const n = await next(g);
    const r = await n.result(id);
    assert.deepEqual([r.verdict, r.fault], ['untested', 'gateway']);
    assert.match(r.reason, why);
    assert.deepEqual(n.opened(), []);
    await n.s.feature.idle();
    assert.deepEqual(fs.readdirSync(path.join(n.dataDir, PLAYTESTS_SCRIPTED_EXPORTS_SUBDIR)), []);
  }
});

test('results that cannot be written: the update waits for the run to its end, as it did before', async () => {
  const g = duelGame();
  const { run: id } = await g.call({ suites: ['Round', 'Duel'], unit: true }, { intent: 'A' });
  await until(() => g.gates.length === 1);
  fs.mkdirSync(partsFile(g, id));
  g.hold();
  g.end();
  const r = await g.result(id);
  assert.equal(r.verdict, 'passed', r.reason);
  assert.deepEqual(ran(g), { units: 1, suites: ['Round'], duels: 1 });
});
