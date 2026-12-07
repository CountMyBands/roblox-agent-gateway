// @ts-check
// App updates for paired devices, the hub's side. `npm run release` builds a
// release on the hub (scripts/release.mjs): the app for each platform as a zip
// and latest.json with each file's size and SHA-256, staged straight into
// <data>/updates/<version>/ and copied to a GitHub release. The repository is
// private (UPDATES_REPO), so devices never talk to GitHub: the hub fetches the
// newest release with this PC's `gh` login (UPDATES_SOURCE), checks the
// hashes, keeps the files in <data>/updates/<version>/ (the newest
// UPDATES_KEEP_VERSIONS) and serves them to paired devices over the device
// port: GET /api/updates, GET /api/updates/download/:name (a device token or
// the admin token), POST /api/updates/check (the hub). The app on a device
// downloads its platform's zip from there, checks the hash again and replaces
// itself (updater.js). The hub itself never self-updates
// (UPDATES_HUB_SELF_UPDATE): it is updated by hand.
//
// `gh` runs only through the injected runner (src/machines/hosts/run.js; only
// the app passes a real one). Without a runner there is nothing to fetch and
// the summary says so.
//
// v2: lib/updates.js (createUpdates, ghReleases, renameWhenFree).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { compareVersions, sha256File } from './updater.js';
import {
  UPDATES_CHANNEL, UPDATES_CHECK_MINUTES, UPDATES_DEVICES_MATCH_HUB, UPDATES_FETCH_TIMEOUT_MS, UPDATES_KEEP_VERSIONS, UPDATES_RENAME_DELAY_MS, UPDATES_RENAME_TRIES, UPDATES_REPO, UPDATES_SOURCE,
} from '../src/constants/app.js';
import { DEVICES_UPDATES_ASSET_NAME_PATTERN, DEVICES_UPDATES_GH_PATH } from '../src/constants/devices.js';

const MINUTE = 60 * 1000; // not-a-rule: ms per minute
const NOT_FOUND = 404; // not-a-rule: HTTP status
const BUSY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);

/** The release asset for a platform ("darwin-arm64", "win32-x64") in a manifest. @param {*} manifest @param {string} platform */
export function assetFor(manifest, platform) {
  return (manifest?.assets ?? []).find((/** @type {*} */ asset) => asset.platform === platform) ?? null;
}

/**
 * The GitHub CLI: DEVICES_UPDATES_GH_PATH, else the usual install places, else `gh` on PATH.
 * @param {{platform?: string, env?: NodeJS.ProcessEnv, exists?: (file: string) => boolean}} [o]
 */
export function ghBinary({ platform = process.platform, env = process.env, exists = fs.existsSync } = {}) {
  if (DEVICES_UPDATES_GH_PATH) return DEVICES_UPDATES_GH_PATH;
  const candidates = platform === 'win32'
    ? [path.join(env.ProgramFiles || 'C:\\Program Files', 'GitHub CLI', 'gh.exe')]
    : ['/opt/homebrew/bin/gh', '/usr/local/bin/gh', '/usr/bin/gh'];
  return candidates.find((file) => exists(file)) ?? 'gh';
}

/**
 * The default GitHub access, through the runner: the newest release's tag and manifest, and a way to download its files.
 * @param {string} repo @param {import('../src/machines/hosts/common.js').Run} run
 */
export function ghReleases(repo, run) {
  /** @param {string[]} args */
  const gh = async (args) => {
    const r = await run(ghBinary(), args, { timeoutMs: UPDATES_FETCH_TIMEOUT_MS });
    if (r.code !== 0 || r.problem) throw new Error(String(r.problem || r.stderr || `gh exited ${r.code}`).trim().split(/\r?\n/).slice(-2).join(' ')); // not-a-rule: the last two lines of gh's error
    return String(r.stdout);
  };
  /** One release's manifest. @param {string} tag */
  const release = async (tag) => {
    const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'rag-release-'));
    try {
      await gh(['release', 'download', tag, '-R', repo, '-p', 'latest.json', '-D', dir, '--clobber']);
      return { tag, manifest: JSON.parse(fs.readFileSync(path.join(dir, 'latest.json'), 'utf8')) };
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
  return {
    async latest() {
      return release((await gh(['release', 'view', '-R', repo, '--json', 'tagName', '--jq', '.tagName'])).trim());
    },
    /** The release with this tag (UPDATES_DEVICES_MATCH_HUB: the hub's own version). */
    release,
    /** @param {string} tag @param {string} name @param {string} dir */
    download: (tag, name, dir) => gh(['release', 'download', tag, '-R', repo, '-p', name, '-D', dir, '--clobber']),
  };
}

/**
 * Windows refuses to rename a folder while something still holds a file in it open, as antivirus does for a moment after a download is written.
 * @param {string} from @param {string} to @param {{tries?: number, delayMs?: number}} [o]
 */
export async function renameWhenFree(from, to, { tries = UPDATES_RENAME_TRIES, delayMs = UPDATES_RENAME_DELAY_MS } = {}) {
  for (let attempt = 1; ; attempt++) {
    try { fs.renameSync(from, to); return; } catch (/** @type {*} */ error) {
      if (attempt >= tries || !BUSY_CODES.has(error.code)) throw error;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

/**
 * @param {{
 *   dataDir: string,
 *   run?: import('../src/machines/hosts/common.js').Run|null,
 *   releases?: {latest: () => Promise<{tag: string, manifest: *}>, download: (tag: string, name: string, dir: string) => Promise<*>}|null,
 *   enabled?: boolean,
 *   log?: (entry: {type: string, message: string, level?: string}) => void,
 * }} o
 *   releases: a ghReleases-like source (tests); default: ghReleases(UPDATES_REPO, run) when a runner is given;
 *   enabled: the updates.enabled setting (and a source to fetch from); repo: the updates.repo setting
 */
export function createReleases({ dataDir, run = null, releases = null, enabled = true, repo = UPDATES_REPO, log = () => {}, hubVersion = null }) {
  if (UPDATES_SOURCE !== 'ghCli') throw new Error(`releases come from '${UPDATES_SOURCE}', which the hub does not know`);
  const source = releases ?? (run ? ghReleases(repo, run) : null);
  const on = Boolean(enabled && source);
  const root = path.join(dataDir, 'updates');
  /** @type {{dir: string, manifest: *}|null} the newest release that is fully downloaded and checked */
  let ready = null;
  /** @type {Promise<void>|null} */
  let checking = null;
  /** @type {string|null} */
  let checkedAt = null;
  /** @type {string|null} */
  let lastError = source ? null : 'no process runner, so the hub cannot run gh';
  /** @type {NodeJS.Timeout|null} */
  let timer = null;
  const safeName = new RegExp(DEVICES_UPDATES_ASSET_NAME_PATTERN);
  // UPDATES_DEVICES_MATCH_HUB: devices get the release of the hub's own version, and only it.
  const pinned = UPDATES_DEVICES_MATCH_HUB && hubVersion && safeName.test(String(hubVersion)) ? String(hubVersion) : null;

  // Pick up what an earlier run already downloaded (pinned: only the hub's own version).
  try {
    const versions = fs.readdirSync(root).filter((name) => fs.existsSync(path.join(root, name, 'latest.json'))).sort(compareVersions);
    const pick = pinned ? (versions.includes(pinned) ? pinned : null) : versions.at(-1);
    if (pick) ready = { dir: path.join(root, pick), manifest: JSON.parse(fs.readFileSync(path.join(root, pick, 'latest.json'), 'utf8')) };
  } catch { /* nothing yet */ }

  async function fetchLatest() {
    if (!source) return;
    if (pinned && ready?.manifest.version === pinned) return;
    if (pinned && !source.release) throw new Error(`cannot fetch release v${pinned}, the hub's own version`);
    const { tag, manifest } = pinned ? await /** @type {*} */ (source).release(`v${pinned}`) : await source.latest();
    if (!manifest?.version || !Array.isArray(manifest.assets)) throw new Error(`release ${tag} has no usable latest.json`);
    if (pinned && manifest.version !== pinned) throw new Error(`release ${tag} says it is ${manifest.version}, not the hub's ${pinned}`);
    if (!pinned && ready && compareVersions(manifest.version, ready.manifest.version) <= 0) return;
    if (!safeName.test(String(manifest.version))) throw new Error(`release ${tag} has an unsafe version name`);
    const dir = path.join(root, manifest.version);
    const partial = `${dir}.partial`;
    fs.rmSync(partial, { recursive: true, force: true });
    fs.mkdirSync(partial, { recursive: true });
    for (const asset of manifest.assets) {
      if (!safeName.test(asset.name || '')) throw new Error(`release ${tag} lists a file with an unsafe name`);
      await source.download(tag, asset.name, partial);
      const hash = await sha256File(path.join(partial, asset.name));
      if (hash !== asset.sha256) throw new Error(`${asset.name} from release ${tag} does not match its SHA-256 in latest.json`);
    }
    fs.writeFileSync(path.join(partial, 'latest.json'), JSON.stringify(manifest, null, 2));
    fs.rmSync(dir, { recursive: true, force: true });
    await renameWhenFree(partial, dir);
    ready = { dir, manifest };
    log({ type: 'updates', message: `release ${manifest.version} is ready for devices (${manifest.assets.map((/** @type {*} */ a) => a.platform).join(', ')})` });
    // The newest UPDATES_KEEP_VERSIONS stay, and always the one just made ready (pinned, it may be older than ones left from before).
    const versions = fs.readdirSync(root).filter((name) => !name.endsWith('.partial') && name !== manifest.version).sort(compareVersions);
    for (const old of versions.slice(0, Math.max(0, versions.length - (UPDATES_KEEP_VERSIONS - 1)))) fs.rmSync(path.join(root, old), { recursive: true, force: true });
  }

  function summary() {
    return {
      enabled: on,
      repo,
      channel: UPDATES_CHANNEL,
      latest: ready ? {
        version: ready.manifest.version, commit: ready.manifest.commit ?? null, publishedAt: ready.manifest.publishedAt ?? null,
        assets: ready.manifest.assets.map((/** @type {*} */ { platform, name, size, sha256 }) => ({ platform, name, size, sha256 })),
      } : null,
      checking: Boolean(checking),
      checkedAt,
      lastError,
    };
  }

  function check() {
    if (!on) return Promise.resolve(summary());
    if (!checking) {
      checking = fetchLatest()
        .then(() => { lastError = null; })
        .catch((e) => {
          lastError = e.message;
          log({ type: 'updates', level: 'warn', message: `could not fetch the latest release: ${e.message}` });
        })
        .finally(() => { checkedAt = new Date().toISOString(); checking = null; });
    }
    return checking.then(summary);
  }

  /** Whether a device whose minimum is `min` (DEVICES_UPDATES_HOLD_BELOW) is offered nothing now. @param {string|null} min */
  function heldBelow(min) {
    return Boolean(min) && (!ready || compareVersions(ready.manifest.version, /** @type {string} */ (min)) < 0);
  }

  /**
   * The routes under /api/updates. The API mounts them behind its own token check (need('any'); /check need('hub')).
   * holdBelow(res) is the oldest version the asking device may be offered (DEVICES_UPDATES_HOLD_BELOW),
   * or null: while the newest release is older, it is offered none and its app stays on the build it has.
   * @param {{any: import('express').RequestHandler, hub: import('express').RequestHandler}} guard
   * @param {(res: import('express').Response) => (string|null)} [holdBelow]
   */
  function router(guard, holdBelow = () => null) {
    const held = (/** @type {import('express').Response} */ res) => heldBelow(holdBelow(res));
    const r = express.Router();
    r.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
    r.get('/', guard.any, (_req, res) => { res.json(held(res) ? { ...summary(), latest: null, held: true } : summary()); });
    r.post('/check', guard.hub, (_req, res) => { void check().then((s) => res.json(s)); });
    r.get('/download/:name', guard.any, (req, res) => {
      const asset = held(res) ? null : ready?.manifest.assets.find((/** @type {*} */ entry) => entry.name === req.params.name);
      if (!ready || !asset) { res.status(NOT_FOUND).json({ error: 'no such file in the latest release' }); return; }
      res.set('x-sha256', asset.sha256);
      res.sendFile(path.join(ready.dir, asset.name));
    });
    return r;
  }

  return {
    router, check, summary, heldBelow,
    start() {
      if (!on) return;
      void check();
      timer = setInterval(() => void check(), UPDATES_CHECK_MINUTES * MINUTE);
      timer.unref?.();
    },
    stop() { if (timer) clearInterval(timer); timer = null; },
  };
}

/** @typedef {ReturnType<typeof createReleases>} Releases */
