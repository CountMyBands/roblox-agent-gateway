// @ts-check
// Blender put on this machine by its Install button (Devices, Settings): the newest release from blender.org, unpacked for
// the person signed in, with Blender's own MCP add-on on. Data only, as blenderHost.js: the hub says "install", never what
// or from where. Nothing opens on the screen and nothing asks for an administrator: Blender's portable build on Windows
// (the Programs folder of that person), the app from its disk image on a Mac (their own Applications folder).
//
//   blender.install {}        starts it (one at a time); answers blender.installStatus
//   blender.removeOld {}      the Remove old versions button: every Blender but the newest goes (blenderRemove.js)
//   blender.installStatus {}  {state: idle|running|done|failed, kind: install|remove, step, percent, version, removed, error}
// An install never touches what a person installed themselves: a newest Blender already here is used as it is, and an
// update goes beside older ones. Only a folder this put there earlier is replaced.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { errorText, fill } from '../core/text.js';
import { readStore, writeFileAtomic } from '../core/files.js';
import { sleep } from '../core/sleep.js';
import { removeOldBlenders } from './blenderRemove.js';
import {
  BLENDER_DOWNLOAD_STALL_MS, BLENDER_INSTALL_FREE_GB, BLENDER_INSTALL_FREE_GB_TEXT, BLENDER_INSTALL_STEP_TIMEOUT_MS, BLENDER_MCP_RELEASE_URL, BLENDER_PAGE_TIMEOUT_MS,
  BLENDER_RELEASES_URL, BLENDER_SETUP_ARGS, BLENDER_SETUP_DONE, BLENDER_SETUP_SCRIPT,
} from '../constants/blender.js';

const GB = 1024 ** 3; // not-a-rule: bytes per GB
const WHOLE = 100; // not-a-rule: percent
const MOVE_TRIES = 20; // not-a-rule: a scanner lets go of new files within seconds
const MOVE_RETRY_MS = 500; // not-a-rule: between those tries

/**
 * @typedef {{state: 'idle'|'running'|'done'|'failed', kind: 'install'|'remove', step: 'looking'|'downloading'|'unpacking'|'settingUp'|'removing'|null, percent: number|null, version: string|null, removed: string[], error: string|null}} InstallStatus
 * @typedef {{version: string, file: string}} FoundBlender
 * @typedef {(line: string, o?: {serious?: {kind: string, id: string}}) => void} Log  serious: the user has to know (PROBLEMS_SERIOUS)
 * @typedef {(command: string, args: string[], signal?: AbortSignal) => Promise<string>} Run  what it printed; throws when it fails
 */

/** The end of the build's file name for a machine, or null where Blender publishes none it can use. @param {string} platform @param {string} arch */
export function buildSuffix(platform, arch) {
  if (platform === 'win32') return arch === 'arm64' ? 'windows-arm64.zip' : arch === 'x64' ? 'windows-x64.zip' : null;
  return platform === 'darwin' && arch === 'arm64' ? 'macos-arm64.dmg' : null;
}

/** Newest first. @param {string} a @param {string} b */
const newer = (a, b) => b.localeCompare(a, 'en', { numeric: true });

/** @param {typeof fetch} get @param {string} url */
async function page(get, url) {
  const res = await get(url, { signal: AbortSignal.timeout(BLENDER_PAGE_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
  return res;
}

/**
 * The newest released Blender, from the list of folders and files at BLENDER_RELEASES_URL. suffix: the build it must have
 * (buildSuffix); '' for any. @param {typeof fetch} get @param {string} [suffix] @returns {Promise<{version: string, folder: string}>}
 */
export async function newestBlender(get, suffix = '') {
  const list = await (await page(get, BLENDER_RELEASES_URL)).text();
  const series = [...new Set([...list.matchAll(/href="Blender(\d+\.\d+)\/"/g)].map((m) => m[1]))].sort(newer);
  for (const s of series) {
    const folder = `${BLENDER_RELEASES_URL}Blender${s}/`;
    const files = await (await page(get, folder)).text();
    const versions = [...files.matchAll(/href="blender-(\d+\.\d+\.\d+)-([\w.-]+)"/g)].filter((m) => !suffix || m[2] === suffix).map((m) => m[1]).sort(newer);
    if (versions.length) return { version: versions[0], folder };
  }
  throw new Error('blender.org lists no Blender for this machine');
}

/** The newest release of Blender's MCP add-on. @param {typeof fetch} get @returns {Promise<{version: string, url: string}>} */
export async function newestMcp(get) {
  const release = /** @type {*} */ (await (await page(get, BLENDER_MCP_RELEASE_URL)).json());
  const file = (Array.isArray(release?.assets) ? release.assets : []).find((/** @type {*} */ a) => /^mcp-[\d.]+\.zip$/.test(a?.name ?? ''));
  if (!file) throw new Error("Blender's MCP add-on has no download in its newest release");
  return { version: /^mcp-([\d.]+)\.zip$/.exec(file.name)?.[1] ?? '', url: String(file.browser_download_url) };
}

/** Where a Blender keeps its person's settings and add-ons. @param {string} version @param {{platform: string, env: NodeJS.ProcessEnv, home: string}} o */
function settingsFolder(version, { platform, env, home }) {
  const series = version.split('.').slice(0, 2).join('.');
  if (platform === 'win32') return path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Blender Foundation', 'Blender', series);
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'Blender', series);
  return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'blender', series);
}

/**
 * The version of Blender's MCP add-on in a Blender's settings, or null when it has none.
 * @param {string} version the Blender @param {{platform?: string, env?: NodeJS.ProcessEnv, home?: string}} [o] @returns {string|null}
 */
export function mcpIn(version, { platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  const root = path.join(settingsFolder(version, { platform, env, home }), 'extensions');
  /** @type {string[]} */
  let repos = [];
  try { repos = fs.readdirSync(root); } catch { return null; }
  return repos.flatMap((repo) => {
    try { return /^version\s*=\s*"([^"]+)"/m.exec(fs.readFileSync(path.join(root, repo, 'mcp', 'blender_manifest.toml'), 'utf8'))?.[1] ?? []; } catch { return []; }
  }).sort(newer)[0] ?? null;
}

/** @type {Run} hidden; its output is only read when it fails, or to see that it finished */
const runReal = (command, args, signal) => new Promise((resolve, reject) => {
  execFile(command, args, { windowsHide: true, timeout: BLENDER_INSTALL_STEP_TIMEOUT_MS, maxBuffer: Infinity, signal }, (e, out, err) => {
    if (!e) { resolve(String(out)); return; }
    const said = `${err}\n${out}`.split(/[\r\n]+/).map((l) => l.trim()).filter(Boolean);
    reject(new Error(said.findLast((l) => /error/i.test(l)) ?? said.at(-1) ?? errorText(e)));
  });
});

/**
 * @param {{
 *   dataDir: string, find: () => Promise<FoundBlender[]>, platform?: string, arch?: string, env?: NodeJS.ProcessEnv, home?: string,
 *   get?: typeof fetch, run?: Run, freeBytes?: (folder: string) => number, log?: Log, open?: () => Promise<string[]>,
 * }} o  find: the Blenders here (blenderHost); open: the programs of those open now; get, run, freeBytes: tests pass fakes
 */
export function createBlenderInstaller({
  dataDir, find, platform = process.platform, arch = process.arch, env = process.env, home = os.homedir(), get = fetch, run = runReal,
  freeBytes = (folder) => { const s = fs.statfsSync(folder); return s.bavail * s.bsize; }, log = () => {}, open = async () => [],
}) {
  const suffix = buildSuffix(platform, arch);
  const workDir = path.join(dataDir, 'blender-install');
  /** The folders this put here, so an update replaces its own and never somebody's. */
  const placedFile = path.join(dataDir, 'blender-installed.json');
  const programs = platform === 'win32' ? path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Programs', 'Blender Foundation') : path.join(home, 'Applications');
  const nameOf = (/** @type {string} */ version) => `Blender ${version}${platform === 'win32' ? '' : '.app'}`;
  const programIn = (/** @type {string} */ folder) => (platform === 'win32' ? path.join(folder, 'blender.exe') : path.join(folder, 'Contents', 'MacOS', 'Blender'));

  /** @type {InstallStatus} */
  let status = { state: 'idle', kind: 'install', step: null, percent: null, version: null, removed: [], error: null };
  const abort = new AbortController();
  /** @type {Promise<void>} */
  let going = Promise.resolve();
  const step = (/** @type {InstallStatus['step']} */ name, /** @type {number|null} */ percent = null) => { status = { ...status, step: name, percent }; };

  /** A folder moved, tried again while a virus scanner still reads what is in it. @param {string} from @param {string} to */
  async function move(from, to) {
    for (let n = 1; ; n++) {
      try { fs.renameSync(from, to); return; } catch (e) {
        if (n >= MOVE_TRIES || abort.signal.aborted || !['EPERM', 'EACCES', 'EBUSY'].includes(/** @type {*} */ (e).code)) throw e;
        await sleep(MOVE_RETRY_MS);
      }
    }
  }
  const gone = (/** @type {string} */ folder) => fs.promises.rm(folder, { recursive: true, force: true }).catch(() => {});

  /** A file from the network; told how far it is. @param {string} url @param {string} to @param {(percent: number) => void} [onPercent] @returns {Promise<string>} its sha256 */
  async function download(url, to, onPercent = () => {}) {
    const stalled = new AbortController();
    const alarm = setTimeout(() => stalled.abort(new Error('the download stopped arriving')), BLENDER_DOWNLOAD_STALL_MS);
    const out = fs.openSync(to, 'w');
    try {
      const res = await get(url, { signal: AbortSignal.any([abort.signal, stalled.signal]) });
      if (!res.ok || !res.body) throw new Error(`${new URL(url).host} answered ${res.status}`);
      const size = Number(res.headers.get('content-length')) || 0;
      const hash = crypto.createHash('sha256');
      let done = 0;
      for await (const piece of /** @type {AsyncIterable<Uint8Array>} */ (/** @type {*} */ (res.body))) {
        alarm.refresh();
        fs.writeSync(out, piece);
        hash.update(piece);
        done += piece.length;
        if (size) onPercent(Math.floor((done / size) * WHOLE));
      }
      return hash.digest('hex');
    } finally { clearTimeout(alarm); fs.closeSync(out); }
  }

  /** The Blender in a downloaded build, unpacked beside where it goes, then moved there whole. @param {string} file @param {string} version @returns {Promise<string>} its folder */
  async function unpack(file, version) {
    const staging = path.join(programs, `.unpacking ${version}`);
    const to = path.join(programs, nameOf(version));
    await gone(staging);
    fs.mkdirSync(staging, { recursive: true });
    try {
      let from = path.join(staging, nameOf(version));
      if (platform === 'win32') {
        // Windows' own tar reads zip files.
        await run(path.join(env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', file, '-C', staging], abort.signal);
        const [inside] = fs.readdirSync(staging).map((n) => path.join(staging, n)).filter((f) => fs.existsSync(programIn(f)));
        if (!inside) throw new Error('the download holds no Blender');
        from = inside;
      } else {
        const disk = path.join(workDir, 'disk');
        fs.mkdirSync(disk, { recursive: true });
        await run('/usr/bin/hdiutil', ['attach', '-nobrowse', '-noautoopen', '-readonly', '-mountpoint', disk, file], abort.signal);
        try { await run('/usr/bin/ditto', [path.join(disk, 'Blender.app'), from], abort.signal); } finally { await run('/usr/bin/hdiutil', ['detach', '-force', disk]).catch(() => {}); }
      }
      // Whatever has this exact name does not start (find did not list it): it makes way.
      if (fs.existsSync(to)) await move(to, path.join(staging, 'broken'));
      await move(from, to);
      return to;
    } finally { await gone(staging); }
  }

  /** The folders this put here before of the same series, now that a newer one is in: one in use stays. @param {string} folder @param {string} version */
  async function replaceOwn(folder, version) {
    const series = version.split('.').slice(0, 2).join('.');
    const { data, error } = readStore(placedFile, (d) => Array.isArray(d.placed));
    // Not overwritten: older folders of its own then stay until the file is readable again.
    if (error) { log(error.message, { serious: error.serious }); return; }
    /** @type {{folder: string, version: string}[]} */
    const placed = data?.placed ?? [];
    const kept = [{ folder, version }];
    for (const p of placed) {
      if (p.folder === folder || !fs.existsSync(p.folder)) continue;
      if (!p.version.startsWith(`${series}.`)) { kept.push(p); continue; }
      const aside = path.join(programs, `.replaced ${p.version}`);
      try { fs.renameSync(p.folder, aside); } catch { kept.push(p); continue; }
      await gone(aside);
    }
    writeFileAtomic(placedFile, JSON.stringify({ placed: kept }));
  }

  async function install() {
    if (!suffix) throw new Error('Blender has no build for this machine that can be installed from here');
    step('looking');
    fs.mkdirSync(workDir, { recursive: true });
    fs.mkdirSync(programs, { recursive: true });
    const { version, folder } = await newestBlender(get, suffix);
    status = { ...status, version };
    let program = (await find()).find((b) => b.version === version)?.file;
    if (!program) {
      const free = freeBytes(programs) / GB;
      if (free < BLENDER_INSTALL_FREE_GB) throw new Error(fill(BLENDER_INSTALL_FREE_GB_TEXT, { free: free.toFixed(1), needed: BLENDER_INSTALL_FREE_GB }));
      const name = `blender-${version}-${suffix}`;
      const sums = await (await page(get, `${folder}blender-${version}.sha256`)).text();
      const sum = sums.split('\n').map((l) => l.trim().split(/\s+\*?/)).find(([, file]) => file === name)?.[0];
      if (!sum) throw new Error(`blender.org gives no checksum for ${name}`);
      step('downloading', 0);
      const file = path.join(workDir, name);
      if (await download(`${folder}${name}`, file, (percent) => step('downloading', percent)) !== sum) throw new Error('the download arrived damaged. Try again');
      step('unpacking');
      const placed = await unpack(file, version);
      fs.rmSync(file, { force: true });
      program = programIn(placed);
      await replaceOwn(placed, version);
      log(`Blender ${version} is in ${placed}`);
    }
    step('settingUp');
    try {
      const mcp = await newestMcp(get);
      if (mcpIn(version, { platform, env, home }) !== mcp.version) {
        const zip = path.join(workDir, `mcp-${mcp.version}.zip`);
        await download(mcp.url, zip);
        const script = path.join(workDir, 'setup.py');
        fs.writeFileSync(script, BLENDER_SETUP_SCRIPT);
        const said = await run(program, [...BLENDER_SETUP_ARGS, '--python', script, '--', zip], abort.signal);
        if (!said.includes(BLENDER_SETUP_DONE)) throw new Error('Blender ended before it was done');
        log(`Blender ${version} has its MCP add-on ${mcp.version}`);
      }
    } catch (e) { throw new Error(`Blender ${version} is installed, but its MCP add-on is not: ${errorText(e)}`); }
  }

  async function removeOld() {
    step('removing');
    const found = await find();
    if (!found.length) throw new Error('Blender is not on this machine');
    const { data, error } = readStore(placedFile, (d) => Array.isArray(d.placed));
    if (error) log(error.message, { serious: error.serious });
    const { removed, stayed } = await removeOldBlenders({
      found, open, placed: data?.placed ?? [], platform, env, run, signal: abort.signal,
      onStep: (version) => { status = { ...status, version }; },
    });
    status = { ...status, removed, version: found[0].version };
    if (removed.length) log(`removed Blender ${removed.join(', ')}; ${found[0].version} stays`);
    if (stayed.length) throw new Error(stayed.map((s) => `Blender ${s.version} stays: ${s.why}`).join('. '));
  }

  /** Starts one of the two, unless one runs. @param {InstallStatus['kind']} kind @param {() => Promise<void>} work @returns {InstallStatus} */
  function begin(kind, work) {
    if (status.state !== 'running' && !abort.signal.aborted) {
      status = { state: 'running', kind, step: 'looking', percent: null, version: null, removed: [], error: null };
      // Over only once its download is gone: the next one may start at once.
      going = work().then(() => null, errorText).then(async (error) => {
        await gone(workDir);
        status = { ...status, state: error === null ? 'done' : 'failed', step: null, percent: null, error };
        if (error !== null) log(`${kind === 'install' ? 'not installed' : 'not all removed'}: ${error}`);
      });
    }
    return { ...status };
  }

  return {
    /** Whether this machine can install Blender at all. */
    can: Boolean(suffix),
    status: () => ({ ...status }),
    /** Install or Update, unless one runs. */
    start: () => begin('install', install),
    /** Remove old versions, unless one runs. */
    removeOld: () => begin('remove', removeOld),
    /** The app quits: an install under way ends, and what it unpacked so far goes. */
    async close() { abort.abort(new Error('the app quit')); await going; },
  };
}

/** @typedef {ReturnType<typeof createBlenderInstaller>} BlenderInstaller */
