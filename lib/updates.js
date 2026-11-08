// App updates for devices. Every push to main builds a GitHub release
// (.github/workflows/release.yml): the app for each platform as a zip, and
// latest.json with each file's size and SHA-256. The repository is private,
// so devices never talk to GitHub: the hub fetches the newest release with
// this PC's `gh` login, checks the hashes, keeps the files in
// <data>/updates/<version>/ and serves them to paired devices over the
// device port (/api/updates). The app on a device downloads its platform's
// zip from there, checks the hash again and replaces itself
// (electron/updater.cjs).
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import express from "express";

export const DEFAULT_UPDATES_CONFIG = {
  repo: "CountMyBands/roblox-agent-gateway",
  checkMinutes: 10,
  keepVersions: 2,
};

// 1.2.10 > 1.2.9; anything that is not x.y.z sorts as 0.0.0.
export function compareVersions(a, b) {
  const parts = (value) => (/^v?(\d+)\.(\d+)\.(\d+)/.exec(String(value || "")) || [0, 0, 0, 0]).slice(1).map(Number);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1;
  return 0;
}

// The release asset for a platform ("darwin-arm64", "win32-x64") in a manifest.
export function assetFor(manifest, platform) {
  return (manifest?.assets || []).find((asset) => asset.platform === platform) || null;
}

export function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    fs.createReadStream(file).on("error", reject).on("data", (chunk) => hash.update(chunk)).on("end", () => resolve(hash.digest("hex")));
  });
}

function ghBinary() {
  const candidates = process.platform === "win32"
    ? [path.join(process.env.ProgramFiles || "C:\\Program Files", "GitHub CLI", "gh.exe")]
    : ["/opt/homebrew/bin/gh", "/usr/local/bin/gh", "/usr/bin/gh"];
  return candidates.find((file) => fs.existsSync(file)) || "gh";
}
const runGh = (args) => new Promise((resolve, reject) => {
  execFile(ghBinary(), args, { windowsHide: true, timeout: 10 * 60 * 1000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
    if (error) reject(new Error(String(stderr || error.message).trim().split(/\r?\n/).slice(-2).join(" ")));
    else resolve(String(stdout));
  });
});

// The default GitHub access: the newest release's tag and manifest, and a
// way to download its files.
export function ghReleases(repo) {
  return {
    async latest() {
      const tag = (await runGh(["release", "view", "-R", repo, "--json", "tagName", "--jq", ".tagName"])).trim();
      const dir = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TEMP || process.env.TMPDIR || "/tmp"), "rag-release-"));
      try {
        await runGh(["release", "download", tag, "-R", repo, "-p", "latest.json", "-D", dir, "--clobber"]);
        return { tag, manifest: JSON.parse(fs.readFileSync(path.join(dir, "latest.json"), "utf8")) };
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
    download: (tag, name, dir) => runGh(["release", "download", tag, "-R", repo, "-p", name, "-D", dir, "--clobber"]),
  };
}

// Windows refuses to rename a folder while something still holds a file in
// it open, as antivirus does for a moment after a download is written.
export async function renameWhenFree(from, to, { tries = 20, delayMs = 250 } = {}) {
  for (let attempt = 1; ; attempt++) {
    try { fs.renameSync(from, to); return; }
    catch (error) {
      if (attempt >= tries || !["EPERM", "EACCES", "EBUSY"].includes(error.code)) throw error;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

// options: dataRoot, config (DEFAULT_UPDATES_CONFIG overrides), log,
// releases (ghReleases-like, for tests), enabled (false in throwaway hubs).
export function createUpdates({ dataRoot, config = {}, log = () => {}, releases = null, enabled = true } = {}) {
  const settings = { ...DEFAULT_UPDATES_CONFIG, ...config };
  const source = releases || ghReleases(settings.repo);
  const root = path.join(dataRoot, "updates");
  // The newest release that is fully downloaded and checked.
  let ready = null;
  let checking = null;
  let checkedAt = null;
  let lastError = null;
  let timer = null;

  // Pick up what an earlier run already downloaded.
  try {
    const versions = fs.readdirSync(root).filter((name) => fs.existsSync(path.join(root, name, "latest.json")));
    versions.sort(compareVersions);
    const newest = versions.at(-1);
    if (newest) ready = { dir: path.join(root, newest), manifest: JSON.parse(fs.readFileSync(path.join(root, newest, "latest.json"), "utf8")) };
  } catch {}

  async function fetchLatest() {
    const { tag, manifest } = await source.latest();
    if (!manifest?.version || !Array.isArray(manifest.assets)) throw new Error(`release ${tag} has no usable latest.json`);
    if (ready && compareVersions(manifest.version, ready.manifest.version) <= 0) return { changed: false };
    const dir = path.join(root, manifest.version);
    const partial = `${dir}.partial`;
    fs.rmSync(partial, { recursive: true, force: true });
    fs.mkdirSync(partial, { recursive: true });
    for (const asset of manifest.assets) {
      if (!/^[A-Za-z0-9._-]+$/.test(asset.name || "")) throw new Error(`release ${tag} lists a file with an unsafe name`);
      await source.download(tag, asset.name, partial);
      const file = path.join(partial, asset.name);
      const hash = await sha256File(file);
      if (hash !== asset.sha256) throw new Error(`${asset.name} from release ${tag} does not match its SHA-256 in latest.json`);
    }
    fs.writeFileSync(path.join(partial, "latest.json"), JSON.stringify(manifest, null, 2));
    fs.rmSync(dir, { recursive: true, force: true });
    await renameWhenFree(partial, dir);
    ready = { dir, manifest };
    log({ type: "updates", message: `release ${manifest.version} is ready for devices (${manifest.assets.map((asset) => asset.platform).join(", ")})` });
    // Keep the newest few.
    const versions = fs.readdirSync(root).filter((name) => !name.endsWith(".partial")).sort(compareVersions);
    for (const old of versions.slice(0, Math.max(0, versions.length - settings.keepVersions))) fs.rmSync(path.join(root, old), { recursive: true, force: true });
    return { changed: true };
  }

  function check() {
    if (!enabled) return Promise.resolve(summary());
    if (!checking) {
      checking = fetchLatest()
        .then(() => { lastError = null; })
        .catch((e) => {
          lastError = e.message;
          log({ type: "updates", level: "warn", message: `could not fetch the latest release: ${e.message}` });
        })
        .finally(() => { checkedAt = new Date().toISOString(); checking = null; });
    }
    return checking.then(summary);
  }

  function summary() {
    return {
      enabled,
      repo: settings.repo,
      latest: ready ? { version: ready.manifest.version, commit: ready.manifest.commit || null, publishedAt: ready.manifest.publishedAt || null, assets: ready.manifest.assets.map(({ platform, name, size, sha256 }) => ({ platform, name, size, sha256 })) } : null,
      checking: Boolean(checking),
      checkedAt,
      lastError,
    };
  }

  const router = express.Router();
  router.use((req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
  router.get("/", (req, res) => res.json(summary()));
  router.post("/check", async (req, res) => res.json(await check()));
  router.get("/download/:name", (req, res) => {
    const asset = ready?.manifest.assets.find((entry) => entry.name === req.params.name);
    if (!asset) return res.status(404).json({ error: "no such file in the latest release" });
    res.set("x-sha256", asset.sha256);
    res.sendFile(path.join(ready.dir, asset.name));
  });

  function start() {
    if (!enabled) return;
    void check();
    timer = setInterval(() => void check(), settings.checkMinutes * 60 * 1000);
    timer.unref?.();
  }
  function shutdown() { clearInterval(timer); }

  return { router, start, shutdown, check, summary, settings };
}
