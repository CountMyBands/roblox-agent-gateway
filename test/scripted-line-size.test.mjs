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
  /** @type {Map<string, {lose: () => void, finish: () => void, lost: Promise<*>}>} */
  const copies = new Map();
  const copy = (target) => {
    if (!copies.has(target)) { let lose; let finish; const lost = new Promise((r) => { lose = () => r(gone(target)); finish = () => r(undefined); }); copies.set(target, { lose, finish, lost }); }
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
    /** That copy's suite ends. */
    finish: (target) => copy(target).finish(),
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

test('a multiplayer run that waits keeps one machine free, the one whose copies started first, and the others take the runs behind it', async () => {
  const w = world({ sizes: { left: 4, right: 4 } });
  const solos = [];
  for (let i = 0; i < 4; i++) { solos.push(await w.solo(`solo ${i}`)); await until(() => w.opened().length === i + 1); await settle(); }
  assert.deepEqual(w.opened(), ['left', 'right', 'left', 'right']);
  const duel = await w.duel('duel');
  for (let i = 4; i < 12; i++) solos.push(await w.solo(`solo ${i}`));
  await until(() => w.opened().length === 8);
  await settle();
  const late = w.went().slice(4);
  assert.equal(late.filter((x) => x.endsWith('on right')).length, 2, 'the other machine fills up');
  assert.equal(late.filter((x) => x.endsWith('on left')).length, PLAYTESTS_SCRIPTED_MULTI_CLIENT_BACKFILL_RUNS);

  // A place that frees on the other machine goes to the next one in line, however often; on the kept one it waits.
  w.finish('right:copy2');
  await until(() => w.opened().length === 9);
  w.finish('right:copy4');
  await until(() => w.opened().length === 10);
  w.finish('left:copy1');
  w.finish('left:copy3');
  await until(() => w.s.feature.summary().machines.find((m) => m.machine === 'left').running === 2);
  await settle();
  assert.deepEqual(w.opened().slice(8), ['right', 'right'], 'nobody takes the two places free on the kept machine');
  const [, , ...left] = w.opened().flatMap((m, i) => (m === 'left' ? [`left:copy${i + 1}`] : []));
  w.finish(left[0]);
  await until(() => w.opened().length === 11);
  assert.equal(w.went()[10], 'duel on left');
  await w.end(duel, ...solos);
});

test('the kept machine changes when agents open copies of their own there and leave it too few places', async () => {
  let theirs = 0;
  const w = world({ sizes: { left: 4, right: 4 }, others: (m) => (m === 'left' ? theirs : 0) });
  const solos = [];
  for (let i = 0; i < 4; i++) { solos.push(await w.solo(`solo ${i}`)); await until(() => w.opened().length === i + 1); await settle(); }
  const duel = await w.duel('duel');
  await settle();
  theirs = 2;
  w.s.feature.machinesChanged();
  w.finish('right:copy2');
  await until(() => w.opened().length === 5);
  assert.equal(w.went()[4], 'duel on right');
  await w.end(duel, ...solos);
});

test('when the kept machine drops off, another is kept in its place, and comes free for the multiplayer run however many small ones wait behind it', async () => {
  const here = ['left', 'right'];
  const w = world({ sizes: { left: 4, right: 4 }, here });
  const solos = [];
  for (let i = 0; i < 4; i++) { solos.push(await w.solo(`solo ${i}`)); await until(() => w.opened().length === i + 1); await settle(); }
  const duel = await w.duel('duel');
  for (let i = 4; i < 20; i++) solos.push(await w.solo(`solo ${i}`));
  await until(() => w.opened().length === 8);
  await settle();
  assert.equal(w.s.feature.summary().machines.find((m) => m.machine === 'right').running, 4);

  here.splice(0, 1);
  w.s.feature.machinesChanged();
  const right = w.opened().flatMap((m, i) => (m === 'right' ? [`right:copy${i + 1}`] : []));
  for (const [i, target] of right.slice(0, 3).entries()) {
    w.finish(target);
    await until(() => w.s.feature.summary().machines.find((m) => m.machine === 'right').running === 3 - i || w.opened().length > 8);
    await settle();
  }
  await until(() => w.opened().length === 9);
  assert.equal(w.went()[8], 'duel on right', 'sixteen small runs wait behind it, and none took a place there');
  here.unshift('left');
  w.s.feature.machinesChanged();
  await w.end(duel, ...solos);
});

test('a multiplayer run goes to the big machine as soon as its places are free there', async () => {
  let theirs = 2;
  const w = world({ others: (m) => (m === 'big' ? theirs : 0) });
  const duel = await w.duel('duel');
  await settle();
  theirs = 1;
  w.s.feature.machinesChanged();
  await until(() => w.opened().length === 1);
  assert.deepEqual(w.opened(), ['big']);
  assert.equal(w.s.feature.summary().machines.find((m) => m.machine === 'big').running, 3);
  await w.end(duel);
});

test('the estimate counts the machines that can hold the run and what goes there before it', async () => {
  const w = world({ away: () => [{ machine: 'other', reason: "'other' is signed out of Studio" }, { machine: 'little', reason: "'little' is not connected" }], sizes: { ...SIZES, other: 4, little: 2 }, here: ['big', 'small', 'tiny'] });
  const solos = [];
  for (let i = 0; i < 8; i++) solos.push(await w.solo(`solo ${i}`));
  await until(() => w.opened().length === 8);
  const first = await w.duel('first duel');
  const second = await w.duel('second duel');
  const after = await w.solo('solo after');
  // Every place is taken for one round. The big machine then holds one duel at a time; a small one takes the solo run.
  assert.deepEqual(first.queue, { position: 1, estimatedWaitSeconds: 180 });
  assert.deepEqual(second.queue, { position: 2, estimatedWaitSeconds: 360 }, 'not by the 8 places of all three machines');
  assert.deepEqual(after.queue, { position: 3, estimatedWaitSeconds: 180 }, 'a one-place run does not wait for the big machine');
  // Why no other machine helps: only those big enough are named.
  assert.match(second.doing, /^waiting in line for a test copy: 1 ahead, about 6 min; needs 3 places on one machine; big enough now: big \('other' is signed out of Studio\); big 4 of 4 in use/);
  assert.doesNotMatch(after.doing, /needs/);
  await w.end(...solos, first, second, after);
});

test('with no machine big enough connected, a multiplayer run says so, and that it takes a smaller one whole', async () => {
  const w = world({ here: ['small'], away: () => [{ machine: 'big', reason: "'big' is not connected" }] });
  const solo = await w.solo('solo');
  await until(() => w.opened().length === 1);
  const duel = await w.duel('duel');
  assert.match(duel.doing, /needs 3 places on one machine; no machine that big can take one now \('big' is not connected\), so it takes all of a smaller one; small 1 of 2 in use/);
  assert.deepEqual(duel.queue, { position: 1, estimatedWaitSeconds: 180 });
  await w.end(solo, duel);
});

test('while a multiplayer run waits, a one-place run ahead of it goes to a machine too small for it; with none waiting the Playtest order holds', async () => {
  let theirs = { big: 4, small: 2 };
  const w = world({ sizes: { big: 4, small: 2 }, order: ['big', 'small'], others: (m) => theirs[m] });
  const solo = await w.solo('solo');
  const duel = await w.duel('duel');
  await settle();
  assert.deepEqual(w.opened(), []);
  // 3 places free on the big machine, 2 on the small one: both runs fit, if the one-place run leaves the big one alone.
  theirs = { big: 1, small: 0 };
  w.s.feature.machinesChanged();
  await until(() => w.opened().length === 2);
  assert.deepEqual(w.opened(), ['small', 'big']);
  await w.end(solo, duel);

  const alone = world({ sizes: { big: 4, small: 2 }, order: ['big', 'small'] });
  const first = await alone.solo('nobody waits');
  await until(() => alone.opened().length === 1);
  assert.deepEqual(alone.opened(), ['big']);
  await alone.end(first);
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

test('an old run whose copy was lost still goes before the runs asked for after it', async () => {
  let theirs = 2;
  const w = world({ sizes: { big: 2, small: 1 }, others: (m) => (m === 'big' ? theirs : 0) });
  const old = await w.solo('old');
  await until(() => w.went().length === 1);
  const second = await w.solo('second');
  const third = await w.solo('third');
  w.lose('small:copy1');
  // The place it gives back is on the machine that failed it: the next run takes it.
  await until(() => w.went().length === 2);
  assert.deepEqual(w.went(), ['old on small', 'second on small']);
  await until(() => w.s.feature.summary().inLine === 2);
  assert.deepEqual([(await w.state(old)).queue.position, (await w.state(third)).queue.position], [1, 2]);
  theirs = 1;
  w.s.feature.machinesChanged();
  await until(() => w.went().length === 3);
  assert.equal(w.went().at(-1), 'old on big');
  await w.end(old, second, third);
});

test("a run's later part keeps the run's place: its two-player part goes before runs asked for after it", async () => {
  let theirs = 3;
  const w = world({ sizes: { big: 3, small: 1 }, others: (m) => (m === 'big' ? theirs : 0) });
  const first = await w.both('first');
  await until(() => w.went().length === 1);
  const after = await w.duel('after');
  // Its one-player part is lost and comes back: beside its other part, ahead of the later run.
  w.lose('small:copy1');
  await until(() => w.s.feature.summary().inLine === 3);
  assert.equal((await w.state(after)).queue.position, 3);
  theirs = 0;
  w.s.feature.machinesChanged();
  await until(() => w.went().length === 2);
  await settle();
  assert.deepEqual(w.went(), ['first on small', 'first on big']);
  await w.end(first, after);
  assert.equal(w.went().at(-1), 'after on big');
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

test('a large run passes no older one that waits for that machine, and is given no minutes while nothing says when that one starts', async () => {
  let onMac = 0;
  let theirs = 4;
  const w = world({ sizes: { mac: 4, left: 4 }, others: (m) => (m === 'mac' ? onMac : theirs) });
  const first = await w.duel('first');
  await until(() => w.went().length === 1);
  const older = await w.trio('older');
  const younger = await w.duel('younger');
  // Three places come free there: enough for the youngest, one too few for the older run.
  onMac = 1;
  w.lose('mac:copy1');
  await until(() => w.s.feature.summary().inLine === 3);
  await settle();
  assert.deepEqual(w.went(), ['first on mac']);
  assert.deepEqual((await w.state(younger)).queue, { position: 3 });

  onMac = 0;
  w.s.feature.machinesChanged();
  await until(() => w.went().length === 2);
  await settle();
  assert.deepEqual(w.went().slice(1), ['older on mac']);
  theirs = 0;
  w.s.feature.machinesChanged();
  await w.end(first, older, younger);
});

test('the estimate of a large run counts an older one it may not pass, on every machine that one waits for', async () => {
  const w = world({ sizes: { mac: 4, left: 4 }, order: ['mac', 'left'] });
  const solos = [];
  for (let i = 0; i < 5; i++) solos.push(await w.solo(`solo ${i}`));
  await until(() => w.went().length === 5);
  const older = await w.trio('older');
  const younger = await w.duel('younger');
  await settle();
  assert.equal(w.went().length, 5, 'the three places free on left are not for the younger one: the older one may start there');
  assert.equal((await w.state(older)).queue.estimatedWaitSeconds, 180);
  assert.equal((await w.state(younger)).queue.estimatedWaitSeconds, 180, 'not at once');
  await w.end(...solos, older, younger);
});

test('one-place runs still take a machine the first in line may not go to freely, also while a large run behind it waits for that machine', async () => {
  let onMac = 0;
  let theirs = 4;
  const w = world({ sizes: { mac: 4, left: 4 }, others: (m) => (m === 'mac' ? onMac : theirs) });
  const first = await w.duel('first');
  await until(() => w.went().length === 1);
  const large = await w.trio('large');
  onMac = 1;
  w.lose('mac:copy1');
  await until(() => w.s.feature.summary().inLine === 2);
  const solos = [];
  for (let i = 0; i < 4; i++) solos.push(await w.solo(`solo ${i}`));
  await until(() => w.went().length === 4);
  await settle();
  assert.deepEqual(w.went().slice(1), ['solo 0 on mac', 'solo 1 on mac', 'solo 2 on mac']);
  assert.ok(3 > PLAYTESTS_SCRIPTED_MULTI_CLIENT_BACKFILL_RUNS);
  assert.ok(!w.s.activity.list().some((e) => e.constant === 'playtests.PLAYTESTS_SCRIPTED_MULTI_CLIENT_BACKFILL_RUNS'), 'none counts as let ahead of the first');
  onMac = 0;
  theirs = 0;
  w.s.feature.machinesChanged();
  await w.end(first, large, ...solos);
});
