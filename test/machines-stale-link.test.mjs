// machines.staleLinkRestart: a machine whose Studio updated under its link (Studio MCP answers "Client proxy is out
// of date, restart to update") is passed over for new test copies, shows a grey note, and has its link restarted by
// the gateway itself once nothing runs there. Mock Studio MCP and fakes only: never a real Studio or machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { StaleLinks } from '../src/machines/staleLinks.js';
import { pickPlaytestMachines } from '../src/core/playtestPick.js';
import { MACHINES_STALE_LINK_NOTE, MACHINES_STALE_LINK_RESTART_GAP_MS } from '../src/constants/machines.js';
import { mockMachine, startGateway, textOf, tmpDir, waitFor } from './helpers.mjs';

const STALE_ERROR = 'MCP error -32603: Client proxy is out of date, restart to update';

/** A fake machine link: restart() bumps its generation, as a real reconnect does. @param {string} id */
function fakeBackend(id) {
  return {
    id, enabled: true, state: 'connected', generation: 1, inFlight: 0, restarts: /** @type {string[]} */ ([]),
    /** @param {string} why */
    async restart(why) { this.restarts.push(why); this.generation += 1; },
  };
}

function world(values = {}) {
  const rules = createRegistry();
  rules.useValues({ global: values.global ?? {}, machines: values.machines ?? {} });
  const activity = new Activity(rules);
  const edu = fakeBackend('edu');
  const home = fakeBackend('home');
  const backends = new Map([['edu', edu], ['home', home]]);
  /** @type {Record<string, string[]>} */
  const running = { edu: [], home: [] };
  let t = 1_000_000;
  let changed = 0;
  const links = new StaleLinks({
    backends: /** @type {*} */ (backends), activity, busy: (m) => running[m] ?? [],
    enabled: (m) => rules.get('machines.staleLinkRestart', { machine: m }) !== false, changed: () => { changed += 1; }, now: () => t, everyMs: 60_000,
  });
  return { rules, activity, edu, home, running, links, advance: (/** @type {number} */ ms) => { t += ms; }, changes: () => changed };
}

/** @param {Activity} activity @param {string} action */
const decisions = (activity, action) => activity.list().filter((e) => e.kind === 'decision' && /** @type {*} */ (e).rule === 'machines.staleLinkRestart' && /** @type {*} */ (e).action === action);

test('machines.staleLinkRestart: "Client proxy is out of date" marks the machine once (a Decision); other errors never do', async (t) => {
  const w = world();
  t.after(() => w.links.stop());
  assert.equal(w.links.note({ machine: 'edu', studio: 'edu:copy-1', tool: 'execute_luau', error: 'Studio edu:copy-1 not found' }), false);
  assert.equal(w.links.isStale('edu'), false);
  assert.equal(w.links.note({ machine: 'edu', studio: 'edu:copy-1', tool: 'execute_luau', error: STALE_ERROR }), true);
  assert.equal(w.links.note({ machine: 'edu', studio: 'edu:copy-2', tool: 'execute_luau', error: STALE_ERROR }), true);
  assert.equal(w.links.isStale('edu'), true);
  assert.equal(w.links.isStale('home'), false);
  const held = decisions(w.activity, 'hold');
  assert.equal(held.length, 1, 'one Decision per mark, not one per failed call');
  assert.match(/** @type {*} */ (held[0]).summary, /^'edu' answered 'execute_luau' with ".*Client proxy is out of date.*": its Studio updated under its link/);
  assert.ok(w.changes() >= 1, 'the playtest line looks again when a machine is marked');
  const note = w.links.noteOf('edu');
  assert.equal(note?.card, MACHINES_STALE_LINK_NOTE.card);
  assert.equal(note?.word, MACHINES_STALE_LINK_NOTE.word);
  assert.equal(w.links.noteOf('home'), null);
});

test('machines.staleLinkRestart: the link restarts only once nothing runs there, and only that machine\'s link', async (t) => {
  const w = world();
  t.after(() => w.links.stop());
  w.links.note({ machine: 'edu', studio: 'edu:copy-1', tool: 'execute_luau', error: STALE_ERROR });
  w.running.edu = ['run_playtest Jungle Base in edu:copy-2'];
  w.edu.inFlight = 1;
  await w.links.tick();
  assert.deepEqual(w.edu.restarts, [], 'a copy in Play and a call in flight hold the restart');
  assert.deepEqual(w.links.noteOf('edu')?.waitingFor, ['run_playtest Jungle Base in edu:copy-2', '1 call in flight']);
  w.running.edu = [];
  await w.links.tick();
  assert.deepEqual(w.edu.restarts, [], 'still a call in flight');
  w.edu.inFlight = 0;
  await w.links.tick();
  assert.equal(w.edu.restarts.length, 1);
  assert.match(w.edu.restarts[0], /Client proxy is out of date/);
  assert.deepEqual(w.home.restarts, [], 'no other machine restarts');
  assert.equal(w.links.isStale('edu'), false, 'the restart clears the mark');
  assert.equal(w.links.noteOf('edu'), null);
  const restarted = decisions(w.activity, 'restart');
  assert.equal(restarted.length, 1);
  assert.match(/** @type {*} */ (restarted[0]).summary, /^Restarting 'edu''s Studio link: its Studio updated under it .* and nothing runs there now$/);
});

test('machines.staleLinkRestart off on a machine: its "out of date" answers mark nothing and nothing restarts; others still do', async (t) => {
  const w = world({ machines: { edu: { 'machines.staleLinkRestart': false } } });
  t.after(() => w.links.stop());
  assert.equal(w.links.note({ machine: 'edu', studio: 'edu:copy-1', tool: 'execute_luau', error: STALE_ERROR }), false);
  assert.equal(w.links.isStale('edu'), false);
  assert.equal(decisions(w.activity, 'hold').length, 0);
  w.advance(60_000);
  await w.links.tick();
  assert.equal(w.edu.restarts.length, 0, 'the link waits for someone to restart it');
  assert.equal(w.links.note({ machine: 'home', studio: 'home:copy-1', tool: 'execute_luau', error: STALE_ERROR }), true);
});

test('machines.staleLinkRestart: a link restarted another way (gateway_restart) clears the mark without a second restart', async (t) => {
  const w = world();
  t.after(() => w.links.stop());
  w.links.note({ machine: 'edu', tool: 'execute_luau', error: STALE_ERROR });
  w.edu.generation += 1;
  assert.equal(w.links.isStale('edu'), false);
  await w.links.tick();
  assert.deepEqual(w.edu.restarts, []);
});

test('MACHINES_STALE_LINK_RESTART_GAP_MS: still out of date right after its restart, the next restart waits (no loop)', async (t) => {
  const w = world();
  t.after(() => w.links.stop());
  w.links.note({ machine: 'edu', tool: 'execute_luau', error: STALE_ERROR });
  await w.links.tick();
  assert.equal(w.edu.restarts.length, 1);
  w.links.note({ machine: 'edu', tool: 'execute_luau', error: STALE_ERROR });
  assert.equal(w.links.isStale('edu'), true, 'marked again on the new link');
  await w.links.tick();
  assert.equal(w.edu.restarts.length, 1, 'too soon after the last restart');
  assert.match(w.links.noteOf('edu')?.waitingFor?.[0] ?? '', /^its link restarted \d+ s ago$/);
  w.advance(MACHINES_STALE_LINK_RESTART_GAP_MS);
  await w.links.tick();
  assert.equal(w.edu.restarts.length, 2);
});

test('machines.staleLinkRestart: the test copy pick passes a marked machine over, with a Decision naming the setting', () => {
  const rules = createRegistry();
  rules.useValues({ machines: { edu: { 'playtests.allowed': true }, home: { 'playtests.allowed': true } } });
  const machines = [
    { id: 'edu', enabled: true, state: /** @type {const} */ ('connected'), studioTools: true, linkStale: true },
    { id: 'home', enabled: true, state: /** @type {const} */ ('connected'), studioTools: true },
  ];
  const pick = pickPlaytestMachines({ rules, machines, hub: 'win' });
  assert.deepEqual(pick.candidates, ['home']);
  const skipped = pick.skipped.find((s) => s.machine === 'edu');
  assert.equal(/** @type {*} */ (skipped?.decision).rule, 'machines.staleLinkRestart');
  assert.match(skipped?.reason ?? '', /waits for its Studio link to restart/);
});

test('machines.staleLinkRestart end to end: Studio updates under a running link, the gateway marks the machine, then restarts its link by itself and calls answer again', async (t) => {
  const dir = tmpDir();
  const flag = path.join(dir, 'studio-updated');
  const g = await startGateway([mockMachine('edu', { MOCK_STALE_PROXY_FILE: flag })]);
  t.after(() => g.close());
  const backend = g.gw.backends.get('edu');
  const before = backend.generation;
  const state = () => g.call('get_studio_state', { target_studio_id: 'edu:alpha', intent: 'Read the Studio state' });
  assert.equal((await state()).isError ?? false, false);
  fs.writeFileSync(flag, 'updated');
  const failed = await state();
  assert.equal(failed.isError, true);
  assert.match(textOf(failed), /Client proxy is out of date/);
  // Nothing runs there, so the link restarts on the next look, and the new link answers.
  await waitFor(() => backend.generation > before && backend.state === 'connected', 20000, 'edu\'s link to restart by itself');
  const after = await state();
  assert.equal(after.isError ?? false, false, textOf(after));
  const entries = g.gw.activity.list().filter((e) => e.kind === 'decision' && /** @type {*} */ (e).rule === 'machines.staleLinkRestart');
  assert.deepEqual(entries.map((e) => /** @type {*} */ (e).action), ['hold', 'restart']);
  const map = await g.api('GET', '/devices-map');
  assert.equal(map.body.machines.find((/** @type {*} */ x) => x.id === 'edu').linkRefresh, null, 'the note goes with the restart');
});
