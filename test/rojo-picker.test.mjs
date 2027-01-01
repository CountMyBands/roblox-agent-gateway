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
import { createPicker, isGitUrl, repoName } from '../src/features/rojo/picker.js';
import { Activity } from '../src/core/activity.js';
import { tmpDir } from './helpers.mjs';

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
