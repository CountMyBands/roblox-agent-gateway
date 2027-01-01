// machines.staleLinkRestart: a machine whose Studio updated under its link (Studio MCP answers "Client proxy is out
// of date, restart to update") is passed over for new test copies, shows a grey note, and has its link restarted by
// the gateway itself once nothing runs there. Mock Studio MCP and fakes only: never a real Studio or machine.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { StaleLinks } from '../src/machines/staleLinks.js';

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
