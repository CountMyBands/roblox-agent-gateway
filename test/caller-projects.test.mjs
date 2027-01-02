// A run's code from a project or checkout on a paired PC (docs/EVERY-PC.md step 2): the app's side (src/devices/codeHost.js) and
// the hub's (src/features/scripted/codeThere.js, sources.js), joined by a link that carries JSON as the real one does. Real git
// repos and folders in temp; both PCs are this machine, each with its own data folder. What a run does with its code is in the
// scripted tests; here it has to be the same code, whichever PC it was frozen on.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRegistry } from '../src/rules/catalog/index.js';
import { Activity } from '../src/core/activity.js';
import { createClosedPlaces } from '../src/devices/closedPlaces.js';
import { createCodeHost } from '../src/devices/codeHost.js';
import { createFilesHost } from '../src/devices/filesHost.js';
import { createCodeThere } from '../src/features/scripted/codeThere.js';
import { placeFileNoteOf } from '../src/features/scripted/placeFile.js';
import { repoOf } from '../src/features/scripted/gitSources.js';
import { createSources } from '../src/features/scripted/sources.js';
import { PLAYTESTS_SCRIPTED_EXPORTS_SUBDIR, PLAYTESTS_SCRIPTED_RUNS_FILE, PLAYTESTS_SCRIPTED_STAGED_LIST } from '../src/constants/playtests.js';
import { createShareHost } from '../src/devices/shareHost.js';
import { DEVICES_CODE_FORMAT, DEVICES_LINK_CHUNK_BYTES, DEVICES_LINK_PIECES_ABANDONED_MS } from '../src/constants/devices.js';
import { oneProject, setup, tmp as runTmp } from './scripted-fakes.mjs';

const ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Alex', GIT_AUTHOR_EMAIL: 'alex@example.com', GIT_COMMITTER_NAME: 'Alex', GIT_COMMITTER_EMAIL: 'alex@example.com' };
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const put = (root, files) => {
  for (const [at, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, at)), { recursive: true });
    fs.writeFileSync(path.join(root, at), text);
  }
};
const read = (at) => fs.readFileSync(at, 'utf8').replaceAll('\r\n', '\n');
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-gateway-v3-there-')));
const left = (dataDir) => { const dir = path.join(dataDir, PLAYTESTS_SCRIPTED_EXPORTS_SUBDIR); return fs.existsSync(dir) ? fs.readdirSync(dir) : []; };
const until = async (what, ready) => { const by = Date.now() + 60_000; while (!ready()) { if (Date.now() > by) throw new Error(`never: ${what}`); await new Promise((r) => { setTimeout(r, 5); }); } };

const GAME = {
  'default.project.json': JSON.stringify({ name: 'Hollow Game', servePlaceIds: [555], tree: { $className: 'DataModel', ServerStorage: { Server: { $path: 'src' } }, ReplicatedStorage: { Packages: { $path: 'Packages' } } } }),
  '.gitignore': 'Packages/\n', 'src/Round.lua': 'return 1\n', 'src/Hud.lua': 'return 1\n',
};

/** The hub and a paired PC. values: the hub's settings. agentCall(args): a call one of that PC's agents makes, going on until what it answers is called. */
function pcs({ values = {}, holdMs, now, list = {} } = {}) {
  // A fresh app has kept nothing yet: its data folder is not there.
  const [hubData, appData] = [tmp(), path.join(tmp(), 'app')];
  const files = createFilesHost({ dataDir: appData });
  // What the hub said about the files there (share.rules), and about its own.
  const said = { off: [], readAnyway: [], closedFolders: [], closedNames: [], projects: [], ...list };
  const [hubShare, appShare] = [hubData, appData].map((dataDir) => createShareHost({ dataDir, list: () => said }));
  const host = createCodeHost({ dataDir: appData, files, share: appShare, ...(holdMs ? { holdMs } : {}), ...(now ? { now } : {}) });
  const rules = createRegistry();
  rules.useValues({ global: values });
  /** @type {{method: string, params: *}[]} */ const calls = [];
  const wire = (v) => JSON.parse(JSON.stringify(v));
  const devices = {
    methods: host.methods, away: false,
    offers: (_m, method) => ({ ok: !devices.away && method in devices.methods, connected: !devices.away, problem: '' }),
    call: async (_m, method, params) => { if (devices.away) throw new Error("'den_pc' is not connected"); calls.push({ method, params }); return wire(await devices.methods[method](wire(params))); },
  };
  /** The machines that were told before their code was asked for. @type {string[]} */ const told = [];
  const there = createCodeThere({ rules, devices, tellFiles: async (m) => { told.push(m); } });
  const sources = createSources({ rules, activity: new Activity(rules), dataDir: hubData, there, closedPlaces: (from) => hubShare.closed({ from }) });
  const agentCall = (args) => files.calling({ method: 'tools/call', params: { name: 'run_playtest', arguments: args } });
  return { hubData, appData, devices, calls, sources, there, told, said, agentCall, host, close: () => { host.close(); files.close(); hubShare.close(); appShare.close(); } };
}

/** A remote whose main moved on, the hub's checkout of it, and the paired PC's own clone with a worktree that has unfinished work. */
function repos() {
  const root = tmp();
  const [origin, hubs, kim, worktree] = ['origin.git', 'hubs', 'kim', 'worktree'].map((n) => path.join(root, n));
  git(root, 'init', '--quiet', '--bare', '-b', 'main', origin);
  git(root, 'clone', '--quiet', origin, hubs);
  git(hubs, 'checkout', '--quiet', '-B', 'main');
  put(hubs, GAME);
  git(hubs, 'add', '-A');
  git(hubs, 'commit', '--quiet', '-m', 'first');
  git(hubs, 'push', '--quiet', '-u', 'origin', 'main');
  git(root, 'clone', '--quiet', origin, kim);
  git(kim, 'worktree', 'add', '--quiet', '-b', 'work', worktree);
  put(hubs, { 'src/Hud.lua': 'return "main now"\n' });
  git(hubs, 'commit', '--quiet', '-am', 'newer');
  git(hubs, 'push', '--quiet');
  put(hubs, { 'Packages/Signal.lua': 'return "hub"\n', 'src/Round.lua': 'return "the hub\'s unfinished work"\n' });
  put(kim, { 'Packages/Signal.lua': 'return "kim"\n' });
  put(worktree, { 'src/Round.lua': 'return "kim\'s"\n', 'src/New.lua': 'return 1\n' });
  return { root, origin, hubs, kim, worktree, project: (dir) => ({ name: 'Hollow Game', projectPath: path.join(dir, 'default.project.json') }), tip: git(hubs, 'rev-parse', 'HEAD') };
}

test("a project's folder on a paired PC: the same code as frozen on the hub, whole, and nothing of it stays there", async (t) => {
  const pc = pcs();
  t.after(pc.close);
  const both = tmp();
  const root = path.join(both, 'game');
  // A file bigger than a piece of the link, an empty one, and a folder outside the project behind a link.
  put(root, { ...GAME, 'Packages/Signal.lua': 'return "signal"', 'src/Empty.lua': '' });
  fs.writeFileSync(path.join(root, 'src', 'Big.rbxm'), crypto.randomBytes(5 * 1024 * 1024));
  put(both, { 'framework/Knit.lua': 'return "knit"' });
  git(both, 'init', '--quiet', 'framework');
  fs.symlinkSync(path.join(both, 'framework'), path.join(root, 'src', 'Framework'), process.platform === 'win32' ? 'junction' : 'dir');
  const project = { name: 'Hollow Game', projectPath: path.join(root, 'default.project.json') };

  const here = await pc.sources.freeze({ id: 'here', project });
  const code = { ...here.code };
  const fileOfRound = here.fileOf(crypto.createHash('sha256').update('return 1\n').digest('hex'), 'Round');
  await here.drop();
  const run = await pc.sources.freeze({ id: 'r1', project, on: 'den_pc' });
  await run.whole;
  assert.equal(run.code.hash, code.hash, 'every file, its place and content');
  assert.equal(run.code.files, code.files);
  assert.equal(run.code.machine, 'den_pc', 'the answer says where it was read');
  assert.equal(read(path.join(run.repoDir, 'src/Framework/Knit.lua')), 'return "knit"');
  assert.ok(fs.readFileSync(path.join(run.repoDir, 'src/Big.rbxm')).equals(fs.readFileSync(path.join(root, 'src/Big.rbxm'))));
  assert.deepEqual(JSON.parse(read(run.projectFile)).servePlaceIds, [555, run.marker]);
  assert.equal(fileOfRound, 'src/Round.lua');
  assert.equal(run.fileOf(crypto.createHash('sha256').update('return 1\n').digest('hex'), 'Round'), 'src/Round.lua');
  await until('its copy there is gone', () => !left(pc.appData).length);

  // The next run asks only for what changed.
  put(root, { 'src/Round.lua': 'return "edited"' });
  pc.calls.length = 0;
  const next = await pc.sources.freeze({ id: 'r2', project, on: 'den_pc' });
  const asked = pc.calls.filter((c) => c.method === 'code.read').flatMap((c) => c.params.parts).filter((p) => p.file > 0);
  assert.equal(asked.length, 2, 'the edited script, and the project file with its own marker');
  assert.equal(read(path.join(next.repoDir, 'src/Round.lua')), 'return "edited"');

  // A gateway that restarts finds the run's code as its own.
  const again = createSources({ rules: createRegistry(), activity: new Activity(createRegistry()), dataDir: pc.hubData });
  const kept = await again.revive('r2');
  assert.equal(kept.code.hash, next.code.hash);
  await Promise.all([run.drop(), next.drop()]);
  assert.deepEqual(left(pc.hubData), []);
});

test("source_dir on a paired PC for a project of the hub's: that worktree merged with the newest main, its packages from its own main checkout", async (t) => {
  const pc = pcs();
  t.after(pc.close);
  const r = repos();
  const inRepo = await pc.sources.whereIs(r.project(r.hubs).projectPath);
  assert.equal(inRepo.file, 'default.project.json');
  const over = pc.agentCall({ project: 'Hollow Game', source_dir: r.worktree });
  let began = 0;
  const run = await pc.sources.freeze({ id: 'r1', project: r.project(r.hubs), on: 'den_pc', inRepo, sourceDir: r.worktree, began: () => { began += 1; over(); } });
  assert.equal(began, 1, 'the call may end once its folder is open');
  assert.equal(read(path.join(run.repoDir, 'src/Round.lua')), 'return "kim\'s"\n');
  assert.equal(read(path.join(run.repoDir, 'src/New.lua')), 'return 1\n', 'a new file counts');
  assert.equal(read(path.join(run.repoDir, 'src/Hud.lua')), 'return "main now"\n');
  assert.equal(read(path.join(run.repoDir, 'Packages/Signal.lua')), 'return "kim"\n', "never the hub's");
  assert.equal(run.code.source, 'source_dir');
  assert.deepEqual(run.code.main, { branch: 'main', commit: r.tip });
  assert.match(git(r.worktree, 'status', '--porcelain'), /src\/Round\.lua/, 'the worktree is as it was');

  // A clone without a worktree is its own project folder: nothing is said to come from another.
  const end = pc.agentCall({ source_dir: r.kim });
  const own = await pc.sources.freeze({ id: 'r2', project: r.project(r.hubs), on: 'den_pc', inRepo, sourceDir: r.kim });
  end();
  assert.equal(own.code.from_project_folder, undefined);
});

test('what its app refuses: a folder no running call names, another repo, no repo, a project that is not there, its own data', async (t) => {
  const pc = pcs();
  t.after(pc.close);
  const r = repos();
  const inRepo = await pc.sources.whereIs(r.project(r.hubs).projectPath);
  const freeze = (o) => pc.sources.freeze({ id: `r${crypto.randomUUID()}`, project: r.project(r.hubs), on: 'den_pc', ...o });
  await assert.rejects(freeze({ inRepo, sourceDir: r.worktree }), /worktree/, 'the call that named it is over, or never was');
  const [other, plain] = [path.join(r.root, 'other'), path.join(r.root, 'plain')];
  git(r.root, 'init', '--quiet', '-b', 'main', other);
  git(other, 'remote', 'add', 'origin', 'https://example.com/alex/other.git');
  put(other, GAME);
  put(plain, GAME);
  const over = pc.agentCall({ a: other, b: plain, c: r.worktree });
  await assert.rejects(freeze({ inRepo, sourceDir: other }), (e) => e.fault === 'yours' && /checkout of another repo/.test(e.message));
  await assert.rejects(freeze({ inRepo, sourceDir: plain }), (e) => e.fault === 'yours' && /not a git checkout/.test(e.message));
  await assert.rejects(freeze({ inRepo: { ...inRepo, file: 'places/shop.project.json' }, sourceDir: r.worktree }), (e) => e.fault === 'yours' && /has no places\/shop\.project\.json/.test(e.message));
  await assert.rejects(freeze({ inRepo: { ...inRepo, file: '../kim/default.project.json' }, sourceDir: r.worktree }), /not a file name/);
  over();
  await assert.rejects(freeze({ project: { name: 'Gone', projectPath: path.join(r.root, 'kim', 'gone.project.json') } }), (e) => e.fault === 'yours' && /not there/.test(e.message));
  await assert.rejects(freeze({ project: { name: 'No project', projectPath: path.join(r.kim, 'src', 'Round.lua') } }), /not a \.project\.json/);
  // Its pairing is in its data folder: a project that maps it gets nothing.
  put(pc.appData, { 'pairing/key.txt': 'secret' });
  const sly = path.join(r.root, 'sly');
  put(sly, { 'default.project.json': JSON.stringify({ name: 'Sly', tree: { $className: 'DataModel', ServerStorage: { Keys: { $path: path.join(pc.appData, 'pairing') } } } }) });
  await assert.rejects(freeze({ project: { name: 'Sly', projectPath: path.join(sly, 'default.project.json') } }), (e) => e.fault === 'yours' && /pairing.*own data folder/.test(e.message));
  assert.deepEqual(left(pc.hubData), []);
  await until('nothing stays there', () => !left(pc.appData).length);
});

test("a PC hands over the project's folder and its linked repos, and nothing else on its disk, whatever a branch's project file maps: an app always, the hub for an agent on another PC", async (t) => {
  const pc = pcs();
  t.after(pc.close);
  const root = tmp();
  const [origin, kim, alex] = ['origin.git', 'kim', 'alex'].map((n) => path.join(root, n));
  const maps = (/** @type {string[]} */ ...others) => ({ 'default.project.json': JSON.stringify({ name: 'Hollow Game', tree: { $className: 'DataModel', ServerStorage: { Server: { $path: 'src' }, ...Object.fromEntries(others.map((o) => [o, { $path: `../${o}` }])) } } }) });
  // Beside the project: a repo it uses, another repo, and a folder in no repo.
  put(root, { 'framework/Knit.lua': 'return "knit"\n', 'diary/Day.lua': 'return "private"\n', 'notes/Note.lua': 'return "private"\n' });
  for (const repo of ['framework', 'diary']) { git(root, 'init', '--quiet', repo); git(path.join(root, repo), 'add', '-A'); git(path.join(root, repo), 'commit', '--quiet', '-m', 'first'); }
  git(root, 'init', '--quiet', '--bare', '-b', 'main', origin);
  git(root, 'clone', '--quiet', origin, alex);
  git(alex, 'checkout', '--quiet', '-B', 'main');
  put(alex, { ...maps('framework'), 'src/Round.lua': 'return 1\n' });
  const push = (branch) => { git(alex, 'add', '-A'); git(alex, 'commit', '--quiet', '-m', branch); git(alex, 'push', '--quiet', 'origin', `HEAD:refs/heads/${branch}`); };
  push('main');
  git(root, 'clone', '--quiet', origin, kim);
  const project = { name: 'Hollow Game', projectPath: path.join(kim, 'default.project.json') };
  const freeze = (o = {}) => pc.sources.freeze({ id: `r${crypto.randomUUID()}`, project, ...o });
  const THERE = [{ on: 'den_pc' }, { on: null, askedFrom: 'den_pc' }];
  const no = (where) => (e) => e.fault === 'yours' && new RegExp(`${where}.*outside the project's folder`).test(e.message);

  for (const o of THERE.flatMap((w) => [w, { ...w, ref: 'main', linkedRefs: {} }])) {
    const run = await freeze(o);
    assert.equal(read(path.join(run.repoDir, '..', 'framework', 'Knit.lua')), 'return "knit"\n', 'its linked repo, from the disk or its commit');
    await run.drop();
  }
  // Someone elsewhere pushes a branch that maps more of this disk.
  for (const more of ['diary', 'notes']) {
    put(alex, maps('framework', more));
    push(more);
    for (const w of THERE) await assert.rejects(freeze({ ...w, ref: more, linkedRefs: {} }), no(more));
    await (await freeze({ ref: more, linkedRefs: {} })).drop(); // the hub's own agents
  }
  // Or the agent sends it along: a staged_dir from its own PC is a copy on the hub.
  const staged = path.join(pc.hubData, 'from-machines', 'den_pc', 'c1', 'staged');
  put(staged, { [PLAYTESTS_SCRIPTED_STAGED_LIST]: '{"code": "code"}', 'code/src/Round.lua': 'return "staged"\n' });
  const sent = { on: null, askedFrom: 'den_pc', stagedDir: staged, stagedAs: '/Users/kim/staged' };
  const fine = await freeze(sent);
  assert.equal(read(path.join(fine.repoDir, 'src', 'Round.lua')), 'return "staged"\n');
  await fine.drop();
  put(path.join(staged, 'code'), maps('framework', 'notes'));
  await assert.rejects(freeze(sent), no('notes'));
  // Or that has a link out of the repo.
  put(alex, maps('framework'));
  const to = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: alex, env: ENV, encoding: 'utf8', windowsHide: true, input: path.join(root, 'notes').replaceAll('\\', '/') }).trim();
  git(alex, 'add', '-A');
  git(alex, 'update-index', '--add', '--cacheinfo', `120000,${to},src/Notes`);
  git(alex, 'commit', '--quiet', '-m', 'link');
  git(alex, 'push', '--quiet', 'origin', 'HEAD:refs/heads/link');
  for (const w of THERE) await assert.rejects(freeze({ ...w, ref: 'link', linkedRefs: {} }), no('notes'));
  // Nor does this PC go to another computer because a project file or a link names one.
  const nas = '\\\\nas.invalid\\art\\src';
  const asked = [];
  const realpath = fs.promises.realpath;
  t.mock.method(fs.promises, 'realpath', (at, ...o) => { asked.push(String(at)); return realpath(at, ...o); });
  put(alex, { 'default.project.json': JSON.stringify({ name: 'Hollow Game', tree: { $className: 'DataModel', ServerStorage: { Server: { $path: 'src' }, Art: { $path: nas } } } }) });
  push('nas');
  if (process.platform === 'win32') {
    const away = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: alex, env: ENV, encoding: 'utf8', windowsHide: true, input: nas }).trim();
    put(alex, maps('framework'));
    git(alex, 'add', '-A');
    git(alex, 'update-index', '--add', '--cacheinfo', `120000,${away},src/Nas`);
    git(alex, 'commit', '--quiet', '-m', 'nas-link');
    git(alex, 'push', '--quiet', 'origin', 'HEAD:refs/heads/nas-link');
    for (const w of THERE) {
      await assert.rejects(freeze({ ...w, ref: 'nas', linkedRefs: {} }), (e) => e.fault === 'yours' && /is on another computer/.test(e.message));
      await assert.rejects(freeze({ ...w, ref: 'nas-link', linkedRefs: {} }), (e) => e.fault === 'yours' && /src\/Nas is a link to another computer/.test(e.message));
    }
    assert.deepEqual(asked.filter((at) => at.includes('nas.invalid')), []);
  }
  // The project on that PC decides which repos it uses; a folder in no repo is never one.
  put(kim, maps('framework', 'diary'));
  for (const o of THERE.flatMap((w) => [w, { ...w, ref: 'diary', linkedRefs: {} }])) await (await freeze(o)).drop();
  put(kim, maps('notes'));
  for (const w of THERE) await assert.rejects(freeze(w), no('notes'));
  assert.deepEqual(left(pc.hubData), []);
  await until('nothing stays there', () => !left(pc.appData).length);
});

test('the code for an agent on another PC is without files that hold sign-ins: the run stops and names the file; for its own agents nothing changes', async (t) => {
  const root = tmp();
  const pc = pcs({ list: { closedFolders: [path.join(root, 'inner', 'src')] } });
  t.after(pc.close);
  const project = (dir) => ({ name: 'Hollow Game', projectPath: path.join(root, dir, 'default.project.json') });
  put(path.join(root, 'game'), { ...GAME, 'Packages/Signal.lua': 'return 1', 'src/Credentials.lua': 'return {}' });
  put(path.join(root, 'named'), { ...GAME, 'Packages/Signal.lua': 'return 1', 'src/credentials.json': '{}' });
  put(path.join(root, 'inner'), { ...GAME, 'Packages/Signal.lua': 'return 1' });
  const freeze = async (id, dir, o) => { const run = await pc.sources.freeze({ id, project: project(dir), ...o }); await run.whole; await run.drop(); };
  for (const [on, askedFrom] of [['den_pc', 'win'], [null, 'den_pc']]) {
    await freeze('fine', 'game', { on, askedFrom });
    await assert.rejects(freeze('named', 'named', { on, askedFrom }), /credentials\.json' can't be used from another PC: files of that name hold sign-ins/);
    await assert.rejects(freeze('inner', 'inner', { on, askedFrom }), /the user closed that folder/);
    for (const dir of ['named', 'inner']) await freeze(`own-${dir}`, dir, { on });
    pc.said.off = [askedFrom];
    await assert.rejects(freeze('off', 'game', { on, askedFrom }), (e) => e.fault === 'user' && new RegExp(`'${askedFrom}' may not read`).test(e.message));
    await freeze('own-off', 'game', { on });
    pc.said.off = [];
  }
  assert.deepEqual([...new Set(pc.told)], ['den_pc'], 'its app has the newest before it is asked');

  // A closed folder answers the same whether or not something is there, and a staged_dir on the hub is looked at like the rest.
  const shut = path.join(root, 'shut');
  put(shut, { 'kept/a.lua': 'return 1' });
  pc.said.closedFolders = [shut];
  const answers = [];
  for (const name of ['kept', 'gone']) {
    put(path.join(root, 'asks'), { ...GAME, 'Packages/Signal.lua': 'return 1', 'default.project.json': JSON.stringify({ name: 'Hollow Game', tree: { $className: 'DataModel', ServerStorage: { A: { $path: `../shut/${name}` } } } }) });
    for (const [on, askedFrom] of [['den_pc', 'win'], [null, 'den_pc']]) answers.push(await freeze('asks', 'asks', { on, askedFrom }).then(() => 'read', (e) => e.message.replace(name, '')));
  }
  assert.match(answers[0], /the user closed that folder/);
  assert.equal(new Set(answers).size, 1, answers.join('\n'));
  put(path.join(root, 'staged'), { 'models/Shop.rbxm': 'not a model' });
  put(path.join(root, 'staged'), { [PLAYTESTS_SCRIPTED_STAGED_LIST]: JSON.stringify({ models: [{ file: 'models/Shop.rbxm', parent: 'ReplicatedStorage', roots: ['Shop'], instances: 1 }] }) });
  pc.said.closedFolders = [path.join(root, 'staged', 'models')];
  const withModel = (o) => freeze('model', 'game', { stagedDir: path.join(root, 'staged'), ...o });
  await assert.rejects(withModel({ on: null, askedFrom: 'den_pc' }), /the user closed that folder/);
  await assert.rejects(withModel({ on: null }), /could not be read/);
  assert.deepEqual([...left(pc.hubData), ...left(pc.appData)], []);
});

test("a project's worktree in a closed place comes with the worktree beside it of a repo the registered project links to, and with no other repo there", async () => {
  const root = tmp();
  const top = path.join(root, 'Users', 'alex');
  const game = path.join(top, 'Games', 'hollow');
  const frame = path.join(top, 'Games', 'framework');
  const trees = path.join(top, '.trees');
  const maps = (...others) => JSON.stringify({ name: 'Hollow Game', tree: { $className: 'DataModel', ServerStorage: { Server: { $path: 'src' }, ...Object.fromEntries(others.map((o) => [o, { $path: `../${o}` }])) } } });
  put(game, { 'default.project.json': maps('framework'), 'src/Round.lua': 'return 1\n' });
  put(frame, { 'Knit.lua': 'return "knit"\n' });
  put(path.join(trees, 'diary'), { 'Day.lua': 'return "private"\n' });
  for (const dir of [game, frame, path.join(trees, 'diary')]) { git(dir, 'init', '--quiet', '-b', 'main'); git(dir, 'add', '-A'); git(dir, 'commit', '--quiet', '-m', 'first'); }
  git(root, 'clone', '--quiet', '--bare', game, 'origin.git');
  git(game, 'remote', 'add', 'origin', path.join(root, 'origin.git'));
  for (const [dir, name] of [[game, 'hollow'], [frame, 'framework']]) git(dir, 'worktree', 'add', '--quiet', '-b', 'work', path.join(trees, name));
  put(path.join(trees, 'framework'), { 'Knit.lua': 'return "mine"\n' });
  // A made-up home folder: the real temp folder, where all this is, is always let through.
  const dataDir = tmp();
  const rules = createRegistry();
  const list = { off: [], readAnyway: [], closedFolders: [], closedNames: [], projects: [game] };
  const closedPlaces = () => createClosedPlaces({ list, dataDir, system: { platform: process.platform, home: top, temp: [], systemFolders: [] } });
  const sources = createSources({ rules, activity: new Activity(rules), dataDir, closedPlaces });
  const project = { name: 'Hollow Game', projectPath: path.join(game, 'default.project.json') };
  const freeze = () => sources.freeze({ id: 'r1', project, sourceDir: path.join(trees, 'hollow'), askedFrom: 'den_pc' });
  const run = await freeze();
  assert.equal(read(path.join(run.repoDir, '..', 'framework', 'Knit.lua')), 'return "mine"\n');
  await run.drop();
  // What only the worktree links to is not the registered project's.
  put(path.join(trees, 'hollow'), { 'default.project.json': maps('framework', 'diary') });
  await assert.rejects(freeze(), /diary.*can't be used from another PC: programs keep their own data/);
  assert.deepEqual(left(dataDir), []);
});

test("change, staged_dir and ref on a paired PC's own project, by the hub's settings", async (t) => {
  const r = repos();
  git(r.hubs, 'push', '--quiet', 'origin', 'HEAD:refs/heads/trunk');
  const pc = pcs({ values: { 'playtests.scripted.baseBranch': 'trunk' } });
  t.after(pc.close);
  put(r.kim, { 'src/Round.lua': 'return "kim here"\n', 'src/Other.lua': 'return "unfinished"\n' });
  const project = r.project(r.kim);
  const run = await pc.sources.freeze({ id: 'r1', project, on: 'den_pc', askedFrom: 'win', change: ['src/Round.lua'] });
  assert.equal(read(path.join(run.repoDir, 'src/Round.lua')), 'return "kim here"\n');
  assert.equal(fs.existsSync(path.join(run.repoDir, 'src/Other.lua')), false);
  assert.equal(run.code.main.branch, 'trunk', "the hub's setting, not that app's");

  const staged = path.join(r.root, 'staged');
  put(staged, {
    'staged.json': JSON.stringify({ code: 'code', models: [{ file: 'shop.rbxmx', parent: 'ReplicatedStorage.Assets', roots: ['Shop'], instances: 1 }] }),
    'code/src/Shop.lua': 'return "shop"\n', 'shop.rbxmx': '<roblox version="4"><Item class="Folder" referent="R"><Properties><string name="Name">Shop</string></Properties></Item></roblox>\n',
  });
  const over = pc.agentCall({ staged_dir: staged });
  await assert.rejects(pc.sources.freeze({ id: 'r2', project, on: 'den_pc', stagedDir: staged }), (e) => e.fault === 'yours' && /folder/.test(e.message), 'models come only from the folders the hub allows, on that PC too');
  const allowed = pcs({ values: { 'transfer.insert.allowedFolders': [r.root] } });
  t.after(allowed.close);
  const end = allowed.agentCall({ staged_dir: staged });
  const both = await allowed.sources.freeze({ id: 'r3', project, on: 'den_pc', askedFrom: 'win', stagedDir: staged });
  over();
  end();
  assert.equal(read(path.join(both.repoDir, 'src/Shop.lua')), 'return "shop"\n');
  assert.equal(both.models.length, 1);
  assert.match((await both.models[0].read()).toString('utf8'), /Shop/, 'its bytes came too');
  assert.equal(both.code.staged.folder, staged);

  git(r.worktree, 'add', '-A');
  git(r.worktree, 'commit', '--quiet', '-m', 'work');
  git(r.worktree, 'push', '--quiet', 'origin', 'work');
  const ref = await pc.sources.freeze({ id: 'r4', project, on: 'den_pc', askedFrom: 'win', ref: 'work', linkedRefs: {} });
  assert.equal(read(path.join(ref.repoDir, 'src/Round.lua')), 'return "kim\'s"\n');
  assert.equal(ref.code.source, 'ref');
});

test("a folder that is not quiet there: the run takes its place in line, and that app looks on until its turn", async (t) => {
  const pc = pcs({ values: { 'playtests.scripted.settleSeconds': 0 }, holdMs: 50 });
  t.after(pc.close);
  const root = tmp();
  put(root, { ...GAME, 'Packages/Signal.lua': 'return 1' });
  const gone = path.join(root, 'elsewhere');
  fs.mkdirSync(gone);
  const at = path.join(root, 'src', 'Linked');
  fs.symlinkSync(gone, at, process.platform === 'win32' ? 'junction' : 'dir');
  fs.rmdirSync(gone);
  const line = { joined: [], rests: 0, turn: false, join(why) { line.joined.push(why); }, up: () => line.turn, async rest() { line.rests += 1; if (line.rests === 2) put(gone, { 'A.lua': 'return "a"' }); await new Promise((r) => { setTimeout(r, 20); }); } };
  const run = await pc.sources.freeze({ id: 'r1', project: { name: 'Hollow Game', projectPath: path.join(root, 'default.project.json') }, on: 'den_pc', line });
  assert.match(line.joined[0], /not quiet yet: src\/Linked \(a link to nothing/);
  assert.ok(line.rests >= 2, 'the line is asked for its turn on the hub');
  assert.equal(read(path.join(run.repoDir, 'src/Linked/A.lua')), 'return "a"');
  await run.drop();

  // Its turn comes and the link still leads nowhere: untested, naming it.
  fs.rmSync(gone, { recursive: true });
  line.turn = true;
  await assert.rejects(pc.sources.freeze({ id: 'r2', project: { name: 'Hollow Game', projectPath: path.join(root, 'default.project.json') }, on: 'den_pc', line }), (e) => e.fault === 'yours' && /src\/Linked/.test(e.message));
});

test('a cancelled run, a hub that went away, an app that is too old and a file that arrives changed', async (t) => {
  let at = Date.now();
  const pc = pcs({ holdMs: 20, now: () => at });
  t.after(pc.close);
  const root = tmp();
  put(root, { ...GAME, 'Packages/Signal.lua': 'return 1' });
  const project = { name: 'Hollow Game', projectPath: path.join(root, 'default.project.json') };
  let halts = 0;
  await assert.rejects(pc.sources.freeze({ id: 'r1', project, on: 'den_pc', halt: () => { halts += 1; if (halts > 1) throw new Error('cancelled'); } }), /cancelled/);
  await until('the cancelled run leaves nothing there', () => !left(pc.appData).length);
  assert.deepEqual(left(pc.hubData), []);

  // The hub starts one and never asks again.
  await pc.devices.call('den_pc', 'code.start', { format: DEVICES_CODE_FORMAT, code: 'lost', project: project.projectPath, name: 'Hollow Game', rules: {} });
  await until('it is frozen', () => left(pc.appData).length === 1);
  await until('it is ready', () => fs.existsSync(path.join(pc.appData, PLAYTESTS_SCRIPTED_EXPORTS_SUBDIR, 'lost', 'frozen.json')));
  at += DEVICES_LINK_PIECES_ABANDONED_MS + 1;
  pc.host.sweep();
  await until('it was given up', () => !left(pc.appData).length);

  const { 'code.read': readIt, ...rest } = pc.devices.methods;
  const { gzipSync } = await import('node:zlib');
  let reads = 0;
  pc.devices.methods = { ...rest, 'code.read': async (p) => { reads += 1; const out = await readIt(p); return reads > 1 ? { data: gzipSync(Buffer.alloc(p.parts.reduce((n, x) => n + x.length, 0))).toString('base64') } : out; } };
  await assert.rejects(pc.sources.freeze({ id: 'r2', project, on: 'den_pc' }), (e) => e.fault === 'gateway' && /did not arrive as it was/.test(e.message));
  assert.deepEqual(left(pc.hubData), []);

  pc.devices.methods = {};
  await assert.rejects(pc.sources.freeze({ id: 'r3', project, on: 'den_pc' }), (e) => e.fault === 'user' && /'den_pc'.*too old.*Update the app/.test(e.message));
  pc.devices.away = true;
  await assert.rejects(pc.sources.freeze({ id: 'r4', project, on: 'den_pc' }), /the code on 'den_pc' could not be taken: 'den_pc' is not connected/);
  pc.devices.away = false;
});

test('a hub and an app that know different things: the run stops, and says which of the two to update', async (t) => {
  const pc = pcs();
  t.after(pc.close);
  const root = tmp();
  put(root, { ...GAME, 'Packages/Signal.lua': 'return 1' });
  const project = { name: 'Hollow Game', projectPath: path.join(root, 'default.project.json') };
  const real = pc.devices.methods;
  for (const [by, said] of [[-1, /'den_pc'.*too old.*Update the app on that PC/], [1, /'den_pc'.*newer than the one on the hub\. Update the hub/]]) {
    pc.devices.methods = { ...real, 'code.start': async () => ({ format: DEVICES_CODE_FORMAT + by }) };
    await assert.rejects(pc.sources.freeze({ id: 'r1', project, on: 'den_pc' }), (e) => e.fault === 'user' && said.test(e.message));
  }
  pc.devices.methods = real;
  // The app's own end: another form starts nothing, and a name it does not know is not passed over.
  assert.deepEqual(await real['code.start']({ format: DEVICES_CODE_FORMAT + 1, code: 'x', project: project.projectPath, rules: {} }), { format: DEVICES_CODE_FORMAT });
  await assert.rejects(real['code.start']({ format: DEVICES_CODE_FORMAT, code: 'x', project: project.projectPath, rules: {}, later: 1 }), /does not know 'later'/);
  assert.deepEqual([left(pc.appData), left(pc.hubData)], [[], []]);
});

test("the place file a project on a paired PC names is frozen there with its code, and comes whole", async (t) => {
  const pc = pcs();
  t.after(pc.close);
  const top = tmp();
  const root = path.join(top, 'repo');
  put(root, { ...GAME, 'Packages/Signal.lua': 'return 1' });
  const project = { name: 'Hollow Game', projectPath: path.join(root, 'default.project.json') };
  const place = path.join(top, 'core.rbxl');
  // More than one piece of the link, and nothing that packs small.
  const bytes = crypto.randomBytes(DEVICES_LINK_CHUNK_BYTES + 1000);
  fs.writeFileSync(place, bytes);
  const note = (file) => fs.writeFileSync(path.join(root, 'default.place-file.json'), JSON.stringify({ file }));
  const freeze = (o = {}) => pc.sources.freeze({ id: 'r1', project, on: 'den_pc', placeThere: true, ...o });
  assert.equal((await freeze()).place, null, 'it names none');
  note('../core.rbxl');
  const other = await freeze({ id: 'r2', placeThere: false });
  assert.equal(other.place, null, 'not asked for');
  await other.drop();
  const frozen = await freeze();
  await frozen.whole;
  assert.deepEqual([frozen.place.from, fs.readFileSync(frozen.place.file).equals(bytes), frozen.code.local_place.file], [place, true, place]);
  const again = await createSources({ rules: createRegistry(), activity: new Activity(createRegistry()), dataDir: pc.hubData }).revive('r1');
  assert.equal(again.place.from, place, 'a restarted gateway has it too');
  await until('nothing of it stays there', () => !left(pc.appData).length);
  await frozen.drop();

  // The note comes with the repo: whatever it names, only a place file that is there, and none of the app's own.
  const secret = path.join(top, 'secret.txt');
  put(pc.appData, { 'kept/own.rbxl': 'x' });
  fs.writeFileSync(secret, 'x');
  const refused = [[secret, /is not a \.rbxl/], ['../gone/core.rbxl', /there is no place file at/], [path.join(pc.appData, 'kept/own.rbxl'), /the gateway app's own/]];
  if (process.platform === 'win32') refused.push(['//den-nas/places/core.rbxl', /on another computer/]);
  else { fs.symlinkSync(secret, path.join(root, 'link.rbxl')); refused.push(['link.rbxl', /is not a \.rbxl/]); }
  for (const [file, said] of refused) {
    note(file);
    await assert.rejects(freeze(), (e) => e.fault === 'yours' && said.test(e.message), file);
    assert.match((await pc.there.game('den_pc', project.projectPath)).place.error, said);
  }
  assert.deepEqual(left(pc.hubData), []);
});

test("what an app says it froze is checked before any of it is written", async (t) => {
  const pc = pcs();
  t.after(pc.close);
  const root = tmp();
  put(root, { ...GAME, 'Packages/Signal.lua': 'return 1' });
  const project = { name: 'Hollow Game', projectPath: path.join(root, 'default.project.json') };
  const real = pc.devices.methods;
  const { gzipSync, gunzipSync } = await import('node:zlib');
  const say = (change) => {
    /** @type {Buffer|null} */ let about = null;
    pc.devices.methods = {
      ...real,
      'code.state': async (p) => {
        const s = await real['code.state'](p);
        if (!s.done) return s;
        const v = JSON.parse(gunzipSync(Buffer.from((await real['code.read']({ code: p.code, parts: [{ file: 0, offset: 0, length: s.done.size }] })).data, 'base64')).toString('utf8'));
        change(v);
        about = Buffer.from(JSON.stringify(v));
        return { ...s, done: { size: about.length } };
      },
      'code.read': async (p) => (p.parts[0].file === 0 ? { data: gzipSync(/** @type {Buffer} */ (about)).toString('base64') } : real['code.read'](p)),
    };
  };
  const outside = path.join(pc.hubData, 'outside.lua');
  for (const [change, said] of /** @type {[(v: *) => void, RegExp][]} */ ([
    [(v) => { v.files[0][0] = 'files/../../../outside.lua'; }, /not every PC can keep/],
    [(v) => { v.files[0][0] = 'outside.lua'; }, /no file of a run/],
    [(v) => { v.files[0][0] = 'files/con:x.lua'; }, /not every PC can keep/],
    [(v) => { v.repoDir = '../..'; }, /not a file name/],
    [(v) => { v.later = 1; }, /its app says 'later' of it, which the hub does not know/],
    [(v) => { delete v.place; }, /does not say which place file it goes with/],
    [(v) => { v.place = { kept: 'place/core.rbxl', from: '/places/core.rbxl' }; }, /did not send the place file/],
    [(v) => { v.place = { kept: '../core.rbxl', from: '/places/core.rbxl' }; v.files[0][0] = '../core.rbxl'; }, /not every PC can keep/],
    [(v) => { v.files[0][0] = 'place/core.rbxl'; }, /no file of a run/],
    ...(process.platform === 'linux' ? [] : [/** @type {[(v: *) => void, RegExp]} */ ([(v) => { v.files[1][0] = v.files[0][0].toUpperCase().replace('FILES/', 'files/'); }, /only in upper and lower case/])]),
  ])) {
    say(change);
    await assert.rejects(pc.sources.freeze({ id: 'r1', project, on: 'den_pc' }), said);
  }
  assert.equal(fs.existsSync(outside), false);
  assert.deepEqual(left(pc.hubData), []);
});

test('repoOf: one repo, however each PC reaches it', () => {
  const same = ['https://github.com/Alex/Hollow.git', 'git@github.com:alex/hollow.git', 'ssh://git@github.com/alex/hollow', 'https://alex:token@github.com/alex/hollow/'];
  assert.deepEqual([...new Set(same.map(repoOf))], ['github.com/alex/hollow']);
  assert.notEqual(repoOf('https://github.com/alex/other'), repoOf(same[0]));
  assert.equal(repoOf('C:\\repos\\hollow.git'), 'c:/repos/hollow');
});

// ---------------------------------------------------------------- run_playtest itself

/** A gateway whose project 'Game' is on a PC (null: the hub), called by an agent on another (null: the hub). */
function gateway(t, { host = null, caller = null, values = {}, open = undefined } = {}) {
  const root = runTmp();
  const one = oneProject(root);
  Object.assign(one.project, { host });
  const pc = pcs();
  t.after(pc.close);
  const s = setup({ projects: one.projects, devices: pc.devices, values, dataDir: pc.hubData, ...(open ? { open } : {}) });
  const copied = [];
  const files = {
    device: caller,
    where: (given) => { const m = /^(\w{2,}):(.+)$/.exec(given); return { machine: (m ? m[1] : caller) === 'mia' ? null : m ? m[1] : caller, path: m ? m[2] : given }; },
    stat: async ({ path: at }) => ({ path: at, kind: fs.existsSync(at) ? 'folder' : 'none', size: 0, modifiedAt: 0, inside: true }),
    copy: async ({ path: at }) => { copied.push(at); const to = path.join(pc.hubData, 'from-machines', 'x'); fs.cpSync(at, to, { recursive: true }); return to; },
  };
  return { root, pc, copied, ...one, ...s, ask: async (args) => { const over = pc.agentCall(args); try { return await s.run({ project: 'Game', ...args }, { intent: 'Check the round flow', files }); } finally { over(); } } };
}

test('run_playtest: a project on a paired PC is tested as one of the hub is, for an agent on either', async (t) => {
  for (const caller of ['den_pc', null]) {
    const g = gateway(t, { host: 'den_pc', caller });
    const { value } = await g.ask({});
    assert.equal(value.ok, true, value.error);
    assert.ok(value.units.passed > 0 && value.suites.passed > 0);
    assert.deepEqual([value.code.machine, value.code_on, value.code_folder], ['den_pc', 'den_pc', path.dirname(g.project.projectPath)]);
  }
});

test('run_playtest: a PC that goes away once its code is frozen changes nothing for the run', async (t) => {
  const g = gateway(t, { host: 'den_pc', caller: 'den_pc' });
  const call = g.pc.devices.call;
  let after = 0;
  g.pc.devices.call = async (m, method, params) => {
    // All of it has come: the hub says so, and nobody is there.
    if (method === 'code.drop') g.pc.devices.away = true;
    if (g.pc.devices.away) after += 1;
    return call(m, method, params);
  };
  const { value } = await g.ask({});
  assert.equal(value.ok, true, value.error);
  assert.ok(value.units.passed > 0 && value.suites.passed > 0);
  assert.equal(after, 1, 'nothing more is asked of it');
});

test("run_playtest: a place file for a project on a paired PC is the one the call brought, else the one the project names there", async (t) => {
  const opened = [];
  const g = gateway(t, { host: 'den_pc', caller: 'den_pc', values: { global: { 'playtests.placesAgentsCantPlaytest': ['777'] } }, open: async (_a, _n, callCtx) => { opened.push(callCtx.runPlace && fs.readFileSync(callCtx.runPlace.file, 'utf8')); } });
  const at = path.join(g.root, 'hollow.rbxl');
  fs.writeFileSync(at, 'the place');
  const note = placeFileNoteOf(g.project.projectPath);
  const { value } = await g.ask({ place_file: at });
  assert.equal(value.ok, true, value.error);
  assert.deepEqual([opened, value.code.machine, value.code.local_place.file], [['the place'], 'den_pc', at]);
  const its = path.join(g.root, 'core.rbxl');
  fs.writeFileSync(its, "the project's own");
  fs.writeFileSync(note, JSON.stringify({ file: its }));
  const named = await g.ask({});
  assert.deepEqual([named.value.ok, opened.at(-1), named.value.code.local_place.file], [true, "the project's own", its], named.value.error);
  await g.ask({ place_file: at });
  assert.equal(opened.at(-1), 'the place', 'the one the call gives counts');
  // The list of places agents can't playtest goes by the file's name there.
  fs.writeFileSync(path.join(g.root, '777.rbxl'), 'x');
  fs.writeFileSync(note, JSON.stringify({ file: path.join(g.root, '777.rbxl') }));
  const before = opened.length;
  const listed = await g.ask({});
  assert.match(listed.value.error, /Place 777 is on the Places agents can't playtest list/);
  fs.writeFileSync(note, '{');
  assert.match((await g.ask({})).value.error, /is not valid JSON/);
  assert.equal(opened.length, before, 'nothing opened');
});

test("run_playtest: a suite of another project's place is sent to that project on the same paired PC, not to the hub's of that place", async (t) => {
  const g = gateway(t, { host: 'den_pc', caller: 'den_pc' });
  const dir = path.dirname(g.project.projectPath);
  put(dir, { 'playtest.json': JSON.stringify({ settings: 'ReplicatedStorage.Settings', place: { set: 'Places.StandIn', row: 'Places.Here', name: 'Places.Here.Name' } }) });
  fs.writeFileSync(path.join(g.repo.server, 'Suites', 'Pick.lua'), '-- place = 222\nreturn function(t) end');
  const others = [{ id: 'hub2', host: null }, { id: 'p2', host: 'den_pc' }].map((p) => ({ ...p, name: 'Orchard', projectPath: path.join(dir, 'orchard.project.json'), placeIds: [222] }));
  const { find } = g.projects;
  Object.assign(g.projects, { find: (q) => { const project = others.find((p) => p.id === q); return project ? { project } : find(q); }, list: () => [{ id: 'p1' }, ...others.map(({ id }) => ({ id }))] });
  const { value } = await g.ask({ suites: ['Pick'] });
  assert.deepEqual([value.verdict, value.run_in], ['untested', [{ project: 'p2', name: 'Orchard', suites: ['Pick'] }]], value.error);
});

test('run_playtest: two calls with one idempotency_key start one run, also while another PC is asked about the project', async (t) => {
  const g = gateway(t, { host: 'den_pc', caller: 'den_pc' });
  const both = await Promise.all([g.ask({ idempotency_key: 'k' }), g.ask({ idempotency_key: 'k' })]);
  assert.equal(g.feature.runs.list().length, 1);
  assert.deepEqual(both.map(({ shown }) => [shown.verdict === 'passed', shown.resent]), [[true, undefined], [true, true]]);
  // A call that was refused leaves the key free.
  const bad = { idempotency_key: 'k2', source_dir: '' };
  assert.deepEqual((await Promise.all([g.ask(bad), g.ask(bad)])).map(({ value }) => value.error), ['source_dir is empty.', 'source_dir is empty.']);
});

test('run_playtest: a hub that restarts before it has the code of a source_dir there says so, and tests nothing else', async (t) => {
  for (const [args, said] of [[{ source_dir: true }, /^nothing was tested: the gateway restarted before it had the code of '.*clone' from 'den_pc'.*Run it again/], [{}, null]]) {
    const g = gateway(t, { host: 'den_pc', caller: 'den_pc' });
    const clone = path.join(g.root, 'clone');
    fs.mkdirSync(clone);
    // Its app is still at it when the hub stops.
    const call = g.pc.devices.call;
    let asked = false;
    g.pc.devices.call = async (m, method, params) => { if (method !== 'code.state') return call(m, method, params); asked = true; await new Promise((r) => { setTimeout(r, 20); }); return { version: 1, doing: 'freezing', began: true }; };
    void g.ask({ async: true, ...(args.source_dir ? { source_dir: clone } : {}) });
    await until('its app is asked', () => asked);
    const runs = path.join(g.pc.hubData, PLAYTESTS_SCRIPTED_RUNS_FILE);
    await until('the run is on the disk', () => fs.existsSync(runs) && Object.keys(JSON.parse(fs.readFileSync(runs, 'utf8')).waiting).length === 1);
    const [run] = g.feature.runs.list();
    g.feature.updateHeld();
    g.feature.drain();
    await g.feature.stop();

    g.pc.devices.call = call;
    const opened = [];
    const next = setup({ projects: g.projects, devices: g.pc.devices, dataDir: g.pc.hubData, ids: 'next', open: async () => { opened.push(1); } });
    await next.feature.start();
    await until('it ended', () => next.feature.runs.list().find((r) => r.id === run.id)?.state !== 'running');
    const answer = next.feature.runs.answer(run.id);
    if (said) {
      assert.deepEqual([next.feature.runs.list()[0].state, opened.length], ['untested', 0]);
      assert.match(JSON.stringify(answer.error ?? answer.games?.[0]?.error).replaceAll('\\\\', '\\').slice(1), said);
    } else {
      assert.equal(next.feature.runs.list()[0].state, 'passed', JSON.stringify(answer).slice(0, 400));
      assert.equal(answer.code.machine, 'den_pc', 'the project there, as it is now');
      assert.match(JSON.stringify(answer.code.changed_since_call), /restart/);
    }
    await next.feature.stop();
  }
});

test('run_playtest: what the gateway notes about a folder is not a caller\'s to say', async (t) => {
  const g = gateway(t);
  const { value } = await g.ask({ code_on: 'den_pc', in_repo: { file: 'default.project.json', origin: '' }, staged_inside: true });
  assert.equal(value.ok, true, value.error);
  assert.deepEqual([value.code_on, value.code.machine, g.pc.calls.length], [undefined, undefined, 0], "the hub's own folder, as ever");
});

test("run_playtest: a project of the hub's with a folder on the caller's PC: source_dir is read there, staged_dir comes over", async (t) => {
  const g = gateway(t, { caller: 'den_pc' });
  const home = path.dirname(g.project.projectPath);
  const [origin, clone, staged] = ['origin.git', 'clone', 'staged'].map((n) => path.join(g.root, n));
  git(g.root, 'init', '--quiet', '--bare', '-b', 'main', origin);
  git(home, 'init', '--quiet', '-b', 'main');
  git(home, 'remote', 'add', 'origin', origin);
  git(home, 'add', path.basename(g.project.projectPath), 'src');
  git(home, 'commit', '--quiet', '-m', 'first');
  git(home, 'push', '--quiet', 'origin', 'main');
  git(g.root, 'clone', '--quiet', origin, clone);
  put(clone, { 'src/New.lua': 'return 1\n' });
  const source = await g.ask({ source_dir: clone });
  assert.equal(source.value.ok, true, source.value.error);
  assert.deepEqual([source.value.code.source, source.value.code.machine], ['source_dir', 'den_pc']);
  assert.deepEqual([source.value.code_on, source.value.code_folder], ['den_pc', clone]);
  const plain = await g.ask({});
  assert.ok(plain.value.code_on && plain.value.code_on !== 'den_pc', 'a name that is only the hub\'s: the answer says the hub\'s folder was tested');
  assert.equal(plain.value.code_folder, home);

  put(staged, { 'staged.json': JSON.stringify({ code: 'code' }), [`code/${path.relative(home, g.repo.server).replaceAll('\\', '/')}/Units/Extra.lua`]: 'return {}\n' });
  const over = await g.ask({ staged_dir: staged });
  assert.equal(over.value.ok, true, over.value.error);
  assert.deepEqual(g.copied, [staged]);
  assert.deepEqual([over.value.code.machine, over.value.code.staged.folder], [undefined, staged], 'as its caller wrote it');
});

test("run_playtest: a folder and a project on two PCs that can't be put together is refused, naming both", async (t) => {
  const g = gateway(t, { host: 'den_pc', caller: null });
  const { value } = await g.ask({ source_dir: g.root });
  assert.equal(value.ok, false);
  assert.match(value.error, /source_dir '.*' is on .*, and Game is a project on 'den_pc'/);
});

test("run_playtest: project 'all' is every project on the PC the agent runs on; the others are named with how to test them", async (t) => {
  const g = gateway(t, { host: 'den_pc', caller: null });
  const { value } = await g.ask({ project: 'all' });
  assert.match(value.error, /on 'den_pc'.*name it: 'p1'/);
  const there = gateway(t, { host: 'den_pc', caller: 'den_pc' });
  const all = await there.ask({ project: 'all' });
  assert.equal(all.value.ok, true, JSON.stringify(all.value).slice(0, 400));
});
