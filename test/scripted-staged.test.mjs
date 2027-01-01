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
import { zstdCompressSync } from 'node:zlib';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { createSources } from '../src/features/scripted/sources.js';
import { readModel, unpackLz4 } from '../src/features/scripted/modelFile.js';
import { parseStagedList } from '../src/features/scripted/staged.js';

const ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Alex', GIT_AUTHOR_EMAIL: 'alex@example.com', GIT_COMMITTER_NAME: 'Alex', GIT_COMMITTER_EMAIL: 'alex@example.com' };
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const put = (root, files) => {
  for (const [at, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, at)), { recursive: true });
    fs.writeFileSync(path.join(root, at), text);
  }
};
const read = (at) => fs.readFileSync(at, 'utf8').replaceAll('\r\n', '\n');
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-gateway-v3-staged-')));

/** An XML model: [class, name, children] each. */
const xml = (...items) => {
  const item = ([cls, name, ...kids]) => `<Item class="${cls}" referent="R"><Properties><string name="Name">${name}</string></Properties>${kids.map(item).join('')}</Item>`;
  return `<roblox version="4">${items.map(item).join('')}</roblox>\n`;
};
const SHOP = xml(['Folder', 'Shop', ['Frame', 'Top'], ['Frame', 'Side &amp; more']]);

/** A binary model as Studio writes one: [class, name, parent's place in the list or -1]. pack: how its chunks are packed. */
function binary(items, { pack = 'none', end = true, said = items.length } = {}) {
  const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
  const str = (s) => Buffer.concat([u32(Buffer.byteLength(s)), Buffer.from(s)]);
  const ids = (list) => {
    let last = 0;
    const raw = list.map((n) => { const d = n - last; last = n; return ((d << 1) ^ (d >> 31)) >>> 0; });
    return Buffer.concat([24, 16, 8, 0].map((shift) => Buffer.from(raw.map((n) => (n >>> shift) & 255))));
  };
  // Literals only: what LZ4 allows for a block nothing repeats in.
  const lz4 = (data) => { const more = []; let left = data.length - 15; if (left >= 0) { while (left >= 255) { more.push(255); left -= 255; } more.push(left); } return Buffer.concat([Buffer.from([Math.min(15, data.length) << 4, ...more]), data]); };
  const chunk = (kind, data) => { const body = pack === 'lz4' ? lz4(data) : pack === 'zstd' ? zstdCompressSync(data) : data; return Buffer.concat([Buffer.from(kind.padEnd(4, '\0')), u32(pack === 'none' ? 0 : body.length), u32(data.length), u32(0), body]); };
  const classes = [...new Set(items.map(([cls]) => cls))];
  const of = (cls) => items.flatMap(([c], i) => (c === cls ? [i] : []));
  const head = Buffer.concat([Buffer.from('<roblox!', 'latin1'), Buffer.from([0x89, 0xff, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]), u32(classes.length), u32(said), u32(0), u32(0)]);
  return Buffer.concat([
    head, chunk('META', u32(0)),
    ...classes.map((cls, n) => chunk('INST', Buffer.concat([u32(n), str(cls), Buffer.from([0]), u32(of(cls).length), ids(of(cls))]))),
    ...classes.map((cls, n) => chunk('PROP', Buffer.concat([u32(n), str('Name'), Buffer.from([1]), ...of(cls).map((i) => str(items[i][1]))]))),
    chunk('PRNT', Buffer.concat([Buffer.from([0]), u32(items.length), ids(items.map((_, i) => i)), ids(items.map(([, , parent]) => parent))])),
    ...(end ? [Buffer.concat([Buffer.from('END\0'), u32(0), u32(9), u32(0), Buffer.from('</roblox>')])] : []),
  ]);
}
const SCREENS = [['Folder', 'Phone', -1], ['Frame', 'Case', 0], ['Folder', 'Map', -1], ['Frame', 'Pin', 2], ['Frame', 'Pin', 2]];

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

test("staged_dir: the newest main plus the folder's code and models; the project folder's unfinished work stays out; the answer names each", async () => {
  const w = world();
  put(w.staged, { 'work/src/Round.lua': 'return "staged"\n', 'work/src/Shop/Till.lua': 'return "new"\n', 'work/tools/make.ts': 'two\n', 'notes.md': 'mine', 'out/Shop.rbxmx': SHOP, 'out/Screens.rbxm': binary(SCREENS, { pack: 'lz4' }) });
  w.list({
    about: 'The shop', code: 'work', gone: ['src/Old.lua'],
    models: [
      { file: 'out/Shop.rbxmx', parent: 'game.ReplicatedStorage.Assets', roots: 'Shop', instances: 3, replace: true },
      { file: 'out/Screens.rbxm', parent: 'ReplicatedStorage.Assets.Shop', roots: ['Map', 'Phone'], instances: 5, about: 'two screens' },
    ],
  });
  const before = git(w.home, '--no-optional-locks', 'status', '--porcelain');
  const run = await w.freeze();
  const has = (rel) => (fs.existsSync(path.join(run.repoDir, rel)) ? read(path.join(run.repoDir, rel)) : null);
  assert.deepEqual([has('src/Round.lua'), has('src/Shop/Till.lua'), has('src/Hud.lua'), has('src/Old.lua'), has('Packages/Signal.lua')], ['return "staged"\n', 'return "new"\n', 'return "main now"\n', null, 'return "signal"\n']);
  assert.equal(git(w.home, '--no-optional-locks', 'status', '--porcelain'), before, 'the project folder is not touched');

  const { code } = run;
  assert.deepEqual([code.source, code.main.commit], ['staged_dir', w.tip]);
  assert.equal(code.what, `main at ${w.tip.slice(0, 7)}, plus 4 files and 2 models from staged_dir`);
  assert.deepEqual([code.staged.added, code.staged.replaced, code.staged.gone, code.staged.unused], [['src/Shop/Till.lua'], ['src/Round.lua', 'tools/make.ts'], ['src/Old.lua'], ['tools/make.ts']]);
  assert.deepEqual(code.staged.models.map((m) => [m.file, m.parent, m.roots, m.instances, m.replace]), [['out/Shop.rbxmx', 'ReplicatedStorage.Assets', ['Shop'], 3, true], ['out/Screens.rbxm', 'ReplicatedStorage.Assets.Shop', ['Map', 'Phone'], 5, false]]);
  assert.match(code.staged.hash, /^[0-9a-f]{64}$/);
  assert.equal(code.change, undefined);

  // Frozen: what changes in the folder now is the next run's.
  put(w.staged, { 'out/Shop.rbxmx': xml(['Folder', 'Shop']), 'work/src/Round.lua': 'return "later"\n' });
  assert.equal((await run.models[0].read()).toString('utf8'), SHOP);
  assert.equal(has('src/Round.lua'), 'return "staged"\n');
  await refused(w, /Shop\.rbxmx cannot be used: it holds 1 instances, not 3 as the list says/);
  await run.drop();
  assert.deepEqual(w.exports(), []);
});

test('staged_dir with change: each file from one of them; both naming a file, whatever its case on a disk that has none, is refused', async () => {
  const w = world();
  put(w.staged, { 'src/src/Round.lua': 'return "staged"\n' });
  w.list({ code: 'src' });
  const run = await w.freeze({ change: ['src/Hud.lua'] });
  assert.deepEqual([read(path.join(run.repoDir, 'src/Round.lua')), read(path.join(run.repoDir, 'src/Hud.lua'))], ['return "staged"\n', 'return "unfinished"\n']);
  assert.equal(run.code.what, `main at ${w.tip.slice(0, 7)}, plus 1 file from staged_dir and 1 file from the project folder`);
  assert.deepEqual(run.code.change, ['src/Hud.lua']);
  await run.drop();
  await refused(w, /change and staged_dir both have src\/Round\.lua/, { change: ['src/Round.lua'] });
  w.list({ code: 'src', gone: ['src/Hud.lua'] });
  await refused(w, /both have src\/Hud\.lua/, { change: ['src/Hud.lua'] });
});

test("staged_dir: main's own name for a file is the one tested, however the folder writes it", { skip: process.platform === 'linux' }, async () => {
  const w = world();
  put(w.staged, { 'src/SRC/round.lua': 'return "staged"\n' });
  w.list({ code: 'src' });
  const run = await w.freeze();
  assert.equal(read(path.join(run.repoDir, 'src/Round.lua')), 'return "staged"\n');
  assert.deepEqual(run.code.staged.replaced, ['SRC/round.lua']);
});

test('a model that is not what the list says ends the run before anything opens', async () => {
  const w = world();
  put(w.staged, { 'm/Shop.rbxmx': SHOP, 'm/Code.rbxmx': xml(['Folder', 'Shop', ['ModuleScript', 'Till']]), 'm/Code.rbxm': binary([['Folder', 'Shop', -1], ['LocalScript', 'Till', 0]]), 'm/Cut.rbxm': binary(SCREENS, { end: false }), 'm/Lies.rbxm': binary(SCREENS, { said: 9 }), 'm/Words.rbxmx': 'hello' });
  const line = { file: 'm/Shop.rbxmx', parent: 'ReplicatedStorage', roots: ['Shop'], instances: 3 };
  for (const [change, said] of [
    [{ roots: ['Store'] }, /its top instances are Shop, not Store as the list says/],
    [{ roots: ['Shop', 'Top'] }, /its top instances are Shop, not Shop, Top/],
    [{ instances: 4 }, /it holds 3 instances, not 4 as the list says/],
    [{ file: 'm/Code.rbxmx', instances: 2 }, /it holds a script \(Till \(ModuleScript\)\); code comes as files only/],
    [{ file: 'm/Code.rbxm', instances: 2 }, /it holds a script \(Till \(LocalScript\)\)/],
    [{ file: 'm/Cut.rbxm' }, /Cut\.rbxm cannot be used: it could not be read: it is cut short/],
    [{ file: 'm/Lies.rbxm' }, /its header says 9 instances and it has 5/],
    [{ file: 'm/Words.rbxmx' }, /could not be read/],
    [{ file: 'm/None.rbxm' }, /None\.rbxm is not there/],
  ]) {
    w.list({ models: [{ ...line, ...change }] });
    await refused(w, said);
  }
  w.list({ models: [line] });
  assert.equal((await w.freeze()).code.what, `main at ${w.tip.slice(0, 7)}, plus 1 model from staged_dir`, 'models alone are enough');
});

test('a model file is read by the rules insert_instance has', async () => {
  const w = world();
  put(w.staged, { 'Shop.rbxmx': SHOP });
  w.list({ models: [{ file: 'Shop.rbxmx', parent: 'ReplicatedStorage', roots: ['Shop'], instances: 3 }] });
  const rules = createRegistry();
  const seen = [];
  const sources = createSources({ rules, activity: new Activity(rules), dataDir: path.join(w.root, 'other'), sleep: async () => {}, readModelFile: (file) => { seen.push(file); return { error: 'outside the folders' }; } });
  await assert.rejects(sources.freeze({ id: 'x', project: { name: 'G', projectPath: path.join(w.home, 'default.project.json') }, stagedDir: w.staged }), (e) => e.fault === 'yours' && /Shop\.rbxmx cannot be used: outside the folders/.test(e.message));
  assert.deepEqual(seen, [path.join(w.staged, 'Shop.rbxmx')]);
});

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

test('a list that is missing, not JSON or says something unknown is refused in its own words; code nothing uses too', async () => {
  const w = world();
  await refused(w, /has no staged\.json/);
  put(w.staged, { 'src/Common/Round.lua': 'return "one level too high"\n', 'src/src/Round.lua': 'x' });
  for (const [list, said] of [
    ['{', /staged\.json is not right: it is not valid JSON/], ['[]', /it holds no/], [{}, /names no code and no models/], [{ code: 'none' }, /none is not there/], [{ code: 'staged.json' }, /which is a file/],
    [{ code: 'src', model: [] }, /it has model, which means nothing here/], [{ code: 'src', gone: ['src/Typo.lua'] }, /src\/Typo\.lua is not in main, so it cannot be removed/], [{ code: 'src', gone: ['src/Round.lua'] }, /is in the code and in "gone"/],
    [{ code: 'src/Common' }, /uses none of the code in staged_dir \(Round\.lua\)\. Its files must lie by their path in the repo/],
  ]) {
    w.list(list);
    await refused(w, said);
  }
  const model = { file: 'a.rbxm', parent: 'Workspace', roots: ['A'], instances: 1 };
  for (const [change, said] of [[{ parent: 'game' }, /no "parent"/], [{ parent: 'A..B' }, /no "parent"/], [{ roots: [] }, /no "roots"/], [{ roots: ['A', 'A'] }, /same root twice/], [{ instances: 0 }, /no "instances"/], [{ instances: '3' }, /no "instances"/], [{ replace: 'yes' }, /"replace" is not true or false/], [{ root: 'A' }, /has root, which means nothing/]]) {
    assert.throws(() => parseStagedList(JSON.stringify({ models: [{ ...model, ...change }] })), said);
  }
});

test('a folder that changes while the run takes it ends the run', async () => {
  const w = world();
  put(w.staged, { 'src/src/Round.lua': 'return "staged"\n' });
  w.list({ code: 'src' });
  await refused(w, /staged_dir changed while the run took it/, { say: (text) => { if (/^freezing/.test(text)) put(w.staged, { 'src/src/New.lua': 'return 1\n' }); } });
});

test('model files: binary ones packed either way or not at all, and XML ones whose text looks like tags', () => {
  for (const pack of ['none', 'lz4', 'zstd']) assert.deepEqual(readModel(binary(SCREENS, { pack })), { roots: ['Phone', 'Map'], instances: 5, scripts: [] }, pack);
  const tricky = '<roblox version="4"><!-- <Item class="Part"> --><Item class="StringValue" referent="A"><Properties><string name="Value"><![CDATA[</Item><Item class="Script">]]></string><string name="Name"><![CDATA[A & B]]></string></Properties></Item></roblox>';
  assert.deepEqual(readModel(Buffer.from(tricky)), { roots: ['A & B'], instances: 1, scripts: [] });
  assert.throws(() => readModel(Buffer.from(SHOP.slice(0, -20))), /cut short/);
  // A block that repeats what it has just written: "ab", then six more of it.
  assert.equal(unpackLz4(Buffer.from([0x22, 0x61, 0x62, 2, 0]), 8).toString(), 'abababab');
  assert.throws(() => unpackLz4(Buffer.from([0x22, 0x61, 0x62, 9, 0]), 8), /cut short/);
});
