// The "Host a Rojo project here" picker (src/features/rojo/picker.js, the
// /api/rojo/picker routes, dashboard/views/hostRojo.js): the recent and found
// projects on a machine, one folder at a time for autocomplete (inside the
// home folder unless it is a known project's), and a pasted git link cloned
// there and hosted. The hub's disk is a temp folder; the Mac, its files, git
// and Rojo are fakes (fakes.js FakeRemoteHost, a fake runner for the hub's
// git): nothing real is reached.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { FakeRemoteHost } from '../src/features/rojo/fakes.js';
import { createPicker, isGitUrl, repoName, scripts } from '../src/features/rojo/picker.js';
import { sshVia } from '../src/machines/hosts/common.js';
import { Activity } from '../src/core/activity.js';
import { MOCK, mockMachine, startGateway, tmpDir } from './helpers.mjs';
import { ROJO_PICKER_LIST_MAX, ROJO_PICKER_RECENT_FILE } from '../src/constants/rojo.js';

globalThis.location = /** @type {*} */ ({ hash: '', pathname: '/', search: '', origin: 'http://127.0.0.1:1', port: '1' });
globalThis.sessionStorage = /** @type {*} */ ({ getItem: () => null, setItem: () => {} });
globalThis.history = /** @type {*} */ ({ replaceState: () => {} });
const H = await import('../dashboard/views/hostRojo.js');

const PROJECT = JSON.stringify({ name: 'x', tree: { $className: 'DataModel' } });
/** Writes files below a root. @param {string} root @param {(string|[string, string])[]} rels */
function files(root, rels) {
  for (const entry of rels) {
    const [rel, name] = Array.isArray(entry) ? entry : [entry, 'x'];
    const f = path.join(root, ...rel.split('/'));
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify({ name, tree: { $className: 'DataModel' } }));
  }
}

/** A hub home with the user's layout: repos in Documents/GitHub, plus the folders the search must skip. */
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
  const find = scripts.find(['~/Code', '/Volumes/Work']);
  assert.match(find, /for f in "\$HOME"\/'Code' '\/Volumes\/Work'; do/, 'over SSH too, ~ is that machine\'s home');
  assert.match(scripts.clone('https://github.com/someone/Obby.git', 'Obby', '~/Code'), /d="\$HOME"\/'Code'\/'Obby'/);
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
  for (const ok of ['https://github.com/someone/Hollow-Game.git', 'https://github.com/someone/Hollow-Game', 'git@github.com:someone/Hollow-Game.git', 'ssh://git@github.com/someone/harbor.git']) assert.ok(isGitUrl(ok), ok);
  for (const bad of ['https://alex:ghp_abc@github.com/someone/x.git', 'https://ghp_abc@github.com/someone/x.git', '--upload-pack=touch /tmp/x', 'ext::sh -c touch', "git@github.com:someone/x'; rm -rf ~", 'file:///etc', 'C:\\Users\\alex', 'http://github.com/a/b']) assert.equal(isGitUrl(bad), false, bad);
  assert.equal(repoName('https://github.com/someone/Hollow-Game.git'), 'Hollow-Game');
  assert.equal(repoName('git@github.com:someone/protect.git/'), 'protect');
  assert.equal(H.repoNameOf('git@github.com:someone/Hollow-Game.git'), 'Hollow-Game', 'the window shows the same name');
  const script = scripts.clone('https://github.com/someone/Hollow-Game.git', 'Hollow-Game');
  assert.match(script, /git clone --quiet -- 'https:\/\/github\.com\/alex\/Hollow-Game\.git' "\$d"/, 'the link after --, quoted');
  assert.match(script, /GIT_TERMINAL_PROMPT=0/, 'never waits on a prompt');
  assert.match(scripts.list("/Users/tester/it's here", false), /d='\/Users\/tester\/it'\\''s here'/, 'paths are sh-quoted');
  assert.throws(() => scripts.list('relative', false), /absolute/);
});

test('the Mac over SSH: found projects, autocomplete inside its home, and a clone that lands beside the other repos', async () => {
  const mac = new FakeRemoteHost({ machine: 'agent' });
  mac.project('/Users/tester/Documents/GitHub/Hollow-Game/default.project.json', { name: 'Hollow Game' });
  mac.project('/Users/tester/Games/prairie-fort/default.project.json', { name: '[Game] Prairie Fort' });
  mac.project('/Users/tester/Documents/GitHub/Hollow-Game/Packages/_Index/x/default.project.json');
  mac.repo('https://github.com/someone/Obby-Rush.git', { 'default.project.json': PROJECT, 'src/init.luau': '' });
  mac.repo('git@github.com:someone/Two.git', { 'game.project.json': PROJECT, 'lobby.project.json': PROJECT });
  const machine = /** @type {*} */ ({ id: 'agent', transport: { kind: 'ssh', command: 'ssh', args: ['macbook', 'studio-mcp'] } });
  const activity = new Activity(rulesStub);
  const picker = createPicker({ hub: () => 'win', host: () => ({ kind: 'ssh', os: 'mac', via: sshVia(machine) }), projects: () => [], activity, run: mac.run, dataDir: tmpDir() });

  const out = /** @type {*} */ (await picker.detect('agent'));
  assert.deepEqual(out.found.map((f) => [f.name, f.projectPath]), [
    ['Hollow Game', '/Users/tester/Documents/GitHub/Hollow-Game/default.project.json'],
    ['[Game] Prairie Fort', '/Users/tester/Games/prairie-fort/default.project.json'],
  ], 'named from each project file on the Mac, not its folder, and not inside Packages');
  assert.deepEqual([out.home, out.sep, out.cloneFolder], ['/Users/tester', '/', '/Users/tester/Documents/GitHub']);
  assert.ok(mac.calls.every((c) => c.script.startsWith(': rojo-')), 'every command says what it is');

  const gh = /** @type {*} */ (await picker.list('agent', '/Users/tester/Documents/GitHub'));
  assert.deepEqual(gh.entries, [{ kind: 'dir', name: 'Hollow-Game' }]);
  assert.deepEqual((/** @type {*} */ (await picker.list('agent', '/Users/tester/Documents/GitHub/'))).entries, gh.entries, 'a typed trailing slash lists the same folder');
  const etc = /** @type {*} */ (await picker.list('agent', '/etc'));
  assert.deepEqual([etc.refused, etc.reason], [true, 'rojo.ROJO_PICKER_HOME_ONLY'], 'the Mac checks its own $HOME');

  const one = /** @type {*} */ (await picker.clone('agent', 'https://github.com/someone/Obby-Rush.git'));
  assert.deepEqual(one, { dir: '/Users/tester/Documents/GitHub/Obby-Rush', projects: ['/Users/tester/Documents/GitHub/Obby-Rush/default.project.json'] });
  const again = /** @type {*} */ (await picker.clone('agent', 'https://github.com/someone/Obby-Rush.git'));
  assert.deepEqual([again.exists, again.dir], [true, '/Users/tester/Documents/GitHub/Obby-Rush'], 'never over an existing folder');
  const two = /** @type {*} */ (await picker.clone('agent', 'git@github.com:someone/Two.git'));
  assert.equal(two.projects.length, 2);
  const missing = /** @type {*} */ (await picker.clone('agent', 'https://github.com/someone/Nope.git'));
  assert.match(missing.error, /^The clone failed: fatal: repository/);
  const token = /** @type {*} */ (await picker.clone('agent', 'https://alex:tok@github.com/someone/x.git'));
  assert.match(token.error, /no password or token/);
  assert.equal(mac.calls.filter((c) => c.op === 'clone').length, 4, 'a refused link never reaches the machine');
  mac.reachable = false;
  assert.match(String((/** @type {*} */ (await picker.list('agent', '/Users/tester'))).error), /Could not list .* on 'agent': ssh: connect/);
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
  const out = /** @type {*} */ (await picker.clone('win', 'https://github.com/someone/Sprint-Game.git'));
  const dest = path.join(home, 'Documents', 'GitHub', 'Sprint-Game');
  assert.deepEqual(calls, [{ command: 'git', args: ['clone', '--quiet', '--', 'https://github.com/someone/Sprint-Game.git', dest] }]);
  assert.deepEqual(out.projects, [path.join(dest, 'default.project.json'), path.join(dest, 'places', 'test.project.json')], 'the top one first');
  const failing = createPicker({ hub: () => 'win', host: () => ({ kind: 'local', os: 'windows', home }), projects: () => [], activity: new Activity(rulesStub), run: async () => ({ code: 128, stdout: '', stderr: "fatal: could not read Username for 'https://github.com'" }), dataDir: tmpDir() });
  assert.match(String((/** @type {*} */ (await failing.clone('win', 'https://github.com/someone/Private.git'))).error), /could not read Username/);
});

test('through the API: the hub reads its own disk; the Mac over SSH, a clone and observe mode go through full()', async (t) => {
  const home = hubHome();
  const mac = new FakeRemoteHost({ machine: 'agent' });
  mac.project('/Users/tester/Documents/GitHub/Hollow-Game/default.project.json', { name: 'hollow-game' });
  mac.repo('https://github.com/someone/Obby-Rush.git', { 'default.project.json': JSON.stringify({ name: 'obby-rush', tree: { $className: 'DataModel' } }) });
  const ssh = (/** @type {string} */ id, /** @type {string} */ label) => ({ id, label, enabled: true, transport: { kind: 'ssh', command: process.execPath, args: [MOCK, `${id}.tail1234.ts.net`], env: { MOCK_NAME: id, MOCK_STUDIOS: '[]' } } });
  const g = await startGateway([mockMachine('win', { MOCK_STUDIOS: '[]' }, { label: 'Windows PC' }), ssh('agent', "MacBook")], {
    mode: 'full',
    values: [{ rule: 'rojo.mayHost', scope: 'machine', target: 'agent', value: 'yes' }, { rule: 'machines.os', scope: 'machine', target: 'agent', value: 'mac' }],
    deps: { features: { rojo: { run: mac.run, pickerHome: home, pickerOs: 'windows' } } },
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

  const cloned = await g.api('POST', '/rojo/picker/agent/clone', { url: 'https://github.com/someone/Obby-Rush.git' });
  assert.equal(cloned.status, 201, cloned.text);
  assert.deepEqual([cloned.body.cloned, cloned.body.project.name, cloned.body.project.machine], ['/Users/tester/Documents/GitHub/Obby-Rush', 'obby-rush', 'agent']);
  assert.deepEqual(mac.serving(), [cloned.body.project.port], 'started there at once');
  assert.equal((await g.api('POST', '/rojo/picker/agent/clone', { url: 'https://alex:tok@github.com/someone/x.git' })).status, 400);

  // Removed, it stays in Recent.
  assert.equal((await g.api('DELETE', `/rojo/projects/${encodeURIComponent(cloned.body.project.id)}`)).status, 200);
  const after = (await g.api('GET', '/rojo/picker/agent')).body;
  assert.deepEqual(after.recent.map((r) => [r.name, Boolean(r.known)]), [['obby-rush', false]]);

  // Observe mode: nothing reaches the Mac and nothing is cloned; the hub's own disk is still read.
  g.gw.router.mode = 'observe';
  const before = mac.calls.length;
  assert.equal((await g.api('GET', '/rojo/picker/agent')).status, 409);
  assert.equal((await g.api('GET', `/rojo/picker/agent/list?dir=${encodeURIComponent('/Users/tester')}`)).status, 409);
  assert.equal((await g.api('POST', '/rojo/picker/win/clone', { url: 'https://github.com/someone/Obby-Rush.git' })).status, 409);
  assert.equal(mac.calls.length, before);
  assert.equal((await g.api('GET', '/rojo/picker/win')).status, 200);
  assert.equal((await g.api('GET', '/rojo/picker/win', undefined, { as: null })).status, 401, 'the hub admin token only');
});

test('the window: the box is a search, a path or a git link, and its list follows', () => {
  assert.deepEqual(['harbor', '/Users/tester', '~/Doc', 'C:\\Users', 'C:', 'https://github.com/a/b', 'git@github.com:a/b.git'].map(H.queryKind), ['search', 'path', 'path', 'path', 'path', 'git', 'git']);
  assert.deepEqual(H.splitPath('/Users/tester/Doc'), { dir: '/Users/tester/', leaf: 'Doc' });
  assert.deepEqual(H.splitPath('C:\\Users\\jo'), { dir: 'C:\\Users\\', leaf: 'jo' });
  assert.equal(H.expandHome('~/Documents/', '/Users/tester', '/'), '/Users/tester/Documents/');
  assert.equal(H.tildify('C:\\Users\\the user\\Documents\\GitHub', 'C:\\Users\\alex', '\\'), '~\\Documents\\GitHub');
  const entries = [{ name: 'Hollow-Game', kind: 'dir' }, { name: 'Prairie-Fort', kind: 'dir' }, { name: 'my-harbor', kind: 'dir' }, { name: '.git', kind: 'dir' }, { name: 'default.project.json', kind: 'project' }];
  assert.deepEqual(H.filterEntries(/** @type {*} */ (entries), 'harbor').map((e) => e.name), ['Hollow-Game', 'my-harbor'], 'starting with it first; hidden ones hidden');
  assert.deepEqual(H.tabComplete(/** @type {*} */ (entries), 'Pro'), { name: 'Prairie-Fort', kind: 'dir' });
  assert.deepEqual(H.tabComplete(/** @type {*} */ ([{ name: 'Hollow-Game', kind: 'dir' }, { name: 'Hollow-Gang', kind: 'dir' }]), 'h'), { name: 'Hollow-Ga', kind: null });

  const picker = { home: '/Users/tester', sep: '/', cloneFolder: '/Users/tester/Documents/GitHub', recent: [{ name: 'Hollow Game', projectPath: '/Users/tester/Documents/GitHub/Hollow-Game/default.project.json', folder: '/Users/tester/Documents/GitHub/Hollow-Game' }], found: [{ name: 'Prairie-Fort', projectPath: '/Users/tester/Games/orchard/lobby.project.json', folder: '/Users/tester/Games/orchard' }] };
  const open = H.buildGroups({ query: '', picker, listing: null });
  assert.deepEqual(open.map((g) => [g.label, g.rows.map((r) => [r.title, r.sub])]), [['Recent', [['Hollow Game', '~/Documents/GitHub/Hollow-Game']]], ['Found', [['Prairie-Fort', '~/Games/orchard · lobby']]]]);
  assert.deepEqual(H.buildGroups({ query: 'protect', picker, listing: null }).map((g) => g.label), ['Found']);
  const git = H.buildGroups({ query: 'https://github.com/someone/Obby-Rush.git', picker, listing: null });
  assert.deepEqual(git[0].rows.map((r) => [r.kind, r.title, r.sub]), [['clone', 'Clone Obby-Rush', '~/Documents/GitHub/Obby-Rush']]);
  const listing = { dir: '/Users/tester/Documents/GitHub', parent: '/Users/tester/Documents', entries: /** @type {*} */ (entries) };
  assert.deepEqual(H.buildGroups({ query: '~/Documents/GitHub/', picker, listing })[0].rows.map((r) => `${r.kind}:${r.title}`), ['up:..', 'dir:Hollow-Game', 'dir:Prairie-Fort', 'dir:my-harbor', 'project:default.project.json']);
  assert.deepEqual(H.buildGroups({ query: '/etc/', picker, listing: { dir: '/etc', parent: '/', entries: [], outside: true } })[0].rows.map((r) => r.title), ['Outside the home folder']);
});
