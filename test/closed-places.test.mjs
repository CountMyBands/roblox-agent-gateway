// What of a PC no other PC may have (src/devices/closedPlaces.js): by place, by name and by what is in a file. A made-up PC in
// a temp folder, its home and system folders handed in. The made-up sign-ins are put together here, so none stands in the source.
import './temp.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { createClosedPlaces, signInIn, thisSystem } from '../src/devices/closedPlaces.js';
import { real } from '../src/devices/realPath.js';
import { tmpDir } from './helpers.mjs';

const top = real(tmpDir());
const users = path.join(top, 'Users');
const home = path.join(users, 'alex');
const EMPTY = { off: [], readAnyway: [], closedFolders: [], closedNames: [], projects: [] };
/** @param {string} at @param {string} [text] */
const put = (at, text = 'x') => { fs.mkdirSync(path.dirname(at), { recursive: true }); fs.writeFileSync(at, text); return at; };
const system = (platform = process.platform) => ({
  platform, home, temp: [path.join(home, platform === 'darwin' ? 'Library' : 'AppData', 'Temp')], systemFolders: [path.join(top, 'System')],
});
/** @param {Partial<typeof EMPTY>} [list] @param {*} [o] */
const places = (list = {}, o = {}) => createClosedPlaces({ list: { ...EMPTY, ...list }, dataDir: path.join(home, 'Gateway'), results: [path.join(home, 'Gateway', 'screenshots')], system: system(), ...o });

test('by place: what programs keep in a home folder, whoever\'s it is, and the system\'s folders; ordinary folders are open', () => {
  const p = places();
  for (const open of ['Documents/art/sign.png', 'Desktop/notes.txt', 'Downloads/a/b.rbxl']) assert.equal(p.why(path.join(home, ...open.split('/'))), null, open);
  for (const closed of ['.config/gh/hosts.yml', '.claude/settings.json', '.codex/config.toml', '.zsh_history']) {
    assert.equal(p.why(path.join(home, ...closed.split('/'))), 'place', closed);
    assert.equal(p.why(path.join(users, 'kim', ...closed.split('/'))), 'place', `kim's ${closed}`);
  }
  assert.equal(p.why(path.join(top, 'System', 'config')), 'place');
  assert.equal(p.why(path.join(top, 'Art', 'sign.png')), null);
  const data = { win32: 'AppData', darwin: 'Library' };
  for (const [platform, name] of Object.entries(data)) assert.equal(places({}, { system: system(platform) }).why(path.join(home, name, 'Browser', 'profile.json')), 'place', platform);
  assert.equal(places({}, { system: system('win32') }).why(path.join(top, 'Backup', 'alex', 'AppData', 'x.json')), 'place', 'a copy of a home folder elsewhere');
  if (process.platform !== 'linux') assert.equal(p.why(path.join(home, data[/** @type {'win32'} */ (process.platform)].toUpperCase(), 'x.json')), 'place', 'upper and lower case are one');
});

test('the gateway\'s own data is closed, but for its results', () => {
  assert.equal(places().why(path.join(home, 'Gateway', 'rules.json')), 'data');
  assert.equal(places().why(path.join(home, 'Gateway', 'screenshots', 'a.png')), null);
  assert.equal(places({ readAnyway: [home] }).why(path.join(home, 'Gateway', 'rules.json')), 'data', 'whatever a setting opens');
  assert.equal(places({}, { results: [], writing: true }).why(path.join(home, 'Gateway', 'screenshots', 'a.png')), 'data', 'nothing is written there');
});

test('by name, wherever it is; a script or a picture is not what its name says', () => {
  const p = places({ closedNames: ['*.secret', 'private'] });
  for (const n of ['.env', '.env.local', 'prod.env', 'id_rsa', 'id_ed25519.pub', 'server.pem', 'Server.KEY', '.netrc', '.npmrc', '.git-credentials', 'credentials', 'credentials.json', '.credentials.json', 'auth.json', 'Cookies', 'cookies.sqlite', 'cookies.sqlite-wal', 'cookies (1).txt', 'secrets.toml', 'team.secret']) {
    assert.equal(p.why(path.join(top, 'Art', n)), 'name', n);
  }
  for (const n of ['.git/config', '.ssh/known_hosts', 'private/a.png', '.aws/config']) assert.equal(p.why(path.join(top, 'Art', ...n.split('/'))), 'name', n);
  for (const n of ['Credentials.lua', 'cookies.png', 'environment.txt', 'keys.txt', 'keyboard.json', 'git/config.txt', 'CookiesShop.json', 'Secrets.model.json', 'init.meta.json']) assert.equal(p.why(path.join(top, 'Art', ...n.split('/'))), null, n);
  const onWindows = places({}, { system: system('win32') });
  for (const n of ['server.pem.', 'server.pem. .', '.ssh./x.txt']) assert.equal(onWindows.why([top, 'Art', ...n.split('/')].join(path.sep)), 'name', `${n}: Windows drops the end`);
});

test('a folder the user closed is closed however it was written, and while its disk is not there', () => {
  const at = path.join(home, 'Documents', 'private', 'a.txt');
  const s = path.sep;
  for (const f of [`${home}${s}Documents${s}a${s}..${s}private`, `${home}${s}Documents${s}private${s}`, ` ${home}${s}Documents${s}private `]) assert.equal(places({ closedFolders: [f] }).why(at), 'folder', f);
  assert.equal(places({ closedFolders: [path.join(home, 'Documents')] }).why(at), 'folder');
  const native = fs.realpathSync.native;
  const asked = [];
  fs.realpathSync.native = (at) => { asked.push(String(at)); return native(at); };
  try { places({ closedFolders: ['\\\\nas.invalid\\art'] }); } finally { fs.realpathSync.native = native; }
  if (process.platform === 'win32') assert.deepEqual(asked.filter((p) => p.includes('nas.invalid')), [], 'no other computer is asked where it is');
  const gone = process.platform === 'win32' ? 'Q:\\gone\\private' : '/gone/private';
  assert.equal(places({ closedFolders: [gone] }).why(path.join(gone, 'a.txt')), 'folder');
});

test('on Windows: a thread finds the system\'s folders however their variables are written, and a file nobody may look at is only refused', { skip: process.platform !== 'win32' }, async () => {
  const env = Object.fromEntries(Object.entries(process.env).map(([k, v]) => [/^(systemroot|programdata)$/i.test(k) ? k.toUpperCase() : k, v]));
  const module = new URL('../src/devices/closedPlaces.js', import.meta.url).href;
  const ask = (/** @type {*} */ e) => new Promise((resolve, reject) => { const w = new Worker(`import(${JSON.stringify(module)}).then((m) => require('node:worker_threads').parentPort.postMessage(m.thisSystem().systemFolders))`, { eval: true, env: e }); w.once('message', resolve); w.once('error', reject); });
  assert.deepEqual(await ask(env), thisSystem().systemFolders);
  assert.equal(thisSystem().systemFolders.length, 2);
  const { PROGRAMDATA: _, ...without } = env;
  await assert.rejects(ask(without), /nothing can be read for another PC/);
  assert.equal(createClosedPlaces({ list: { ...EMPTY, projects: [top] }, dataDir: top }).why(path.join(String(process.env.SystemRoot), 'System32', 'config', 'SAM')), 'place');
});

test('let through inside a closed place: the temp folder, what a setting names, and checkouts of registered projects', () => {
  const closed = path.join(home, '.tools');
  const repo = path.join(home, 'Documents', 'Hollow');
  put(path.join(repo, '.git', 'HEAD'));
  /** A worktree of the repo, as git makes one. @param {string} at @param {string} name @param {boolean} [known] */
  const worktree = (at, name, known = true) => {
    put(path.join(at, '.git'), `gitdir: ${path.join(repo, '.git', 'worktrees', name).replaceAll('\\', '/')}\n`);
    if (known) put(path.join(repo, '.git', 'worktrees', name, 'gitdir'), `${path.join(at, '.git').replaceAll('\\', '/')}\n`);
    put(path.join(repo, '.git', 'worktrees', name, 'commondir'), '../..\n');
    return put(path.join(at, 'src', 'a.txt'));
  };
  const mine = worktree(path.join(closed, 'trees', 'one'), 'one');
  const claims = worktree(path.join(closed, 'trees', 'two'), 'two', false);
  put(path.join(closed, 'other', '.git', 'HEAD'));
  const other = put(path.join(closed, 'other', 'a.txt'));
  const loose = put(path.join(closed, 'a.txt'));
  assert.equal(places().why(mine), 'place', 'not registered');
  const p = places({ projects: [repo] });
  assert.deepEqual([p.why(mine), p.why(path.dirname(mine)), p.why(claims), p.why(other), p.why(loose)], [null, null, 'place', 'place', 'place']);
  put(path.join(closed, 'trees', 'one', 'Packages', 'signal', '.git'), 'gitdir: ../nowhere\n');
  put(path.join(closed, 'trees', 'one', 'Packages', 'knit', '.git', 'HEAD'));
  for (const name of ['signal', 'knit']) assert.equal(p.why(put(path.join(closed, 'trees', 'one', 'Packages', name, 'a.lua'))), null, 'a package with a .git of its own');
  assert.equal(p.why(path.join(closed, 'trees', 'one', '.env')), 'name', 'names count there too');
  assert.equal(p.why(path.join(closed, 'trees', 'one', '.git')), 'name');
  assert.equal(places({ readAnyway: [path.join(closed, 'other')] }).why(other), null);
  assert.equal(places({ readAnyway: [path.join(closed, 'other')] }).why(path.join(closed, 'other', 'key.pem')), 'name');
  assert.equal(places({ readAnyway: [path.join(closed, 'other')] }, { writing: true }).why(other), 'place', 'reading anyway is not writing');
  assert.equal(places().why(path.join(home, process.platform === 'darwin' ? 'Library' : 'AppData', 'Temp', 'x', 'a.txt')), null);
  assert.equal(places({ projects: [repo], closedFolders: [path.join(closed, 'trees')], readAnyway: [closed] }).why(mine), 'folder', 'a folder the user closed stays closed');
});

test('a home folder, or .config itself, that somebody keeps in git opens nothing', () => {
  const kim = path.join(users, 'kim');
  put(path.join(kim, '.git', 'HEAD'));
  put(path.join(kim, '.config', 'x', 'default.project.json'));
  const at = put(path.join(kim, '.config', 'gh', 'hosts.yml'));
  assert.equal(places({ projects: [path.join(kim, '.config', 'x')] }).why(at), 'place');
  put(path.join(home, '.config', '.git', 'HEAD'));
  assert.equal(places({ projects: [path.join(home, '.config', 'x')] }).why(put(path.join(home, '.config', 'gh', 'hosts.yml'))), 'place');
});

test('a registered project that is in no repository opens its own folder', () => {
  const folder = path.join(home, '.games', 'hollow');
  const at = put(path.join(folder, 'src', 'a.txt'));
  const p = places({ projects: [folder] });
  assert.deepEqual([p.why(at), p.why(put(path.join(home, '.games', 'b.txt')))], [null, 'place']);
});

/** @param {string|Buffer} text */
function holds(text) {
  const at = path.join(top, 'scan.bin');
  fs.writeFileSync(at, text);
  const fd = fs.openSync(at, 'r');
  try { return signInIn(fd); } finally { fs.closeSync(fd); }
}
const A = (/** @type {number} */ n) => 'aB3'.repeat(n).slice(0, n);

test('by content: known forms of keys and tokens, wherever they stand in the file', () => {
  const forms = [
    ['-----BEGIN ', 'OPENSSH ', 'PRIVATE', ' KEY-----'].join(''), ['_|WARNING', ':-DO-NOT-SHARE-THIS.'].join(''), `ghp${'_'}${A(36)}`, `github${'_pat_'}${A(60)}`, `sk-${'ant-'}api03-${A(30)}`,
    `sk-${'proj-'}${A(40)}`, `sk-${A(48)}`, `AKIA${'ABCDEFGH'}${'IJKLMNOP'}`, `xoxb-${A(30)}`, `tskey-${'auth'}-${A(20)}`, `{"refresh_${'token'}": "${A(30)}"}`, `aws_secret_${'access_key'} = ${A(40)}`, `eyJ${A(20)}.eyJ${A(20)}.${A(10)}`,
  ];
  for (const f of forms) {
    assert.ok(holds(`notes\n${f}\nmore`), f.slice(0, 12));
    assert.ok(holds(Buffer.from(`notes\r\n${f}`, 'utf16le')), `${f.slice(0, 12)} in two bytes a letter`);
  }
  const mb = 1 << 20;
  for (const at of [0, mb - 20, mb - 4, 3 * mb + 17]) assert.ok(holds(`${' '.repeat(at)}${forms[2]}${' '.repeat(100)}`), `at ${at}`);
});

test('ordinary files have none: text, code, a picture\'s bytes, an empty file', () => {
  for (const t of ['', 'hello', 'local token = getToken()', 'the access token is in the vault', '"id_token": ""', 'task-aB3aB3aB3aB3aB3aB3aB3aB3aB3aB3aB3aB3', 'ghp_short', 'sk-learn is a library']) assert.equal(holds(t), false, t);
  const bytes = Buffer.alloc(2 << 20);
  for (let i = 0, x = 1; i < bytes.length; i++) { x = (x * 48271) % 2147483647; bytes[i] = x; }
  assert.equal(holds(bytes), false);
});
