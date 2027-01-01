// run_playtest's staged_dir (src/features/scripted/staged.js, modelFile.js, gitSources.js, sources.js), against a real git
// repo and real folders in temp: the newest main plus a folder's code and models, frozen and hashed once. What its list
// says is held against what is there, and anything else ends the run before a copy opens. The run itself, with the
// models going into its copies, is in scripted-exact-code.test.mjs.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { createSources } from '../src/features/scripted/sources.js';

const ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Alex', GIT_AUTHOR_EMAIL: 'alex@example.com', GIT_COMMITTER_NAME: 'Alex', GIT_COMMITTER_EMAIL: 'alex@example.com' };
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const put = (root, files) => {
  for (const [at, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, at)), { recursive: true });
    fs.writeFileSync(path.join(root, at), text);
  }
};
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-gateway-v3-staged-')));

/** An XML model: [class, name, children] each. */
const xml = (...items) => {
  const item = ([cls, name, ...kids]) => `<Item class="${cls}" referent="R"><Properties><string name="Name">${name}</string></Properties>${kids.map(item).join('')}</Item>`;
  return `<roblox version="4">${items.map(item).join('')}</roblox>\n`;
};
const SHOP = xml(['Folder', 'Shop', ['Frame', 'Top'], ['Frame', 'Side &amp; more']]);

/** A checkout with unfinished work, a remote whose main is ahead of it, and a staged folder outside both. */
function world() {
  const root = tmp();
  const [origin, home, kim, staged] = ['origin.git', 'game', 'kim', 'staged'].map((n) => path.join(root, n));
  git(root, 'init', '--quiet', '--bare', '-b', 'main', origin);
  git(root, 'clone', '--quiet', origin, home);
  git(home, 'checkout', '--quiet', '-B', 'main');
  put(home, {
    'default.project.json': JSON.stringify({ name: 'Hollow Game', servePlaceIds: [555], tree: { $className: 'DataModel', ServerStorage: { Server: { $path: 'src' } }, ReplicatedStorage: { Packages: { $path: 'Packages' } } } }),
    '.gitignore': 'Packages/\n', 'src/Round.lua': 'return 1\n', 'src/Hud.lua': 'return 1\n', 'src/Old.lua': 'return 1\n', 'tools/make.ts': 'one\n',
  });
  git(home, 'add', '-A');
  git(home, 'commit', '--quiet', '-m', 'first');
  git(home, 'push', '--quiet', '-u', 'origin', 'main');
  git(root, 'clone', '--quiet', origin, kim);
  put(kim, { 'src/Hud.lua': 'return "main now"\n' });
  git(kim, 'commit', '--quiet', '-am', "Kim's");
  git(kim, 'push', '--quiet');
  put(home, { 'Packages/Signal.lua': 'return "signal"\n', 'src/Round.lua': 'return "unfinished"\n', 'src/Hud.lua': 'return "unfinished"\n' });
  fs.mkdirSync(staged);
  const rules = createRegistry();
  const sources = createSources({ rules, activity: new Activity(rules), dataDir: path.join(root, 'data'), sleep: async () => {} });
  const project = { name: 'Hollow Game', projectPath: path.join(home, 'default.project.json') };
  let n = 0;
  const list = (value) => put(staged, { 'staged.json': typeof value === 'string' ? value : JSON.stringify(value) });
  const freeze = (o = {}) => sources.freeze({ id: `r${++n}`, project, stagedDir: staged, ...o });
  const exports = () => { const dir = path.join(root, 'data', 'playtest-exports'); return fs.existsSync(dir) ? fs.readdirSync(dir) : []; };
  return { root, home, staged, list, freeze, exports, tip: git(kim, 'rev-parse', 'HEAD') };
}
/** The run ends before anything opens, as the caller's to fix, saying this; and its frozen folder is gone, others' stay. */
const refused = async (w, said, o) => {
  const others = w.exports();
  await assert.rejects(w.freeze(o), (e) => { assert.equal(e.fault, 'yours', e.message); assert.match(e.message, said); return true; });
  assert.deepEqual(w.exports(), others, 'nothing of it stays');
};

test('a path that leaves the folder or the project, or that git ignores, ends the run; so does a link', async () => {
  const w = world();
  put(w.staged, { 'src/src/Round.lua': 'return "staged"\n' });
  put(w.root, { 'elsewhere/Secret.lua': 'return 0\n' });
  for (const list of [{ code: '../elsewhere' }, { code: path.join(w.root, 'elsewhere') }, { code: 'src', gone: ['../x.lua'] }, { code: 'src', gone: ['.git/config'] }, { models: [{ file: '../a.rbxm', parent: 'Workspace', roots: ['A'], instances: 1 }] }]) {
    w.list(list);
    await refused(w, /leads out of staged_dir or the project/);
  }
  w.list({ code: 'src' });
  put(w.staged, { 'src/Packages/Signal.lua': 'return "mine"\n' });
  await refused(w, /Packages\/Signal\.lua leads out of/);
  fs.rmSync(path.join(w.staged, 'src/Packages'), { recursive: true });
  fs.symlinkSync(path.join(w.root, 'elsewhere'), path.join(w.staged, 'src/src/More'), 'junction');
  await refused(w, /src\/More leads out of/);
});
