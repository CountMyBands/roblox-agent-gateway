// One gateway after another on the same data folder, for run_playtest's update and restart tests: the first starts runs and
// stops (or is gone at once), the next goes on with them.
import fs from 'node:fs';
import path from 'node:path';
import { PLAYTESTS_SCRIPTED_EXPORTS_SUBDIR, PLAYTESTS_SCRIPTED_RUNS_FILE } from '../src/constants/playtests.js';
import { oneProject, setup, text, textOf, tmp } from './scripted-fakes.mjs';

export const until = async (cond, what = '') => { const by = Date.now() + 10_000; while (!cond()) { if (Date.now() > by) throw new Error(`still waiting: ${what || cond}`); await new Promise((r) => setTimeout(r, 3)); } };
export const SUITES = 'src/Server/Services/Core/PlayTest/Suites';

/** One gateway on a data folder. full: its first runs hold every slot until end(). */
export function gateway({ root = tmp(), dataDir = tmp(), ids = 'a', projects = oneProject(root).projects, ...o } = {}) {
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
export const next = async (g, o = {}) => { const n = gateway({ root: g.root, dataDir: g.dataDir, projects: g.projects, ids: 'b', ...o }); await n.s.feature.start(); return n; };
