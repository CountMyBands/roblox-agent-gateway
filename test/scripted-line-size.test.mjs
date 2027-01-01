// The line for a copy, by size: a run that needs several places on one machine (a multiplayer test's server and players)
// waits for a machine that has them, holds none meanwhile, and says what it waits for and how long.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PLAYTESTS_SCRIPTED_MULTI_CLIENT_BACKFILL_RUNS } from '../src/constants/playtests.js';
import { oneProject, setup, textOf, tmp } from './scripted-fakes.mjs';

/** Waits for fn, at most a minute (a busy PC): a run that never starts fails its test instead of hanging the file. */
const until = async (fn) => {
  for (const end = Date.now() + 60_000; !fn();) {
    assert.ok(Date.now() < end, `never came: ${fn}`);
    await new Promise((r) => setTimeout(r, 5));
  }
};
const settle = () => new Promise((r) => setTimeout(r, 40));
/** One big machine and two small ones. */
const SIZES = { big: 4, small: 2, tiny: 2 };

/** What a call to a copy answers once its Studio is gone (PLAYTESTS_SCRIPTED_COPY_LOST_PATTERN). */
const gone = (target) => ({ content: [{ type: 'text', text: `Tool 'execute_luau' got no answer from ${target} within 40s` }], isError: true });

/** A game with a solo suite (Round) and a two-player one (Duel); every copy plays until released, or until lose(target). */
function world({ sizes = SIZES, here = Object.keys(sizes), order, global = {}, ...more } = {}) {
  const made = oneProject(tmp(), { serverSuites: ['Round', 'Duel'], clientSuites: ['Duel'] });
  fs.writeFileSync(path.join(made.repo.client, 'Suites', 'Duel.luau'), '-- clients = 2\nreturn function(t) end');
  let open;
  const gate = new Promise((r) => { open = r; });
  /** @type {Map<string, {lose: () => void, lost: Promise<*>}>} */
  const copies = new Map();
  const copy = (target) => {
    if (!copies.has(target)) { let lose; const lost = new Promise((r) => { lose = () => r(gone(target)); }); copies.set(target, { lose, lost }); }
    return copies.get(target);
  };
  const s = setup({
    projects: made.projects, machines: () => here,
    values: { global: { 'playtests.scripted.maxClients': 3, ...global, ...(order ? { 'playtests.order': order } : {}) }, machines: Object.fromEntries(Object.entries(sizes).map(([m, n]) => [m, { 'testCopies.maxPerMachine': n }])) },
    studio: (kind, target) => (kind === 'poll' || kind === 'multiStart' ? Promise.race([copy(target).lost, gate.then(() => undefined)]) : undefined), ...more,
  });
  const call = async (args, intent) => JSON.parse(textOf(await s.feature.tools[0].handler({ project: 'Game', ...args }, { intent })));
  return {
    s,
    solo: (intent) => call({ unit: false, suites: ['Round'] }, intent),
    duel: (intent) => call({ unit: false, suites: ['Duel'] }, intent),
    /** The same suite with three players: four places. */
    trio: (intent) => call({ unit: false, suites: ['Duel'], clients: 3 }, intent),
    state: (run) => call({ result_of: run.run, async: false }),
    /** That copy's Studio goes away while its suite plays. */
    lose: (target) => copy(target).lose(),
    both: (intent) => call({ unit: false, suites: ['Round', 'Duel'] }, intent),
    opened: () => s.calls.filter((c) => c.tool === 'open_test_copy').map((c) => c.args.machine),
    /** The copies opened so far, as "<intent> on <machine>". */
    went: () => s.calls.filter((c) => c.tool === 'open_test_copy').map((c) => `${c.args.purpose} on ${c.args.machine}`),
    async end(...runs) {
      open();
      await until(() => s.feature.runs.list().every((r) => r.state !== 'running'));
      for (const run of runs) assert.equal((await call({ result_of: run.run })).ok, true);
      assert.ok(s.feature.summary().machines.every((m) => m.running === 0), 'every place given back');
    },
  };
}

test("agents' own copies hold part of the only big machine: a multiplayer run waits in line for it, holding no place, and gives no minutes", async () => {
  let theirs = 2;
  const w = world({ others: (m) => (m === 'big' ? theirs : 0) });
  const duel = await w.duel('duel');
  await settle();
  assert.deepEqual(w.opened(), [], 'not let in with the 2 places left, on the big machine or a small one');
  assert.equal(w.s.feature.summary().running, 0, 'it holds nothing');
  assert.equal(duel.state, 'queued');
  assert.deepEqual(duel.queue, { position: 1 }, 'nothing says when those copies close');
  assert.match(duel.doing, /^waiting in line for a test copy: next; needs 3 places on one machine; big enough now: big; it waits for agents' own copies or Blender jobs there to end \(2 of 4 places on big\); big 2 of 4 in use/);

  // One-place runs fill the small machines freely, and take no more of the big one than the bound allows.
  const solos = [];
  for (let i = 0; i < 8; i++) solos.push(await w.solo(`solo ${i}`));
  await settle();
  const on = (m) => w.opened().filter((x) => x === m).length;
  assert.deepEqual([on('small'), on('tiny')], [2, 2]);
  assert.equal(on('big'), PLAYTESTS_SCRIPTED_MULTI_CLIENT_BACKFILL_RUNS);

  theirs = 0;
  w.s.feature.machinesChanged();
  await w.end(duel, ...solos);
  assert.equal(w.s.calls.find((c) => c.tool === 'multiStart').target.split(':')[0], 'big');
});

// 2026-12-31: one machine lost most of its copies, and each run that lost one went to the front of the line. Two-player
// runs asked for hours earlier never got their places on a bigger machine.
test('a run whose copy was lost goes back to the place it was asked for: an older two-player run goes first, and nobody newer waits for it', async () => {
  let theirs = 3;
  const w = world({ sizes: { big: 3, small: 1 }, others: (m) => (m === 'big' ? theirs : 0) });
  const duel = await w.duel('duel');
  // Its first copy on the small machine goes away.
  w.lose('small:copy1');
  const late = await w.solo('late');
  await until(() => w.s.activity.list().some((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_COPY_LOST_REQUEUES'));
  await until(() => w.s.feature.summary().inLine === 2);
  assert.equal((await w.state(duel)).queue.position, 1);
  assert.equal((await w.state(late)).queue.position, 2, 'behind the run asked for before it');
  assert.match(w.s.activity.list().filter((e) => e.action === 'hold').at(-1).summary, /and 1 run waits ahead \(back at the place its run was asked for: its last copy could not finish\)/);

  // The small machine is free: neither of the two may go there, and the next run does not wait behind them.
  const newer = await w.solo('newer');
  await until(() => w.went().length === 2);
  assert.deepEqual(w.went(), ['late on small', 'newer on small']);

  theirs = 0;
  w.s.feature.machinesChanged();
  await until(() => w.went().length === 3);
  await settle();
  assert.deepEqual(w.went().slice(2), ['duel on big'], 'all three places are the older run\'s');
  await w.end(duel, late, newer);
  assert.equal(w.went().at(-1), 'late on big');
});

// 2027-01-01: three runs of three places each waited, the first one with a lost copy on the only free machine. It was
// passed by one-place runs alone, so that machine stood empty for over seven minutes while an update waited for them.
test('a large run behind the first in line starts on a free machine the first one may not go to, and one that failed it too is passed in turn', async () => {
  let onMac = 0;
  let theirs = 4;
  const w = world({
    sizes: { mac: 4, left: 4, right: 4 }, others: (m) => (m === 'mac' ? onMac : theirs),
    // Two lost copies there in a row would have the machine checked with an empty place first (machine-health.test.mjs).
    global: { 'playtests.takeOutFailingMachines': false },
  });
  /** A copy on mac goes away, and its run is back in line before that machine is free again. */
  const loseOnMac = async (target, inLine) => {
    onMac = 4;
    w.lose(target);
    await until(() => w.s.feature.summary().inLine === inLine);
    onMac = 0;
    w.s.feature.machinesChanged();
  };
  const first = await w.duel('first');
  await until(() => w.went().length === 1);
  const second = await w.duel('second');
  const third = await w.duel('third');
  await settle();
  assert.deepEqual(w.went(), ['first on mac']);

  await loseOnMac('mac:copy1', 3);
  await until(() => w.went().length === 2);
  await settle();
  assert.deepEqual(w.went().slice(1), ['second on mac'], 'one place is left there: not enough for the third');
  assert.equal(w.s.feature.summary().machines.find((m) => m.machine === 'mac').running, 3, 'it holds all its places');
  assert.deepEqual((await w.state(first)).queue, { position: 1 }, "the first waits for agents' own copies: no minutes");
  assert.match((await w.state(third)).doing, /^waiting in line for a test copy: 1 ahead, about \d+ min; needs 3 places on one machine; big enough now: mac, left, right; mac 3 of 4 in use/);

  // The second loses its copy there as well: it is not put back on that machine, and the third goes.
  await loseOnMac('mac:copy2', 3);
  await until(() => w.went().length === 3);
  await settle();
  assert.deepEqual(w.went().slice(2), ['third on mac']);
  assert.deepEqual([(await w.state(first)).queue.position, (await w.state(second)).queue.position], [1, 2], 'both keep their places');

  theirs = 0;
  w.s.feature.machinesChanged();
  await until(() => w.went().length === 5);
  assert.deepEqual(w.went().slice(3), ['first on left', 'second on right']);
  await w.end(first, second, third);
});
