// The Install Blender button: the machine's end (src/devices/blenderInstall.js) with a fake blender.org and fake programs
// (nothing is downloaded, unpacked or started), and what the dashboard offers (blenderOffer). The hub's end, over a real
// app link, is in blender-jobs.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { buildSuffix, createBlenderInstaller, mcpIn, newestBlender } from '../src/devices/blenderInstall.js';
import { BLENDER_INSTALL_FREE_GB, BLENDER_MCP_RELEASE_URL, BLENDER_RELEASES_URL, BLENDER_SETUP_ARGS, BLENDER_SETUP_DONE } from '../src/constants/blender.js';
import { decodePowerShell } from '../src/machines/hosts/common.js';
import { tmpDir, waitFor } from './helpers.mjs';

const { blenderOffer, blenderPost } = await import('../dashboard/ui.js');

const BUILD = Buffer.from('a whole Blender');
const MCP = Buffer.from('an add-on');
const sha256 = (/** @type {Buffer} */ b) => crypto.createHash('sha256').update(b).digest('hex');
const links = (/** @type {string[]} */ names) => names.map((n) => `<a href="${n}">${n}</a>`).join('\n');

/** A fake blender.org. @param {{sum?: string, newest?: string}} [o] */
function site({ sum = sha256(BUILD), newest = '5.3.1' } = {}) {
  const series = newest.split('.').slice(0, 2).join('.');
  const builds = (/** @type {string} */ v) => ['windows-x64.zip', 'macos-arm64.dmg', 'linux-x64.tar.xz'].map((s) => `blender-${v}-${s}`);
  /** @type {string[]} */
  const asked = [];
  /** @type {Record<string, string|Buffer>} */
  const pages = {
    [BLENDER_RELEASES_URL]: links(['Blender4.5/', 'Blender5.10/', `Blender${series}/`, 'BlenderBenchmark2.0/']),
    // A series that has a folder and no release in it yet.
    [`${BLENDER_RELEASES_URL}Blender5.10/`]: links([]),
    [`${BLENDER_RELEASES_URL}Blender${series}/`]: links([...builds(`${series}.0`), ...builds(newest), `blender-${newest}.sha256`]),
    [`${BLENDER_RELEASES_URL}Blender${series}/blender-${newest}.sha256`]: builds(newest).map((n) => `${sum}  ${n}`).join('\n'),
    ...Object.fromEntries(builds(newest).map((n) => [`${BLENDER_RELEASES_URL}Blender${series}/${n}`, BUILD])),
    [BLENDER_MCP_RELEASE_URL]: JSON.stringify({ assets: [{ name: 'blender-1.0.3.mcpb', browser_download_url: 'https://x.test/no' }, { name: 'mcp-1.0.3.zip', browser_download_url: 'https://x.test/mcp.zip' }] }),
    'https://x.test/mcp.zip': MCP,
  };
  const get = /** @type {typeof fetch} */ (async (url) => {
    asked.push(String(url));
    const body = pages[String(url)];
    return body === undefined ? new Response('no', { status: 404 }) : new Response(/** @type {*} */ (body), { headers: { 'content-length': String(body.length) } });
  });
  return { get, asked, pages };
}

/**
 * A machine: its folders, and programs that do what tar, hdiutil, ditto and Blender's setup would.
 * @param {{platform?: string, arch?: string, has?: {version: string, file: string}[], setup?: string, free?: number, web?: ReturnType<typeof site>, home?: string, dataDir?: string}} [o]
 */
function machine({ platform = 'win32', arch = platform === 'win32' ? 'x64' : 'arm64', has = [], setup = `ok\n${BLENDER_SETUP_DONE}\n`, free = 100, web = site(), home = tmpDir(), dataDir = tmpDir() } = {}) {
  const env = platform === 'win32' ? { LOCALAPPDATA: path.join(home, 'local'), APPDATA: path.join(home, 'roaming'), SystemRoot: 'C:\\Windows' } : {};
  /** @type {{command: string, args: string[]}[]} */
  const ran = [];
  /** @type {string[]} what the user has to know */
  const told = [];
  const put = (/** @type {string} */ file) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, ''); };
  const settings = (/** @type {string} */ series) => (platform === 'win32' ? path.join(home, 'roaming', 'Blender Foundation', 'Blender', series) : path.join(home, 'Library', 'Application Support', 'Blender', series));
  const m = createBlenderInstaller({
    dataDir, platform, arch, env, home, log: (line, o) => { if (o?.serious) told.push(line); }, get: web.get, freeBytes: () => free * 1024 ** 3, find: async () => has,
    run: async (command, args) => {
      ran.push({ command, args });
      if (/tar\.exe$/.test(command)) put(path.join(args[3], 'blender-5.3.1-windows-x64', 'blender.exe'));
      if (/ditto$/.test(command)) put(path.join(args[1], 'Contents', 'MacOS', 'Blender'));
      if (args.includes('--python')) {
        const file = path.join(settings('5.3'), 'extensions', 'user_default', 'mcp', 'blender_manifest.toml');
        if (setup.includes(BLENDER_SETUP_DONE)) { put(file); fs.writeFileSync(file, 'id = "mcp"\nversion = "1.0.3"\n'); }
        return setup;
      }
      return '';
    },
  });
  return { m, ran, told, home, dataDir, web, env, settings, done: () => waitFor(() => m.status().state !== 'running', 5000, 'the install to end') };
}

test('Windows: the newest build is downloaded, checked, unpacked for that person, and its add-on set up', async () => {
  const x = machine();
  assert.equal(x.m.start().state, 'running');
  await x.done();
  assert.deepEqual(x.m.status(), { state: 'done', kind: 'install', step: null, percent: null, version: '5.3.1', removed: [], error: null });
  const folder = path.join(x.home, 'local', 'Programs', 'Blender Foundation');
  assert.deepEqual(fs.readdirSync(folder), ['Blender 5.3.1']);
  assert.ok(fs.existsSync(path.join(folder, 'Blender 5.3.1', 'blender.exe')));
  const setup = x.ran.at(-1);
  assert.equal(setup?.command, path.join(folder, 'Blender 5.3.1', 'blender.exe'));
  assert.deepEqual(setup?.args.slice(0, BLENDER_SETUP_ARGS.length), [...BLENDER_SETUP_ARGS]);
  assert.ok(BLENDER_SETUP_ARGS.includes('--background'), 'no window');
  assert.equal(mcpIn('5.3.1', { platform: 'win32', env: x.env, home: x.home }), '1.0.3');
  assert.ok(!fs.existsSync(path.join(x.dataDir, 'blender-install')), 'the download is not left behind');
});

test('a Mac: the app is copied from its disk image into that person\'s Applications, and the image let go', async () => {
  const x = machine({ platform: 'darwin' });
  x.m.start();
  await x.done();
  assert.equal(x.m.status().state, 'done', x.m.status().error ?? '');
  assert.ok(fs.existsSync(path.join(x.home, 'Applications', 'Blender 5.3.1.app', 'Contents', 'MacOS', 'Blender')));
  assert.deepEqual(x.ran.map((r) => path.basename(r.command)), ['hdiutil', 'ditto', 'hdiutil', 'Blender']);
  assert.ok(x.ran[0].args.includes('-nobrowse'), 'the disk does not show on the desktop');
});

test('a damaged download, no disk space or no build: it says so and leaves nothing', async () => {
  const damaged = machine({ web: site({ sum: 'f'.repeat(64) }) });
  damaged.m.start();
  await damaged.done();
  assert.match(damaged.m.status().error ?? '', /damaged/);
  assert.deepEqual(damaged.ran, []);
  assert.deepEqual(fs.readdirSync(path.join(damaged.home, 'local', 'Programs', 'Blender Foundation')), []);

  const full = machine({ free: BLENDER_INSTALL_FREE_GB - 1 });
  full.m.start();
  await full.done();
  assert.match(full.m.status().error ?? '', /Not enough disk space: 3\.0 GB free/);
  assert.ok(!full.web.asked.some((u) => u.endsWith('.zip')), 'nothing was downloaded');

  assert.deepEqual([buildSuffix('darwin', 'x64'), buildSuffix('linux', 'x64'), buildSuffix('win32', 'arm64')], [null, null, 'windows-arm64.zip']);
  assert.equal(machine({ platform: 'darwin', arch: 'x64' }).m.can, false);
});

test('a Blender already here is used as it is; one whose add-on fails says Blender itself is in', async () => {
  const x = machine({ has: [{ version: '5.3.1', file: 'C:\\theirs\\blender.exe' }] });
  x.m.start();
  await x.done();
  assert.equal(x.m.status().state, 'done');
  assert.deepEqual(x.ran.map((r) => r.command), ['C:\\theirs\\blender.exe']);
  assert.ok(!x.web.asked.some((u) => u.includes('windows-x64')));

  const bad = machine({ setup: 'it crashed\n' });
  bad.m.start();
  await bad.done();
  assert.equal(bad.m.status().error, 'Blender 5.3.1 is installed, but its MCP add-on is not: Blender ended before it was done');
});

test('an update replaces the one put here before in its series, and nothing else', async () => {
  const home = tmpDir();
  const dataDir = tmpDir();
  const folder = path.join(home, 'local', 'Programs', 'Blender Foundation');
  const mine = ['5.3.0', '4.5.2'].map((version) => ({ version, folder: path.join(folder, `Blender ${version}`) }));
  for (const f of [...mine.map((p) => p.folder), path.join(folder, 'Blender 5.3 theirs')]) fs.mkdirSync(f, { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'blender-installed.json'), JSON.stringify({ placed: mine }));
  const x = machine({ home, dataDir });
  x.m.start();
  await x.done();
  assert.equal(x.m.status().state, 'done', x.m.status().error ?? '');
  assert.deepEqual(fs.readdirSync(folder).sort(), ['Blender 4.5.2', 'Blender 5.3 theirs', 'Blender 5.3.1']);
});

test('its record of what it put here is unreadable: nothing is replaced or overwritten, and the user is told', async () => {
  const x = machine();
  const record = path.join(x.dataDir, 'blender-installed.json');
  const old = path.join(x.home, 'local', 'Programs', 'Blender Foundation', 'Blender 5.3.0');
  fs.mkdirSync(old, { recursive: true });
  fs.writeFileSync(record, '{broken');
  x.m.start();
  await x.done();
  assert.equal(x.m.status().state, 'done', x.m.status().error ?? '');
  assert.equal(fs.readFileSync(record, 'utf8'), '{broken');
  assert.ok(fs.existsSync(old));
  assert.equal(x.told.length, 1);
});

test('the newest is by number, and a series without a release is passed over', async () => {
  assert.equal((await newestBlender(site().get)).version, '5.3.1');
  assert.equal((await newestBlender(site({ newest: '5.11.2' }).get, 'macos-arm64.dmg')).version, '5.11.2');
});

test('the button: what is missing, how it goes, and nothing when all is in', () => {
  const newest = { blender: '5.3.1', mcp: '1.0.3' };
  const offer = (/** @type {*} */ b) => { const o = blenderOffer({ canInstall: true, newest, install: null, ...b }); return o && [o.text, o.button]; };
  assert.deepEqual(offer({ versions: [] }), ['Not installed', 'Install']);
  assert.deepEqual(offer({ versions: ['5.2.0'], mcp: '1.0.0' }), ['5.3.1 is out', 'Update']);
  assert.deepEqual(offer({ versions: ['5.3.1'], mcp: null }), ['No MCP add-on', 'Install']);
  assert.deepEqual(offer({ versions: ['5.3.1'], mcp: '1.0.2' }), ['MCP add-on 1.0.3 is out', 'Update']);
  assert.equal(offer({ versions: ['5.3.1'], mcp: '1.0.3' }), null);
  assert.equal(offer({ versions: ['5.4.0'], mcp: '1.0.3' }), null);
  // Its app is too old to do it, or has not said; and the hub that can't look up what is newest offers no update.
  assert.equal(offer({ versions: [], canInstall: false }), null);
  assert.equal(offer({ versions: null }), null);
  assert.equal(offer({ versions: ['5.2.0'], mcp: '1.0.0', newest: null }), null);
  assert.deepEqual(offer({ versions: [], install: { state: 'running', step: 'downloading', percent: 43 } }), ['Downloading 43%', null]);
  assert.equal(blenderOffer({ canInstall: true, versions: [], install: { state: 'failed', error: 'no space' } })?.error, 'no space');
  // Old ones can go once the newest is in, never before; and only where its app knows how.
  assert.deepEqual(offer({ versions: ['5.3.1', '5.2.0', '5.0.0'], mcp: '1.0.3', canRemove: true }), ['5.2.0, 5.0.0 are old', 'Remove old versions']);
  assert.deepEqual(offer({ versions: ['5.2.0', '5.0.0'], mcp: '1.0.3', canRemove: true }), ['5.3.1 is out', 'Update']);
  assert.equal(offer({ versions: ['5.3.1', '5.2.0'], mcp: '1.0.3', canRemove: false }), null);
  assert.deepEqual(offer({ versions: ['5.3.1', '5.2.0'], install: { state: 'running', kind: 'remove', step: 'removing' } }), ['Removing…', null]);
  assert.equal(blenderPost('a b', { does: 'remove' }), '/machines/a%20b/blender/remove-old');
});

// ------------------------------------------------------------ Remove old versions

/** Blenders as folders on a machine; run answers for the programs a removal starts. @param {{platform?: string, versions: string[], put?: string[], open?: string[], answer?: (x: {command: string, args: string[], folder: (v: string) => string}) => string}} o */
async function removal({ platform = 'win32', versions, put = [], open = [], answer = () => '' }) {
  const root = tmpDir();
  const dataDir = tmpDir();
  const folder = (/** @type {string} */ v) => path.join(root, `Blender ${v}${platform === 'darwin' ? '.app' : ''}`);
  const file = (/** @type {string} */ v) => (platform === 'darwin' ? path.posix.join(folder(v).split(path.sep).join('/'), 'Contents/MacOS/Blender') : path.join(folder(v), 'blender.exe'));
  for (const v of versions) { fs.mkdirSync(path.dirname(file(v)), { recursive: true }); fs.writeFileSync(file(v), v); }
  fs.writeFileSync(path.join(dataDir, 'blender-installed.json'), JSON.stringify({ placed: put.map((version) => ({ version, folder: platform === 'darwin' ? folder(version).split(path.sep).join('/') : folder(version) })) }));
  /** @type {{command: string, args: string[]}[]} */
  const ran = [];
  const m = createBlenderInstaller({
    dataDir, platform, arch: platform === 'darwin' ? 'arm64' : 'x64', env: { SystemRoot: 'C:\\Windows' }, home: root, find: async () => versions.map((version) => ({ version, file: file(version) })), open: async () => open.map(file),
    run: async (command, args) => { ran.push({ command, args }); return answer({ command, args, folder }); },
  });
  m.removeOld();
  await waitFor(() => m.status().state !== 'running', 5000, 'the removal to end');
  return { status: m.status(), ran, folder, left: fs.readdirSync(root).sort() };
}
const GUIDS = { '5.2.0': '{72D5FB89-E923-4FC7-B2DE-14ED7C4B104F}', '5.0.0': '{42953594-7E2A-46C1-83C0-F536CDE28D69}' };
/** Windows with Blender's installer behind 5.2.0 and 5.0.0. yes: whether someone says Yes to its question. */
const windows = (/** @type {boolean} */ yes) => (/** @type {{command: string, args: string[], folder: (v: string) => string}} */ { command, args, folder }) => {
  if (/reg\.exe$/.test(command)) return Object.entries(GUIDS).map(([v, id]) => `\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Uninstall\\${id}\r\n    InstallLocation    REG_SZ    ${folder(v)}\\\r\n    Publisher    REG_SZ    Blender Foundation\r\n`).join('');
  const script = decodePowerShell(String(args.at(-1)));
  if (!yes) throw new Error('The operation was canceled by the user');
  for (const [v, id] of Object.entries(GUIDS)) if (script.includes(id)) fs.rmSync(path.join(folder(v), 'blender.exe'));
  return '';
};

test('Remove old versions on Windows: one question for all from the installer, its own folders by itself, and the newest stays', async () => {
  const x = await removal({ versions: ['5.3.1', '5.2.0', '5.1.0', '5.0.0'], put: ['5.1.0'], answer: windows(true) });
  assert.equal(x.status.error, null);
  assert.deepEqual([x.status.state, x.status.kind, x.status.version, [...x.status.removed].sort()], ['done', 'remove', '5.3.1', ['5.0.0', '5.1.0', '5.2.0']]);
  assert.deepEqual(x.left, ['Blender 5.3.1'], 'the empty folders go too');
  const asked = x.ran.filter((r) => /powershell\.exe$/.test(r.command));
  assert.equal(asked.length, 1);
  assert.match(decodePowerShell(String(asked[0].args.at(-1))), /-Verb RunAs[^]*msiexec \/x \{72D5[^]*& msiexec \/x \{4295/);
});

test('an old one stays, and says why: nobody said Yes, it is open, or it came another way', async () => {
  const no = await removal({ versions: ['5.3.1', '5.2.0'], answer: windows(false) });
  assert.equal(no.status.state, 'failed');
  assert.match(no.status.error ?? '', /Blender 5\.2\.0 stays: nobody said Yes/);
  const open = await removal({ versions: ['5.3.1', '5.2.0'], open: ['5.2.0'], answer: windows(true) });
  assert.match(open.status.error ?? '', /5\.2\.0 stays: it is open/);
  assert.deepEqual(open.ran, []);
  const steam = await removal({ versions: ['5.3.1', '4.4.0'], answer: windows(true) });
  assert.match(steam.status.error ?? '', /4\.4\.0 stays: it was not put there by an installer/);
  assert.deepEqual([no.left, open.left, steam.left], [['Blender 5.2.0', 'Blender 5.3.1'], ['Blender 5.2.0', 'Blender 5.3.1'], ['Blender 4.4.0', 'Blender 5.3.1']]);
  const alone = await removal({ versions: ['5.3.1'] });
  assert.deepEqual([alone.status.state, alone.status.removed], ['done', []]);
});

test('on a Mac an app goes only when nothing was added inside it', async () => {
  const x = await removal({ platform: 'darwin', versions: ['5.3.1', '5.2.0', '4.5.0'], answer: ({ command, args }) => {
    assert.equal(command, '/usr/bin/codesign');
    if (String(args.at(-1)).includes('4.5.0')) throw new Error('a sealed resource is missing or invalid');
    return '';
  } });
  assert.deepEqual([x.status.removed, x.left], [['5.2.0'], ['Blender 4.5.0.app', 'Blender 5.3.1.app']]);
  assert.match(x.status.error ?? '', /4\.5\.0 stays/);
});
