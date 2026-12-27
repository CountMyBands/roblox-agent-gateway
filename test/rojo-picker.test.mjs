// The "Host a Rojo project here" picker (src/features/rojo/picker.js, the
// /api/rojo/picker routes, dashboard/views/hostRojo.js): the recent and found
// projects on a machine, one folder at a time for autocomplete (inside the
// home folder unless it is a known project's), and a pasted git link cloned
// there and hosted. The hub's disk is a temp folder; a machine paired by code
// is a real app in-process (helpers.mjs appMachine) whose Rojo host
// (devices/rojoHost.js) reads another temp folder, with fake Rojo processes
// (fakes.js FakeRojoProcesses) and fake runners for git: nothing real is
// reached. The app's own end (rojo.picker.*) is test/devices-rojo-host.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { FakeRojoProcesses } from '../src/features/rojo/fakes.js';
import { createPicker, isGitUrl, repoName } from '../src/features/rojo/picker.js';
import { createRojoHost } from '../src/devices/rojoHost.js';
import { Activity } from '../src/core/activity.js';
import { appMachine, mockMachine, startGateway, tmpDir, waitFor } from './helpers.mjs';
import { ROJO_PICKER_LIST_MAX, ROJO_PICKER_RECENT_FILE } from '../src/constants/rojo.js';

globalThis.location = /** @type {*} */ ({ hash: '', pathname: '/', search: '', origin: 'http://127.0.0.1:1', port: '1' });
globalThis.sessionStorage = /** @type {*} */ ({ getItem: () => null, setItem: () => {} });
globalThis.history = /** @type {*} */ ({ replaceState: () => {} });
const H = await import('../dashboard/views/hostRojo.js');

/** Writes files below a root. @param {string} root @param {(string|[string, string])[]} rels */
function files(root, rels) {
  for (const entry of rels) {
    const [rel, name] = Array.isArray(entry) ? entry : [entry, 'x'];
    const f = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify({ name, tree: { $className: 'DataModel' } }));
  }
}

/** A hub home with Alex's layout: repos in Documents/GitHub, plus the folders the search must skip. */
function hubHome() {
  const home = tmpDir();
  files(path.join(home, 'Documents', 'GitHub'), [
    ['Hollow-Game/default.project.json', 'Hollow Game'],
    ['Prairie-Fort/game.project.json', '[Game] Prairie Fort'],
    ['Prairie-Fort/lobby.project.json', '[Lobby] Prairie Fort'],
    ['UI/_skill_work/lab.project.json', 'ui-lab-sync'],
    'Deep/a/b/too-deep.project.json',
    'node_modules/pkg/default.project.json',
    '.cache/x/default.project.json',
  ]);
  fs.mkdirSync(path.join(home, 'Documents', 'GitHub', 'Empty-Repo'));
  return home;
}

/** A Rules registry stand-in Activity's Decisions need (constants only). */
const rulesStub = /** @type {*} */ ({ def: () => { throw new Error('no rules here'); }, effective: () => ({}) });

test('remembering a project leaves an unreadable recent list intact', () => {
  const dataDir = tmpDir();
  const file = path.join(dataDir, ROJO_PICKER_RECENT_FILE);
  fs.writeFileSync(file, '{broken');
  const activity = new Activity(rulesStub);
  const picker = createPicker({ hub: () => 'win', projects: () => [], activity, dataDir });
  picker.remember('win', { projectPath: 'default.project.json', name: 'Hollow Game' });
  assert.equal(fs.readFileSync(file, 'utf8'), '{broken');
  assert.ok(activity.list().some((e) => e.message?.includes(file)));
});

test('the hub: recent projects first (the gateway\'s own, then ones added before), then project files found in the usual folders, bounded', async () => {
  const home = hubHome();
  const dataDir = tmpDir();
  const harbor = path.join(home, 'Documents', 'GitHub', 'Hollow-Game', 'default.project.json');
  const known = [{ id: 'harbor', name: 'Hollow Game', projectPath: harbor, folderPath: path.dirname(harbor), machine: 'win', state: 'running' }];
  const activity = new Activity(rulesStub);
  const picker = createPicker({ hub: () => 'win', host: () => ({ kind: 'local', os: 'windows', home }), projects: () => known, activity, dataDir });
  picker.remember('win', { projectPath: 'D:\\Old\\Gone\\default.project.json', name: 'Gone Game' });
  picker.remember('win', { projectPath: harbor, name: 'Hollow Game' });

  const out = /** @type {*} */ (await picker.detect('win'));
  assert.deepEqual(out.recent.map((r) => [r.name, Boolean(r.known)]), [['Hollow Game', true], ['Gone Game', false]], 'the known one once, then the remembered one');
  assert.deepEqual(out.found.map((f) => path.relative(home, f.projectPath).split(path.sep).join('/')).sort(), [
    'Documents/GitHub/Prairie-Fort/game.project.json',
    'Documents/GitHub/Prairie-Fort/lobby.project.json',
    'Documents/GitHub/UI/_skill_work/lab.project.json',
  ], 'not Hollow Game again, not too deep, not in node_modules or a hidden folder');
  assert.equal(out.found.find((f) => f.file === 'lobby.project.json').name, '[Lobby] Prairie Fort', 'named from the project file, not its folder');
  assert.equal(out.found.find((f) => f.file === 'game.project.json').name, '[Game] Prairie Fort', 'each project file keeps its own name');
  assert.equal(out.home, home);
  assert.equal(out.sep, '\\');
  assert.equal(out.cloneFolder, path.join(home, 'Documents', 'GitHub'));
  const saved = JSON.parse(fs.readFileSync(path.join(dataDir, ROJO_PICKER_RECENT_FILE), 'utf8'));
  assert.deepEqual(saved.machines.win.map((r) => r.name), ['Hollow Game', 'Gone Game'], 'newest first');
});

test("a machine's own folders (rojo.picker.folders) replace the usual ones, and a git link clones into the first", async () => {
  const home = hubHome();
  files(path.join(home, 'Code'), [['Obby/default.project.json', 'Obby']]);
  const picker = createPicker({ hub: () => 'win', host: () => ({ kind: 'local', os: 'windows', home }), projects: () => [], activity: new Activity(rulesStub), dataDir: tmpDir(), folders: (m) => (m === 'win' ? ['~/Code'] : []) });
  const out = /** @type {*} */ (await picker.detect('win'));
  assert.deepEqual(out.found.map((f) => f.name), ['Obby'], 'only the folders set for this machine are searched');
  assert.equal(out.cloneFolder, path.join(home, 'Code'));
});

test('the hub: one folder at a time for autocomplete, inside the home folder or a known project only (one Decision per folder)', async () => {
  const home = hubHome();
  const outsideProject = path.join(tmpDir(), 'Elsewhere', 'default.project.json');
  files(path.dirname(path.dirname(outsideProject)), ['Elsewhere/default.project.json']);
  const activity = new Activity(rulesStub);
  const known = [{ id: 'else', name: 'Elsewhere', projectPath: outsideProject, folderPath: path.dirname(outsideProject), machine: 'win' }];
  const picker = createPicker({ hub: () => 'win', host: () => ({ kind: 'local', os: 'windows', home }), projects: () => known, activity, dataDir: tmpDir() });

  const gh = /** @type {*} */ (await picker.list('win', path.join(home, 'Documents', 'GitHub')));
  assert.deepEqual(gh.entries.map((e) => `${e.kind}:${e.name}`), ['dir:.cache', 'dir:Deep', 'dir:Empty-Repo', 'dir:Hollow-Game', 'dir:node_modules', 'dir:Prairie-Fort', 'dir:UI']);
  assert.equal(gh.parent, path.join(home, 'Documents'));
  const orchard = /** @type {*} */ (await picker.list('win', '~/Documents/GitHub/Prairie-Fort'));
  assert.deepEqual(orchard.entries.map((e) => `${e.kind}:${e.name}`), ['project:game.project.json', 'project:lobby.project.json'], '~ is the home folder; only project files, not other files');
  assert.equal((/** @type {*} */ (await picker.list('win', path.join(home, 'nope')))).missing, true);

  const root = /** @type {*} */ (await picker.list('win', 'C:\\Windows'));
  assert.deepEqual([root.refused, root.reason, root.outside], [true, 'rojo.ROJO_PICKER_HOME_ONLY', true]);
  await picker.list('win', 'C:\\Windows');
  assert.equal(activity.list().filter((e) => e.kind === 'decision' && e.constant === 'rojo.ROJO_PICKER_HOME_ONLY').length, 1, 'one Decision per folder, not per keystroke');
  const elsewhere = /** @type {*} */ (await picker.list('win', path.dirname(outsideProject)));
  assert.deepEqual(elsewhere.entries.map((e) => e.name), ['default.project.json'], "a known project's folder outside home may be listed");
  assert.match(String((/** @type {*} */ (await picker.list('win', 'relative/dir'))).error), /Not a full path/);
});

test('git links: https, ssh and git@ only, never one carrying a password or token, and never anything a shell or git would read as an option', () => {
  for (const ok of ['https://github.com/alex/Hollow-Game.git', 'https://github.com/alex/Hollow-Game', 'git@github.com:alex/Hollow-Game.git', 'ssh://git@github.com/alex/harbor.git']) assert.ok(isGitUrl(ok), ok);
  for (const bad of ['https://alex:ghp_abc@github.com/alex/x.git', 'https://ghp_abc@github.com/alex/x.git', '--upload-pack=touch /tmp/x', 'ext::sh -c touch', "git@github.com:alex/x'; rm -rf ~", 'file:///etc', 'C:\\Users\\alex', 'http://github.com/a/b']) assert.equal(isGitUrl(bad), false, bad);
  assert.equal(repoName('https://github.com/alex/Hollow-Game.git'), 'Hollow-Game');
  assert.equal(repoName('git@github.com:alex/protect.git/'), 'protect');
  assert.equal(H.repoNameOf('git@github.com:alex/Hollow-Game.git'), 'Hollow-Game', 'the window shows the same name');
});

test('the hub clones through the process runner (git), never a shell', async () => {
  const home = hubHome();
  /** @type {{command: string, args: string[]}[]} */
  const calls = [];
  const run = async (/** @type {string} */ command, /** @type {string[]} */ args) => {
    calls.push({ command, args });
    files(args.at(-1), ['default.project.json', 'places/test.project.json']);
    return { code: 0, stdout: '', stderr: '' };
  };
  const picker = createPicker({ hub: () => 'win', host: () => ({ kind: 'local', os: 'windows', home }), projects: () => [], activity: new Activity(rulesStub), run, dataDir: tmpDir() });
  const out = /** @type {*} */ (await picker.clone('win', 'https://github.com/alex/Sprint-Game.git'));
  const dest = path.join(home, 'Documents', 'GitHub', 'Sprint-Game');
  assert.deepEqual(calls, [{ command: 'git', args: ['clone', '--quiet', '--', 'https://github.com/alex/Sprint-Game.git', dest] }]);
  assert.deepEqual(out.projects, [path.join(dest, 'default.project.json'), path.join(dest, 'places', 'test.project.json')], 'the top one first');
  const failing = createPicker({ hub: () => 'win', host: () => ({ kind: 'local', os: 'windows', home }), projects: () => [], activity: new Activity(rulesStub), run: async () => ({ code: 128, stdout: '', stderr: "fatal: could not read Username for 'https://github.com'" }), dataDir: tmpDir() });
  assert.match(String((/** @type {*} */ (await failing.clone('win', 'https://github.com/alex/Private.git'))).error), /could not read Username/);
});

test('a machine paired by code: its app reads its own disk in its own path style (a Mac from a Windows hub), and an unreachable app says why', async () => {
  /** @type {{method: string, params: *}[]} */
  const calls = [];
  let reachable = true;
  const answers = /** @type {Record<string, (p: *) => *>} */ ({
    'rojo.picker.detect': () => ({ os: 'mac', home: '/Users/tester', files: [
      { file: '/Users/tester/Documents/GitHub/Hollow-Game/default.project.json', name: 'Hollow Game' },
      { file: '/Users/tester/Games/prairie-fort/default.project.json', name: '[Game] Prairie Fort' },
      { file: '/Users/tester/Games/unnamed/default.project.json', name: ' ' },
    ] }),
    'rojo.picker.list': (p) => (p.dir.startsWith('/Users/tester') ? { home: '/Users/tester', entries: ['d/Hollow-Game', 'x/junk', 'f/default.project.json'] } : { home: '/Users/tester', outside: true }),
    'rojo.picker.clone': (p) => (p.url.endsWith('Two.git')
      ? { dir: '/Users/tester/Documents/GitHub/Two', files: ['/Users/tester/Documents/GitHub/Two/places/lobby.project.json', '/Users/tester/Documents/GitHub/Two/game.project.json'] }
      : { exists: true, dir: '/Users/tester/Documents/GitHub/Obby-Rush' }),
  });
  const call = async (/** @type {string} */ method, /** @type {*} */ params) => {
    calls.push({ method, params });
    if (!reachable) throw new Error("the app's link closed");
    return answers[method](params);
  };
  const activity = new Activity(rulesStub);
  const picker = createPicker({ hub: () => 'win', host: () => ({ kind: 'device', os: 'mac', call: /** @type {*} */ (call) }), projects: () => [], activity, dataDir: tmpDir() });

  const out = /** @type {*} */ (await picker.detect('agent'));
  assert.deepEqual(out.found.map((f) => [f.name, f.projectPath]), [
    ['Hollow Game', '/Users/tester/Documents/GitHub/Hollow-Game/default.project.json'],
    ['[Game] Prairie Fort', '/Users/tester/Games/prairie-fort/default.project.json'],
    ['unnamed', '/Users/tester/Games/unnamed/default.project.json'],
  ], 'named from each project file there, else its folder');
  assert.deepEqual([out.home, out.sep, out.cloneFolder], ['/Users/tester', '/', '/Users/tester/Documents/GitHub']);
  assert.deepEqual(calls[0], { method: 'rojo.picker.detect', params: { folders: ['~/Documents/GitHub', '~/Documents/Games', '~/Games', '~/Developer', '~/Projects'] } }, "the Mac's usual folders, expanded there");

  const gh = /** @type {*} */ (await picker.list('agent', '/Users/tester/Documents/GitHub/'));
  assert.deepEqual(gh.entries, [{ kind: 'dir', name: 'Hollow-Game' }, { kind: 'project', name: 'default.project.json' }], 'only folders and project files, folders first');
  assert.equal(calls.at(-1)?.params.dir, '/Users/tester/Documents/GitHub', 'a typed trailing slash lists the same folder');
  const etc = /** @type {*} */ (await picker.list('agent', '/etc'));
  assert.deepEqual([etc.refused, etc.reason], [true, 'rojo.ROJO_PICKER_HOME_ONLY'], 'the Mac checks its own home folder');
  const asked = calls.length;
  assert.match(String((/** @type {*} */ (await picker.list('agent', 'C:\\Users'))).error), /Not a full path on 'agent'/, "a Windows path is not one on the Mac");
  assert.equal(calls.length, asked, 'a bad path never reaches the app');

  const two = /** @type {*} */ (await picker.clone('agent', 'git@github.com:alex/Two.git'));
  assert.deepEqual(two, { dir: '/Users/tester/Documents/GitHub/Two', projects: ['/Users/tester/Documents/GitHub/Two/game.project.json', '/Users/tester/Documents/GitHub/Two/places/lobby.project.json'] }, 'the top one first');
  const again = /** @type {*} */ (await picker.clone('agent', 'https://github.com/alex/Obby-Rush.git'));
  assert.deepEqual([again.exists, again.dir], [true, '/Users/tester/Documents/GitHub/Obby-Rush'], 'never over an existing folder');
  const token = /** @type {*} */ (await picker.clone('agent', 'https://alex:tok@github.com/alex/x.git'));
  assert.match(token.error, /no password or token/);
  assert.equal(calls.filter((c) => c.method === 'rojo.picker.clone').length, 2, 'a refused link never reaches the machine');
  reachable = false;
  assert.match(String((/** @type {*} */ (await picker.list('agent', '/Users/tester'))).error), /Could not list \/Users\/tester on 'agent': the app's link closed/);
});

test('through the API: the hub reads its own disk; a machine paired by code through its app; a clone and observe mode go through full()', async (t) => {
  const home = hubHome();
  // The app runs here, so its machine is this PC's OS and its disk a temp folder.
  const hereOs = process.platform === 'win32' ? 'windows' : 'mac';
  const appHome = tmpDir();
  const gh = path.join(appHome, 'Documents', 'GitHub');
  files(gh, [['Hollow-Game/default.project.json', 'hollow-game']]);
  /** @type {string[][]} */
  const gitRuns = [];
  /** @type {import('../src/machines/hosts/common.js').Run} */
  const appGit = async (_command, args) => {
    gitRuns.push(args);
    if (args.at(-2) !== 'https://github.com/alex/Obby-Rush.git') return { code: 128, stdout: '', stderr: 'fatal: repository not found' }; // not-a-rule: git's exit code
    files(args.at(-1), [['default.project.json', 'obby-rush']]);
    return { code: 0, stdout: '', stderr: '' };
  };
  const served = new FakeRojoProcesses({ firstPid: 7100 }); // not-a-rule: fake pids
  const real = createRojoHost({ dataDir: tmpDir(), processes: served.adapter(), rojoCommand: 'rojo-fake', run: appGit, home: appHome, reveal: async () => {} });
  /** @type {string[]} every rojo.* the app was asked */
  const asked = [];
  const rojoHost = { ...real, methods: Object.fromEntries(Object.entries(real.methods).map(([name, fn]) => [name, (/** @type {*[]} */ ...a) => { asked.push(name); return /** @type {*} */ (fn)(...a); }])) };
  const g = await startGateway([mockMachine('win', { MOCK_STUDIOS: '[]' }, { label: 'Windows PC' }), appMachine('agent', { MOCK_STUDIOS: '[]' }, { label: "Alex's MacBook", os: hereOs, rojoHost })], {
    mode: 'full',
    values: [{ rule: 'rojo.mayHost', scope: 'machine', target: 'agent', value: 'yes' }],
    deps: { features: { rojo: { pickerHome: home, pickerOs: 'windows' } } },
  });
  t.after(() => g.close());

  const hub = await g.api('GET', '/rojo/picker/win');
  assert.equal(hub.status, 200, hub.text);
  assert.ok(hub.body.found.some((f) => f.name === '[Game] Prairie Fort'));
  assert.ok(hub.body.found.some((f) => f.name === '[Lobby] Prairie Fort'));
  const ls = await g.api('GET', `/rojo/picker/win/list?dir=${encodeURIComponent('~/Documents/GitHub')}`);
  assert.equal(ls.status, 200, ls.text);
  assert.ok(ls.body.entries.length <= ROJO_PICKER_LIST_MAX);
  assert.equal((await g.api('GET', `/rojo/picker/win/list?dir=${encodeURIComponent('C:\\Windows')}`)).status, 403, 'outside home: refused, naming the constant');

  const agent = await g.api('GET', '/rojo/picker/agent');
  assert.equal(agent.status, 200, agent.text);
  assert.deepEqual(agent.body.found.map((f) => f.name), ['hollow-game']);
  assert.equal((await g.api('GET', '/rojo/picker/nobody')).status, 404);

  const cloned = await g.api('POST', '/rojo/picker/agent/clone', { url: 'https://github.com/alex/Obby-Rush.git' });
  assert.equal(cloned.status, 201, cloned.text);
  assert.deepEqual([cloned.body.cloned, cloned.body.project.name, cloned.body.project.machine], [path.join(gh, 'Obby-Rush'), 'obby-rush', 'agent']);
  await waitFor(() => served.onPort(cloned.body.project.port), 10000, 'the clone to be served there at once');
  assert.equal((await g.api('POST', '/rojo/picker/agent/clone', { url: 'https://alex:tok@github.com/alex/x.git' })).status, 400);
  assert.equal(gitRuns.length, 1, 'a refused link never reaches git there');

  // Removed, it stays in Recent.
  assert.equal((await g.api('DELETE', `/rojo/projects/${encodeURIComponent(cloned.body.project.id)}`)).status, 200);
  const after = (await g.api('GET', '/rojo/picker/agent')).body;
  assert.deepEqual(after.recent.map((r) => [r.name, Boolean(r.known)]), [['obby-rush', false]]);

  // Observe mode: nothing reaches the app and nothing is cloned; the hub's own disk is still read.
  g.gw.router.mode = 'observe';
  const before = asked.length;
  assert.equal((await g.api('GET', '/rojo/picker/agent')).status, 409);
  assert.equal((await g.api('GET', `/rojo/picker/agent/list?dir=${encodeURIComponent(appHome)}`)).status, 409);
  assert.equal((await g.api('POST', '/rojo/picker/win/clone', { url: 'https://github.com/alex/Obby-Rush.git' })).status, 409);
  assert.deepEqual(asked.slice(before), []);
  assert.equal((await g.api('GET', '/rojo/picker/win')).status, 200);
  assert.equal((await g.api('GET', '/rojo/picker/win', undefined, { as: null })).status, 401, 'the hub admin token only');
});

test('the window: the box is a search, a path or a git link, and its list follows', () => {
  assert.deepEqual(['hollow', '/Users/tester', '~/Doc', 'C:\\Users', 'C:', 'https://github.com/a/b', 'git@github.com:a/b.git'].map(H.queryKind), ['search', 'path', 'path', 'path', 'path', 'git', 'git']);
  assert.deepEqual(H.splitPath('/Users/tester/Doc'), { dir: '/Users/tester/', leaf: 'Doc' });
  assert.deepEqual(H.splitPath('C:\\Users\\jo'), { dir: 'C:\\Users\\', leaf: 'jo' });
  assert.equal(H.expandHome('~/Documents/', '/Users/tester', '/'), '/Users/tester/Documents/');
  assert.equal(H.tildify('C:\\Users\\Alex\\Documents\\GitHub', 'C:\\Users\\alex', '\\'), '~\\Documents\\GitHub');
  const entries = [{ name: 'Hollow-Game', kind: 'dir' }, { name: 'Prairie-Fort', kind: 'dir' }, { name: 'my-hollow', kind: 'dir' }, { name: '.git', kind: 'dir' }, { name: 'default.project.json', kind: 'project' }];
  assert.deepEqual(H.filterEntries(/** @type {*} */ (entries), 'hollow').map((e) => e.name), ['Hollow-Game', 'my-hollow'], 'starting with it first; hidden ones hidden');
  assert.deepEqual(H.tabComplete(/** @type {*} */ (entries), 'Pra'), { name: 'Prairie-Fort', kind: 'dir' });
  assert.deepEqual(H.tabComplete(/** @type {*} */ ([{ name: 'Hollow-Game', kind: 'dir' }, { name: 'Hollow-Gang', kind: 'dir' }]), 'h'), { name: 'Hollow-Ga', kind: null });

  const picker = { home: '/Users/tester', sep: '/', cloneFolder: '/Users/tester/Documents/GitHub', recent: [{ name: 'Hollow Game', projectPath: '/Users/tester/Documents/GitHub/Hollow-Game/default.project.json', folder: '/Users/tester/Documents/GitHub/Hollow-Game' }], found: [{ name: 'Prairie-Fort', projectPath: '/Users/tester/Games/orchard/lobby.project.json', folder: '/Users/tester/Games/orchard' }] };
  const open = H.buildGroups({ query: '', picker, listing: null });
  assert.deepEqual(open.map((g) => [g.label, g.rows.map((r) => [r.title, r.sub])]), [['Recent', [['Hollow Game', '~/Documents/GitHub/Hollow-Game']]], ['Found', [['Prairie-Fort', '~/Games/orchard · lobby']]]]);
  assert.deepEqual(H.buildGroups({ query: 'prairie', picker, listing: null }).map((g) => g.label), ['Found']);
  const git = H.buildGroups({ query: 'https://github.com/alex/Obby-Rush.git', picker, listing: null });
  assert.deepEqual(git[0].rows.map((r) => [r.kind, r.title, r.sub]), [['clone', 'Clone Obby-Rush', '~/Documents/GitHub/Obby-Rush']]);
  const listing = { dir: '/Users/tester/Documents/GitHub', parent: '/Users/tester/Documents', entries: /** @type {*} */ (entries) };
  assert.deepEqual(H.buildGroups({ query: '~/Documents/GitHub/', picker, listing })[0].rows.map((r) => `${r.kind}:${r.title}`), ['up:..', 'dir:Hollow-Game', 'dir:Prairie-Fort', 'dir:my-hollow', 'project:default.project.json']);
  assert.deepEqual(H.buildGroups({ query: '/etc/', picker, listing: { dir: '/etc', parent: '/', entries: [], outside: true } })[0].rows.map((r) => r.title), ['Outside the home folder']);
});
