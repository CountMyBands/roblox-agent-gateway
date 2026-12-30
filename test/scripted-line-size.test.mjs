// The line for a copy, by size: a run that needs several places on one machine (a multiplayer test's server and players)
// waits for a machine that has them, holds none meanwhile, and says what it waits for and how long.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PLAYTESTS_SCRIPTED_MULTI_CLIENT_BACKFILL_RUNS } from '../src/constants/playtests.js';
import { oneProject, setup, textOf, tmp } from './scripted-fakes.mjs';

/** Waits for fn, at most 10 s: a run that never starts fails its test instead of hanging the file. */
const until = async (fn) => {
  for (const end = Date.now() + 10_000; !fn();) {
    assert.ok(Date.now() < end, `never came: ${fn}`);
    await new Promise((r) => setTimeout(r, 5));
  }
};
const settle = () => new Promise((r) => setTimeout(r, 40));
/** One big machine and two small ones. */
const SIZES = { big: 4, small: 2, tiny: 2 };

/** A game with a solo suite (Round) and a two-player one (Duel); every copy plays until released. */
function world({ sizes = SIZES, here = Object.keys(sizes), order, ...more } = {}) {
  const made = oneProject(tmp(), { serverSuites: ['Round', 'Duel'], clientSuites: ['Duel'] });
  fs.writeFileSync(path.join(made.repo.client, 'Suites', 'Duel.luau'), '-- clients = 2\nreturn function(t) end');
  let open;
  const gate = new Promise((r) => { open = r; });
  const s = setup({
    projects: made.projects, machines: () => here,
    values: { ...(order ? { global: { 'playtests.order': order } } : {}), machines: Object.fromEntries(Object.entries(sizes).map(([m, n]) => [m, { 'testCopies.maxPerMachine': n }])) },
    studio: (kind) => (kind === 'poll' || kind === 'multiStart' ? gate.then(() => undefined) : undefined), ...more,
  });
  const call = async (args, intent) => JSON.parse(textOf(await s.feature.tools[0].handler({ project: 'Game', ...args }, { intent })));
  return {
    s,
    solo: (intent) => call({ unit: false, suites: ['Round'] }, intent),
    duel: (intent) => call({ unit: false, suites: ['Duel'] }, intent),
    state: (run) => call({ result_of: run.run, async: false }),
    opened: () => s.calls.filter((c) => c.tool === 'open_test_copy').map((c) => c.args.machine),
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
