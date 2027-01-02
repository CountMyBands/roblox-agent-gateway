// A path is the caller's (src/core/callerFiles.js, docs/EVERY-PC.md): the same calls from an agent on the hub and from one
// on a paired PC, each with its own files. Both are this machine here, so a file that crosses is seen by its copy on the
// hub and by where the answer says it is. In-process, on loopback ports the OS picks; the Studios are mocks.
import './temp.mjs';
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createGateway } from '../src/core/gateway.js';
import { made } from '../src/core/callAtWork.js';
import { startDevice } from '../src/devices/index.js';
import { FakeClock, FakePlaceHost } from '../src/machines/placeHostFake.js';
import { MemorySecretStore } from '../src/secrets/index.js';
import { DEVICES_FILES_ARGUMENTS, DEVICES_FILES_COPIES_FOLDER } from '../src/constants/devices.js';
import { NETWORK_ADMIN_TOKEN_HEADER } from '../src/constants/network.js';
import { MOCK, mockMachine, testDeps, textOf, tmpDir, waitFor } from './helpers.mjs';
import { writePlace } from './placeFixture.mjs';

const CODE = '424242';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const hubData = tmpDir();
const appData = tmpDir();
/** The agents' own folder, and what is in it. */
const art = tmpDir();
const sign = path.join(art, 'sign.png');
const place = path.join(art, 'game.rbxl');

/** @type {*} */ let gw;
/** @type {*} */ let app;
/** @type {Record<string, Client>} */ const agents = {};
/** What a tool's work was given last. @type {*} */ let given = null;
/** Undoes what a test changed. @type {(() => void)[]} */ const undo = [];

/** @param {string} url */
async function agentAt(url) {
  const client = new Client({ name: 'claude-code', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(url)));
  return client;
}
const set = (/** @type {string} */ rule, /** @type {*} */ value, target = 'imac') => gw.store.set({ by: 'test', rule, scope: target ? 'machine' : 'global', ...(target ? { target } : {}), value });
/** @param {'hub'|'paired'} who @param {string} name @param {Record<string, *>} args */
async function ask(who, name, args) {
  const r = await agents[who].callTool({ name, arguments: { ...args, intent: 'Check whose disk a path is on' } });
  const text = textOf(r);
  /** @type {*} */ let value = null;
  try { value = JSON.parse(text.split('\n').find((l) => l.startsWith('{')) ?? ''); } catch { /* plain text */ }
  return { ...value, text, isError: r.isError === true };
}
/** A tool's work replaced: what it is given, and what it then does. @param {string} name @param {(args: *) => *} [work] */
function instead(name, work = () => ({ ok: true })) {
  const tool = gw.router.features.get(name);
  const real = tool.handler;
  tool.handler = async (/** @type {*} */ args) => { given = args; const v = await work(args); return v.content ? v : { content: [{ type: 'text', text: JSON.stringify(v) }], isError: v.ok === false }; };
  undo.push(() => { tool.handler = real; });
}
/** The hub's copies of other PCs' files now. */
const copies = () => (fs.existsSync(path.join(hubData, DEVICES_FILES_COPIES_FOLDER, 'imac')) ? fs.readdirSync(path.join(hubData, DEVICES_FILES_COPIES_FOLDER, 'imac')) : []);
const events = (/** @type {string} */ type) => gw.activity.list({ limit: 200 }).filter((/** @type {*} */ e) => e.type === type).map((/** @type {*} */ e) => e.message);

before(async () => {
  fs.writeFileSync(sign, PNG);
  fs.writeFileSync(place, writePlace());
  fs.mkdirSync(path.join(art, 'set', 'deep'), { recursive: true });
  for (const f of ['a.png', 'b.png', 'notes.txt', 'deep/c.png']) fs.writeFileSync(path.join(art, 'set', f), f);
  // A copy left by a gateway that stopped in the middle of a call.
  fs.mkdirSync(path.join(hubData, DEVICES_FILES_COPIES_FOLDER, 'imac', 'left', '0'), { recursive: true });
  fs.writeFileSync(path.join(hubData, DEVICES_FILES_COPIES_FOLDER, 'imac', 'left', '0', 'x.png'), PNG);
  gw = await createGateway({ machines: [mockMachine('win')], dataDir: hubData, port: 0, devicePort: 0, mode: 'full', deps: testDeps({ addMachines: { randomCode: () => CODE } }) });
  await waitFor(() => gw.backends.get('win')?.state === 'connected', 20000, 'the hub machine');
  app = await startDevice({
    secrets: new MemorySecretStore(), version: '3.0.0-test', hostname: 'imac', platform: process.platform, agentMcpPort: 0, dataDir: appData,
    placeHost: new FakePlaceHost({ machine: 'imac', os: 'mac', remote: false, clock: new FakeClock() }),
    studioMcp: { kind: 'local', command: process.execPath, args: [MOCK], env: { MOCK_NAME: 'imac-studio', MOCK_STUDIOS: JSON.stringify([{ id: 'harbor', name: 'Hollow Game' }]) } },
    log: () => {},
  });
  const issued = await fetch(`${gw.url.replace(/\/mcp$/, '')}/api/devices/pairing`, { method: 'POST', headers: { [NETWORK_ADMIN_TOKEN_HEADER]: gw.adminToken() } });
  assert.equal(issued.status, 201);
  await app.client.pair({ hubUrl: gw.devices.base, code: CODE });
  await waitFor(() => gw.devices.offers('imac', 'files.stat').ok, 20000, 'the paired PC');
  Object.assign(agents, { hub: await agentAt(gw.url), paired: await agentAt(app.agentMcp.url) });
  gw.store.set({ by: 'test', rule: 'transfer.insert.allowedFolders', scope: 'global', value: [art] });
});
after(async () => {
  for (const a of Object.values(agents)) await a.close().catch(() => {});
  await app?.stop();
  await gw?.close();
});
beforeEach(() => { given = null; while (undo.length) /** @type {() => void} */ (undo.pop())(); });

test('every tool argument on the list exists, and every path argument of a gateway tool is on it or read by its own tool', () => {
  const own = new Set(['insert_instance.file_path', 'search_place_file.file_path', 'save_image.source', 'save_image.destination', 'open_place.file', // open_place: on the machine it names
    'run_playtest.source_dir', 'run_playtest.staged_dir', 'rojo_project.project_path']);
  const listed = Object.entries(DEVICES_FILES_ARGUMENTS).flatMap(([tool, s]) => s.copied.map((a) => [tool, a.replace(/\[\]/, '')]));
  const all = new Map();
  const walk = (/** @type {*} */ props, /** @type {string} */ at) => { for (const [k, v] of Object.entries(props ?? {})) { all.set(at + k, v); walk(/** @type {*} */ (v).items?.properties, `${at}${k}.`); } };
  for (const t of gw.router.features.values()) walk(t.inputSchema?.properties, `${t.name}.`);
  for (const [tool, arg] of listed) assert.ok(all.has(`${tool}.${arg}`) || !gw.router.features.has(tool), `${tool} has no ${arg}`);
  const names = new Set([...own, ...listed.map(([t, a]) => `${t}.${a}`)]);
  const paths = [...all].filter(([k, v]) => /(^|[.])(file|folder|icon|file_path|project_path|script_file|blend_file|place_file|files|source_dir|staged_dir|source|destination)$/.test(k) && !names.has(k));
  assert.deepEqual(paths.map(([k]) => k), [], 'say in DEVICES_FILES_ARGUMENTS whose disk these are on');
});

test('a copy left from before a restart goes when the gateway starts', () => { assert.deepEqual(copies(), []); });

test('a file the caller names: the tool works on a copy, the answer has the caller\'s path, and the copy goes with the call', async () => {
  instead('open_test_copy', (a) => { given = { ...a, bytes: fs.readFileSync(a.place_file).length, copies: copies().length }; return { ok: true, from: a.place_file, note: `opened ${a.place_file} for you` }; });
  const hub = await ask('hub', 'open_test_copy', { place_file: place });
  assert.deepEqual([given.place_file, hub.from, hub.files_on], [place, place, undefined]);
  assert.equal((await ask('hub', 'open_test_copy', { place_file: `win:${place}` })).from, place, 'the hub\'s own name before it changes nothing there');
  for (const p of [place, `imac:${place}`]) {
    const paired = await ask('paired', 'open_test_copy', { place_file: p });
    assert.ok(given.place_file.startsWith(path.join(hubData, DEVICES_FILES_COPIES_FOLDER, 'imac')), given.place_file);
    assert.deepEqual([path.basename(given.place_file), given.bytes, given.copies], ['game.rbxl', fs.statSync(place).size, 1]);
    assert.deepEqual([paired.from, paired.note, paired.files_on], [place, `opened ${place} for you`, 'imac']);
  }
  assert.deepEqual(copies(), []);
});

test('lists, lists of entries and folders: the upload tools get the files they take, Blender a folder with everything in it', async () => {
  /** @type {string[]} */ let seen = [];
  const look = (/** @type {*} */ a) => { seen = fs.readdirSync(a.folder ?? a.files[1], { recursive: true }).map((f) => String(f).replaceAll('\\', '/')).sort(); return { ok: true }; };
  instead('upload_images', (a) => (a.folder ? look(a) : { ok: true }));
  await ask('paired', 'upload_images', { target_studio_id: 'imac:harbor', model: 'x', images: [{ file: sign, name: 'Sign' }, sign] });
  assert.deepEqual([path.basename(given.images[0].file), given.images[0].name, given.images[1] === given.images[0].file], ['sign.png', 'Sign', true], 'one copy of one file');
  await ask('paired', 'upload_images', { target_studio_id: 'imac:harbor', model: 'x', folder: path.join(art, 'set') });
  assert.deepEqual(seen, ['a.png', 'b.png']);
  instead('run_blender', look);
  await ask('paired', 'run_blender', { script: 'x', files: [sign, path.join(art, 'set')] });
  assert.deepEqual(seen, ['a.png', 'b.png', 'deep', 'deep/c.png', 'notes.txt']);
  assert.deepEqual(copies(), []);
});

test('files on the hub\'s disk need no permission to read, until the user turns the pair off; each use is in the Activity', async () => {
  instead('open_test_copy', (a) => ({ ok: true, from: a.place_file, same: fs.readFileSync(a.place_file).equals(fs.readFileSync(place)) }));
  const yes = await ask('paired', 'open_test_copy', { place_file: `win:${place}` });
  assert.deepEqual([yes.from, yes.same, yes.files_on], [`win:${place}`, true, undefined], 'the answer says where it is');
  assert.notEqual(given.place_file, place, 'a copy of what was looked through, not the path');
  assert.deepEqual(copies(), []);
  assert.ok(events('files').some((/** @type {string} */ m) => m.includes("an agent on 'imac'") && m.includes('reads') && m.includes('game.rbxl') && m.includes("'win'")), 'in the Activity');
  for (const q of ['search_place_file']) assert.ok((await ask('paired', q, { file_path: `win:${place}`, class_name: 'Part' })).total > 0);
  given = null;
  set('devices.files.noReading', ['win']);
  try {
    const no = await ask('paired', 'open_test_copy', { place_file: `win:${place}` });
    assert.match(no.text, /Agents on 'imac' may not read files on 'win'.*the user turned that off on the hub/);
    assert.equal(given, null);
    assert.ok((await ask('paired', 'open_test_copy', { place_file: place })).from, 'its own files are its own');
  } finally { set('devices.files.noReading', []); }
});

test('files with sign-ins on the hub\'s disk stay there, and the answer names the file and the reason only', async () => {
  const token = `ghp${'_'}${'aB3'.repeat(12)}`;
  const put = (/** @type {string} */ name, /** @type {string} */ text) => { const at = path.join(art, 'mixed', name); fs.mkdirSync(path.dirname(at), { recursive: true }); fs.writeFileSync(at, text); return at; };
  const [env, notes, fine] = [put('.env', 'A=1'), put('notes.txt', token), put('fine.txt', 'fine')];
  instead('run_blender');
  for (const [file, want] of /** @type {[string, RegExp][]} */ ([
    [env, /files of that name hold sign-ins/], [notes, /it has a sign-in in it/], [path.dirname(env), /'\.env' in .* can't be used from another PC.*Name the files you need/], [path.join(hubData, 'history.json'), /own data folder there/],
  ])) {
    const r = await ask('paired', 'run_blender', { script: 'x', files: [`win:${file}`] });
    assert.ok(r.isError && want.test(r.text) && !r.text.includes('ghp'), r.text);
    assert.equal(given, null);
  }
  assert.ok(!events('files').some((/** @type {string} */ m) => m.includes('ghp')));
  assert.equal((await ask('paired', 'run_blender', { script: 'x', files: [`win:${fine}`] })).ok, true);
  assert.equal((await ask('paired', 'run_blender', { script: 'x', files: [env] })).ok, true, 'an agent\'s own PC is its own');
  assert.match((await ask('paired', 'open_test_copy', { place_file: `win:${fine}` })).text, /It takes: \.rbxl, \.rbxlx/);
  assert.match((await ask('paired', 'open_test_copy', { place_file: 'win:\\\\server\\share\\a.rbxl' })).text, /on another computer/);
  set('devices.files.closedFolders', [path.dirname(fine)], 'win');
  try { assert.match((await ask('paired', 'run_blender', { script: 'x', files: [`win:${fine}`] })).text, /the user closed that folder/); } finally { set('devices.files.closedFolders', [], 'win'); }
  assert.deepEqual(copies(), []);
});

test('the app hears what of its files other PCs may have when it connects and on every change, and agents can\'t change it', async () => {
  assert.ok(gw.devices.offers('imac', 'share.rules').ok);
  const real = gw.devices.call;
  /** @type {*[]} */ const said = [];
  gw.devices.call = (/** @type {string} */ m, /** @type {string} */ method, /** @type {*} */ p, /** @type {*} */ o) => { if (method === 'share.rules') said.push([m, p]); return real(m, method, p, o); };
  try {
    set('devices.files.readAnyway', [art], 'imac');
    await waitFor(() => said.length === 1, 5000, 'the app to hear it');
    assert.deepEqual([said[0][0], said[0][1].readAnyway, said[0][1].off], ['imac', [art], []]);
    set('devices.files.noReading', ['imac'], 'win');
    await waitFor(() => said.length === 2, 5000, 'the app to hear it');
    assert.deepEqual(said[1][1].off, ['win'], 'the hub\'s own agents are a pair too');
    set('data.recordings.keepDays', 9, '');
    await new Promise((r) => { setTimeout(r, 50); });
    assert.equal(said.length, 2, 'only what changed for it');
    // A telling that failed: whoever counts on it hears so, and the next one tells it again.
    const heard = gw.devices.call;
    gw.devices.call = async () => { throw new Error('the link dropped'); };
    set('devices.files.closedNames', ['*.secret'], 'imac');
    await assert.rejects(gw.features.files.told('imac'), /the link dropped/);
    gw.devices.call = heard;
    await gw.features.files.told('imac');
    assert.deepEqual(said.at(-1)[1].closedNames, ['*.secret']);
    const before = said.length;
    await gw.features.files.told('imac');
    assert.equal(said.length, before);
  } finally { gw.devices.call = real; set('devices.files.readAnyway', [], 'imac'); set('devices.files.closedNames', [], 'imac'); set('devices.files.noReading', [], 'win'); set('data.recordings.keepDays', 7, ''); }
  for (const rule of ['devices.files.noReading', 'devices.files.readAnyway', 'devices.files.closedFolders', 'devices.files.closedNames']) {
    assert.ok((await ask('hub', 'settings_update', { rule, scope: 'machine', target: 'imac', value: [], reason: 'x' })).isError, rule);
  }
});

test('a path that is none there, or another PC\'s: the refusal says whose disk was looked at', async () => {
  instead('open_test_copy');
  for (const [args, want] of /** @type {[Record<string, *>, RegExp][]} */ ([
    [{ place_file: path.join(art, 'gone.rbxl') }, /There is no '.*gone\.rbxl' on 'imac'.*A file on the hub is 'win:'/],
    [{ place_file: 'art/game.rbxl' }, /not a full path on 'imac'/],
    [{ place_file: `nowhere:${place}` }, /no machine 'nowhere'.*win, imac/],
    [{ place_file: path.join(appData, 'pairing.json') }, /own data folder/],
  ])) { const r = await ask('paired', 'open_test_copy', args); assert.ok(r.isError, r.text); assert.match(r.text, want); }
  assert.match((await ask('hub', 'open_test_copy', { place_file: `imac:${place}` })).text, /is on 'imac', and files there can't be used from 'win' yet/);
  assert.equal(given, null, 'no tool ran');
});

test('a project is added on the PC of the agent that names it, its name means that one there, and its folders are on that PC', async () => {
  const at = path.join(art, 'game', 'default.project.json');
  fs.mkdirSync(path.dirname(at), { recursive: true });
  fs.writeFileSync(at, JSON.stringify({ name: 'Hollow Game', servePlaceIds: [555], tree: { $className: 'DataModel' } }));
  assert.match((await ask('paired', 'rojo_project', { action: 'add', project_path: at })).text, /'imac' may not manage Rojo projects/, 'the switch for its agents comes first');
  set('devices.canManageRojo', true);
  assert.match((await ask('paired', 'rojo_project', { action: 'add', project_path: at })).text, /'imac' does not host Rojo projects.*Machine may host Rojo projects/, 'only once its setting says so');
  set('rojo.mayHost', 'yes');
  const added = { hub: await ask('hub', 'rojo_project', { action: 'add', project_path: at }), paired: await ask('paired', 'rojo_project', { action: 'add', project_path: at }) };
  assert.ok(added.hub.ok && added.paired.ok, added.paired.text);
  const hosts = Object.fromEntries(gw.features.rojo.projects.list().map((/** @type {*} */ p) => [p.id, p.host ?? null]));
  assert.deepEqual([hosts[added.hub.project.id], hosts[added.paired.project.id]], [null, 'imac']);
  assert.match((await ask('paired', 'rojo_project', { action: 'add', project_path: path.join(art, 'gone.project.json') })).text, /on 'imac'/);
  assert.match((await ask('paired', 'rojo_project', { action: 'add', project_path: `win:${at}` })).text, /may not write files on 'win'/);

  const real = gw.devices.call;
  /** @type {*[]} */ const said = [];
  gw.devices.call = (/** @type {string} */ m, /** @type {string} */ method, /** @type {*} */ p, /** @type {*} */ o) => { if (method === 'share.rules') said.push(p); return real(m, method, p, o); };
  try { await gw.features.files.told('imac'); } finally { gw.devices.call = real; }
  assert.deepEqual(said.at(-1)?.projects, [path.dirname(at)], 'its app hears of a new project before a run counts on it');

  // The same name on two PCs is the caller's own; gone there, it is the other PC's.
  instead('open_test_copy');
  for (const who of /** @type {const} */ (['hub', 'paired'])) {
    assert.equal(gw.features.rojo.projects.find('Hollow Game', who === 'hub' ? null : 'imac').project.id, added[who].project.id);
    assert.match((await ask(who, 'run_playtest', { project: 'Hollow Game', ref: 'x', change: ['a'] })).text, /ref is tested from its commits alone/);
  }
  assert.match(gw.features.rojo.projects.find('Hollow Game').error, /more than one project/, 'inside the gateway nothing is guessed');

  for (const key of ['source_dir', 'staged_dir']) {
    assert.match((await ask('paired', 'run_playtest', { project: added.hub.project.id, [key]: sign })).text, new RegExp(`${key} .*sign.png is not a folder`));
    assert.match((await ask('paired', 'run_playtest', { project: added.hub.project.id, [key]: path.join(art, 'gone') })).text, /There is no '.*gone' on 'imac'/);
    assert.match((await ask('paired', 'run_playtest', { project: added.hub.project.id, [key]: `win:${path.join(hubData, 'x')}` })).text, /own data folder there.*on 'win'/);
    assert.match((await ask('hub', 'run_playtest', { project: added.paired.project.id, [key]: art })).text, new RegExp(`${key} '.*' is on 'win', and Hollow Game is a project on 'imac'`));
  }
  const removed = await ask('paired', 'rojo_project', { action: 'remove', project: 'Hollow Game' });
  assert.equal(removed.removed, added.paired.project.id, 'its own, not the hub\'s');
  await ask('hub', 'rojo_project', { action: 'remove', project: 'Hollow Game' });
  assert.ok(fs.existsSync(at), 'the files stay');
});

test('what the gateway saves lands on the caller\'s PC, named there; a path somebody else wrote is only text', async () => {
  const shots = path.join(hubData, 'screenshots');
  fs.mkdirSync(shots, { recursive: true });
  const [mine, other] = ['mine.png', 'other.png'].map((n) => { const f = path.join(shots, n); fs.writeFileSync(f, PNG); return f; });
  const folder = path.join(hubData, 'blender', 'job1', 'out');
  fs.mkdirSync(path.join(folder, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'sub', 'hat.fbx'), 'a hat');
  const empty = path.join(hubData, 'blender', 'job2', 'out');
  fs.mkdirSync(empty, { recursive: true });
  instead('blender_result', () => ({ ok: true, folder: made(folder), none: made(empty), files: [{ path: path.join(folder, 'sub', 'hat.fbx') }], shot: made(mine), log: [`saved ${path.join(folder, 'sub', 'hat.fbx')} and ${other}`] }));
  const hub = await ask('hub', 'blender_result', { job: 'x' });
  assert.deepEqual([hub.folder, hub.shot, hub.files_on], [folder, mine, undefined]);
  const r = await ask('paired', 'blender_result', { job: 'x' });
  const there = path.join(fs.realpathSync.native(appData), 'results');
  assert.deepEqual([r.folder, r.none, r.files[0].path, r.shot, r.files_on], [path.join(there, 'blender', 'job1', 'out'), null, path.join(there, 'blender', 'job1', 'out', 'sub', 'hat.fbx'), path.join(there, 'screenshots', 'mine.png'), 'imac']);
  assert.equal(fs.readFileSync(r.files[0].path, 'utf8'), 'a hat');
  assert.equal(r.log[0], `saved ${r.files[0].path} and ${other}`);
  assert.ok(!fs.existsSync(path.join(there, 'screenshots', 'other.png')));
  const before = fs.statSync(r.shot).mtimeMs;
  await ask('paired', 'blender_result', { job: 'x' });
  assert.equal(fs.statSync(r.shot).mtimeMs, before, 'sent once');
});

test('save_image: a picture of this PC\'s call, from its results folder to a file it names there; the folder setting counts there', async () => {
  instead('blender_result', () => ({ content: [{ type: 'image', data: PNG.toString('base64'), mimeType: 'image/png' }], isError: false }));
  const text = (await ask('paired', 'blender_result', { job: 'x' })).text;
  const saved = /Image saved at (.*?\.png)\./.exec(text)?.[1] ?? '';
  assert.ok(saved.startsWith(path.join(fs.realpathSync.native(appData), 'results', 'screenshots')), text);
  assert.match(text, /on 'imac'/);
  const to = path.join(art, 'new', 'shot.png');
  const r = await ask('paired', 'save_image', { source: saved, destination: to });
  assert.deepEqual([r.ok, r.path, r.files_on], [true, fs.realpathSync.native(to), 'imac'], r.text);
  assert.deepEqual(fs.readFileSync(to), PNG);
  assert.match((await ask('paired', 'save_image', { source: saved, destination: to })).text, /overwrite/);
  assert.ok((await ask('paired', 'save_image', { from_tool: 'blender_result', destination: to, overwrite: true })).ok);
  assert.match((await ask('hub', 'save_image', { source: sign, destination: path.join(art, 'y.png') })).text, /saved image|image folder|path/i);
  assert.match((await ask('paired', 'save_image', { source: sign, destination: path.join(art, 'y.png') })).text, /source must|saved/i, 'only saved pictures');
  assert.match((await ask('paired', 'save_image', { source: saved, destination: path.join(art, 'y.jpg') })).text, /PNG/);
  assert.match((await ask('paired', 'save_image', { source: saved, destination: `win:${path.join(art, 'y.png')}` })).text, /may not write files on 'win'/);
  set('devices.canWriteOtherFiles', true);
  const y = await ask('paired', 'save_image', { source: saved, destination: `win:${path.join(art, 'y.png')}` });
  for (const closed of [path.join(art, '.git', 'y.png'), path.join(hubData, 'screenshots', 'y.png')]) assert.match((await ask('paired', 'save_image', { source: saved, destination: `win:${closed}` })).text, /can't be used from another PC/, 'nothing is written there either');
  set('devices.canWriteOtherFiles', false);
  assert.equal(y.path, `win:${path.join(art, 'y.png')}`, y.text);
  assert.ok(fs.existsSync(path.join(art, 'y.png')));
  set('capture.saveImage.allowedFolders', [path.join(art, 'new')], '');
  try {
    assert.match((await ask('paired', 'save_image', { source: saved, destination: path.join(art, 'z.png') })).text, /new \(on 'imac'\)|outside/);
    assert.ok((await ask('paired', 'save_image', { source: saved, destination: path.join(art, 'new', 'z.png') })).ok);
  } finally { set('capture.saveImage.allowedFolders', [], ''); }
});

test('a picture one PC\'s agent took is not another\'s newest', async () => {
  instead('blender_result', () => ({ content: [{ type: 'image', data: PNG.toString('base64'), mimeType: 'image/png' }], isError: false }));
  instead('run_blender', () => ({ content: [{ type: 'image', data: PNG.toString('base64'), mimeType: 'image/png' }], isError: false }));
  await ask('hub', 'run_blender', { script: 'x' });
  assert.match((await ask('paired', 'save_image', { from_tool: 'run_blender', destination: path.join(art, 'q.png') })).text, /no saved image from run_blender/);
});

test('a saved place on the caller\'s PC is searched there, and only the piece comes over', async () => {
  const q = { file_path: place, class_name: 'Part' };
  const [hub, paired] = [await ask('hub', 'search_place_file', q), await ask('paired', 'search_place_file', q)];
  assert.ok(hub.ok && hub.total > 0, hub.text);
  assert.deepEqual([paired.found, paired.total, paired.files_on], [hub.found, hub.total, 'imac']);
  assert.deepEqual(copies(), []);
  set('transfer.insert.allowedFolders', [path.join(art, 'set')], '');
  try { for (const who of /** @type {const} */ (['hub', 'paired'])) assert.match((await ask(who, 'search_place_file', q)).text, /allowed|folder/i); } finally { set('transfer.insert.allowedFolders', [art], ''); }
});

test('an app from before this: its paths are refused with what to do, and results stay on the hub and say so', async () => {
  const real = gw.devices.offers;
  gw.devices.offers = (/** @type {string} */ m, /** @type {string} */ method) => (method.startsWith('files.') ? { ok: false, connected: true, problem: 'old' } : real(m, method));
  try {
    instead('open_test_copy');
    assert.match((await ask('paired', 'open_test_copy', { place_file: place })).text, /too old to read it\. Update the app on that PC/);
    assert.equal(given, null, 'the hub\'s file of that name is not opened instead');
    const shot = path.join(hubData, 'screenshots', 'old.png');
    fs.writeFileSync(shot, PNG);
    instead('blender_result', () => ({ ok: true, shot: made(shot) }));
    const r = await ask('paired', 'blender_result', { job: 'x' });
    assert.deepEqual([r.shot, r.files_on], [shot, undefined]);
    assert.match(r.files_problem, /on the hub, 'win', not on 'imac': .*too old/);
  } finally { gw.devices.offers = real; }
});

test('a PC\'s copies of results go when the hub deletes its own; 0 days keeps them', async () => {
  const there = path.join(appData, 'results');
  const old = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const files = ['screenshots/old.png', 'recordings/r1/clip.mp4'].map((n) => { const p = path.join(there, n); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, 'x'); fs.utimesSync(p, old, old); return p; });
  set('data.recordings.keepDays', 0, '');
  gw.features.files.sweep();
  await waitFor(() => !fs.existsSync(files[0]), 5000, 'the old picture to go');
  assert.ok(fs.existsSync(files[1]));
  set('data.recordings.keepDays', 7, '');
  gw.features.files.sweep();
  await waitFor(() => !fs.existsSync(files[1]), 5000, 'the old clip to go');
});

test("run_playtest's place_file is the caller's, as open_test_copy's is: a copy with the name it gave", async () => {
  instead('run_playtest', (a) => ({ ok: true, from: a.place_file, holds: fs.readFileSync(a.place_file).equals(fs.readFileSync(place)) }));
  const r = await ask('paired', 'run_playtest', { project: 'x', place_file: place });
  assert.deepEqual([r.from, r.holds, r.files_on], [place, true, 'imac']);
  assert.notEqual(given.place_file, place);
  assert.equal(path.basename(given.place_file), path.basename(place));
  assert.deepEqual(copies(), []);
  const folder = await ask('paired', 'run_playtest', { project: 'x', place_file: path.dirname(place) });
  assert.match(JSON.stringify(folder), /is a folder, and place_file takes one file/);
  assert.deepEqual(copies(), []);
  const before = gw.features.scripted.readsFrom;
  gw.features.scripted.readsFrom = () => true;
  try {
    await ask('paired', 'run_playtest', { project: 'x', place_file: place });
    assert.equal(copies().length, 1, 'its run has answered and not taken it yet');
  } finally { gw.features.scripted.readsFrom = before; }
  gw.features.files.sweep();
  assert.deepEqual(copies(), []);
  await ask('hub', 'run_playtest', { project: 'x', place_file: place });
  assert.equal(given.place_file, place);
});

test('a copy that something still needs stays until the sweep', async () => {
  const before = gw.features.testCopies.copies.readsFrom;
  let needed = true;
  gw.features.testCopies.copies.readsFrom = () => needed;
  try {
    instead('open_test_copy', (a) => ({ ok: true, from: a.place_file }));
    await ask('paired', 'open_test_copy', { place_file: place });
    assert.equal(copies().length, 1);
    needed = false;
    gw.features.files.sweep();
    assert.deepEqual(copies(), []);
  } finally { gw.features.testCopies.copies.readsFrom = before; }
});
