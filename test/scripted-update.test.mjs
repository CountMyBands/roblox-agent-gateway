// run_playtest runs still in line stay there through an update, a crash and a restart (src/features/scripted: index.js
// noteHeld, resume; sources.js revive): one gateway stops, the next starts on the same data folder and goes on with them.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PLAYTESTS_SCRIPTED_EXPORTS_SUBDIR, PLAYTESTS_SCRIPTED_RUNS_FILE } from '../src/constants/playtests.js';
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
