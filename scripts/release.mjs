// npm run release - builds a release for devices on the hub and the Mac, with no GitHub Actions.
//
// Devices never talk to GitHub: they install what the hub serves from <data>/updates/<version>/
// (app/releases.js), and only the hub's own version (UPDATES_DEVICES_MATCH_HUB). So a release is:
//   1. a version: the commit's release tag, or one past the highest v<major.minor>.N tag;
//   2. the Windows zip (scripts/release-build-win.mjs: a clean copy of the commit, its own node_modules
//      kept between runs, smoke-started like npm run update does), built on the Windows machine
//      <data>/release-builders.json names, or here when it names none or names this PC;
//      and at the same time the Mac zip, built on the Mac the same way (scripts/release-build-mac.sh).
//      How a builder is reached comes from its machines.json line (buildRoute): a machine reached through
//      its paired app (transport 'device') builds over the device link, which lives in the running hub:
//      this script leaves a request in <data>/release-builds/ and starts the hub's exe with
//      --release-build <request> (as npm run update signals it); the hub sends the commit to the app in
//      pieces, the app runs the build script itself, and the hub copies the zip back, writing the build's
//      log and a result next to the request, which this script follows (src/machines/releaseBuild.js,
//      src/devices/releaseHost.js). A machine reached over SSH gets the commit on ssh's stdin and the zip
//      back with a second ssh. Both builds run in the background at low priority. A named builder that
//      fails stops the release; nothing falls back to building here. release-builders.json:
//      {"win32-x64": "<machine id>", "darwin-arm64": "<machine id>"} (ids from machines.json; either may
//      be left out);
//   3. latest.json (scripts/release-manifest.mjs), the tag v<version> pushed to GitHub, the folder
//      moved into the hub's updates folder (staged), the oldest beyond UPDATES_KEEP_VERSIONS removed;
//   4. a copy on GitHub Releases (gh release create; no Actions minutes), only an archive and a
//      fallback (a hub without the staged folder fetches it from there).
// Then `npm run update` stamps the hub with that version (git describe) and, once it restarts, the
// hub offers it to devices at once; they install it at their next check.
//
// It does nothing when nothing that goes into the app (SHIPPABLE_PATHS) changed since the last
// release, and on a commit that already has one it only builds what is not staged yet (a Mac that
// was asleep), so running it on every deploy costs nothing.
//
//   npm run release                    release HEAD (it must be on origin/main)
//   npm run release -- --dry-run       build both zips and latest.json in the work folder only:
//                                      no tag, no staging, no upload
//   npm run release -- --no-upload     no GitHub copy
//   npm run release -- --no-mac        Windows only (the Mac is down); a later run adds the Mac
//   npm run release -- --mac <id>      the Mac to build on (machines.json id; default release-builders.json's, else the first Mac reached over SSH or through its app)
//   npm run release -- --win <id>      the Windows machine to build on (default release-builders.json's, else this PC)
//   npm run release -- --win-here      build Windows on this PC this run only (release-builders.json left as it is)
//   npm run release -- --force         a new version even when nothing shippable changed
//   npm run release -- --ref <commit>  another commit than HEAD
//   npm run release -- --plan          only say what it would do (version, what it would build), then stop
import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { DATA_FOLDER_NAME } from "../src/constants/data.js";
import { UPDATES_KEEP_VERSIONS, UPDATES_REPO } from "../src/constants/app.js";
import { BUILDERS_FILE, PLATFORMS, SHIPPABLE_PATHS, buildRoute, highestTagVersion, isDevice, macBuilder, missingPlatforms, nextVersion, planRelease, prefixLine, pruneList, releaseBuilders, sshFor, summaryLine, tagVersion, winBuildCommand, winZipCommand, zipName } from "./release-lib.mjs";
import { sha256File, writeManifest } from "./release-manifest.mjs";
import { releaseRequestsFolder, releaseWorkFolder } from "../src/machines/releaseBuild.js";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const option = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback; };
const DRY = flag("--dry-run");
const UPLOAD = !flag("--no-upload") && !DRY;
const WANT = PLATFORMS.filter((p) => !(flag("--no-mac") && p.startsWith("darwin")) && !(flag("--no-win") && p.startsWith("win32")));
const FORCE = flag("--force");
const EXE_NAME = "Roblox Agent Gateway.exe";
const DATA_DIR = path.join(process.env.APPDATA || os.homedir(), DATA_FOLDER_NAME);
const UPDATES_DIR = path.join(DATA_DIR, "updates");
const WORK = releaseWorkFolder(); // %LOCALAPPDATA%\rag-release: the hub takes build requests only for files in it
const REQUESTS = releaseRequestsFolder(DATA_DIR);
const MAC_CACHE = "$HOME/Library/Caches/rag-release";
const TAR = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe"); // bsdtar: Git Bash's GNU tar reads "C:" as a host
/** machines.json's machines (how to reach each builder). */
const machines = () => JSON.parse(fs.readFileSync(path.join(DATA_DIR, "machines.json"), "utf8")).machines ?? [];
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };
const started = Date.now();
const since =() => `${Math.round((Date.now() - started) / 1000)} s`;
const say = (m) => console.log(`[release] ${m}`);
const die = (m) => { console.error(`[release] ${m}`); process.exit(1); };
/** Which machine builds each platform: --win / --mac (or --win-here), else <data>/release-builders.json, else this PC / the first Mac. */
const BUILDERS = (() => {
  try { return releaseBuilders({ win: option("--win", null), mac: option("--mac", null), winHere: flag("--win-here") }, readJson(path.join(DATA_DIR, BUILDERS_FILE))); }
  catch (error) { return die(error.message); }
})();
if (flag("--win-here")) say(`--win-here: Windows builds on this PC for this run only; ${BUILDERS_FILE} is left as it is`);

if (process.platform !== "win32") die("npm run release runs on the hub (Windows): it tags, stages and archives there, and builds through the hub's device link or over SSH.");

/** A shell spawned by an agent host carries ELECTRON_RUN_AS_NODE=1, which breaks electron-builder's Electron. */
function cleanEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  for (const key of ["ELECTRON_RUN_AS_NODE", "ELECTRON_NO_ATTACH_CONSOLE", "NODE_OPTIONS"]) if (!(key in extra)) delete env[key];
  return env;
}
const git = (...args) => spawnSync("git", args, { cwd: ROOT, encoding: "utf8", windowsHide: true });
const gitOk = (...args) => { const r = git(...args); if (r.status !== 0) die(`git ${args.join(" ")} failed: ${r.stderr.trim()}`); return r.stdout.trim(); };

/** Runs a command to completion with its output shown, prefixed. @returns {Promise<string>} its stdout */
function run(command, args, { cwd, prefix, env = cleanEnv(), shell = false, input = null } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env, shell, windowsHide: true, stdio: [input ? "pipe" : "ignore", "pipe", "pipe"] });
    let out = "";
    const show = (chunk) => { for (const line of String(chunk).split(/\r?\n/)) if (line.trim()) console.log(prefix ? `${prefix} ${line}` : line); };
    child.stdout.on("data", (c) => { out += c; show(c); });
    child.stderr.on("data", show);
    if (input) input(child.stdin);
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(out) : reject(Object.assign(new Error(`${path.basename(command)} exited ${code}`), { exitCode: code }))));
  });
}

// ------------------------------------------------------------------ the version

const lock = path.join(WORK, "lock");
fs.mkdirSync(WORK, { recursive: true });
try { fs.writeFileSync(lock, String(process.pid), { flag: "wx" }); }
catch {
  const pid = Number(fs.readFileSync(lock, "utf8"));
  let alive = false;
  try { process.kill(pid, 0); alive = true; } catch {}
  // A lock older than an hour is stale even when its pid is alive again (Windows reuses pids); a release takes about a minute.
  const stale = Date.now() - fs.statSync(lock).mtimeMs > 3_600_000;
  if (alive && !stale) die(`another release is running (pid ${pid}).`);
  fs.writeFileSync(lock, String(process.pid));
}
process.on("exit", () => { try { if (fs.readFileSync(lock, "utf8") === String(process.pid)) fs.rmSync(lock); } catch {} });

spawnSync("git", ["fetch", "--quiet", "--tags", "origin"], { cwd: ROOT, windowsHide: true, timeout: 30_000 });
const sha = gitOk("rev-parse", `${option("--ref", "HEAD")}^{commit}`);
if (!flag("--allow-unpushed") && git("merge-base", "--is-ancestor", sha, "origin/main").status !== 0) {
  die(`${sha.slice(0, 7)} is not on origin/main. Push it first (or --allow-unpushed).`);
}
const base = JSON.parse(gitOk("show", `${sha}:package.json`)).version.split(".").slice(0, 2).join(".");
const headVersion = highestTagVersion(gitOk("tag", "--points-at", sha).split(/\s+/).filter(Boolean));
const lastTag = git("describe", "--tags", "--abbrev=0", "--match", "v[0-9]*.[0-9]*.[0-9]*", sha).stdout.trim();
const lastVersion = tagVersion(lastTag);
const shippableChanged = lastVersion ? git("diff", "--quiet", lastTag, sha, "--", ...SHIPPABLE_PATHS).status !== 0 : true;
const remoteTags = () => {
  const r = spawnSync("git", ["ls-remote", "--tags", "--refs", "origin", `v${base}.*`], { cwd: ROOT, encoding: "utf8", windowsHide: true, timeout: 30_000 });
  if (r.status !== 0) die(`could not list GitHub's tags (${r.stderr.trim()}); a new version must not collide with one.`);
  return r.stdout.split(/\r?\n/).map((line) => line.split("refs/tags/")[1]).filter(Boolean);
};
const plan = planRelease({ headVersion, lastVersion, shippableChanged, force: FORCE, next: () => nextVersion([...gitOk("tag", "--list", `v${base}.*`).split(/\s+/), ...remoteTags()], base) });
if (plan.action === "skip") {
  say(`${sha.slice(0, 7)} ships the same app files as ${lastTag}; nothing to build (--force makes a new version anyway).`);
  say(summaryLine({ action: "skip", version: plan.version, staged: null, uploaded: null, seconds: Math.round((Date.now() - started) / 1000) }));
  process.exit(0);
}
const V = plan.version;
const staged = path.join(UPDATES_DIR, V);
let stagedManifest = null;
try { stagedManifest = JSON.parse(fs.readFileSync(path.join(staged, "latest.json"), "utf8")); } catch {}
const todo = DRY ? WANT : missingPlatforms(WANT, stagedManifest);
say(`${plan.action === "new" ? "new version" : "this commit's version"} ${V} for ${sha.slice(0, 7)}${todo.length ? `; building ${todo.join(" + ")}` : "; already staged"}`);
// The tag decides, not latest.json's commit: after a history rewrite (2026-12-07) the tag moved to the new commit
// while the staged and archived latest.json still name the old one, the same files.
if (stagedManifest?.commit && stagedManifest.commit !== sha) say(`(its latest.json names ${String(stagedManifest.commit).slice(0, 7)}, the commit it was built from before the history was rewritten)`);
if (flag("--plan")) process.exit(0);

// ------------------------------------------------------------------ the builds

const OUT = path.join(WORK, "out", V);
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
// What is already staged (a run that built only Windows while the Mac slept) goes into the new manifest too.
for (const asset of stagedManifest?.assets ?? []) {
  if (!todo.includes(asset.platform) && fs.existsSync(path.join(staged, asset.name))) fs.copyFileSync(path.join(staged, asset.name), path.join(OUT, asset.name));
}

/** The commit as a tar file (git archive), for a clean copy. */
function archive() {
  const tar = path.join(WORK, `src-${sha.slice(0, 12)}.tar`);
  if (!fs.existsSync(tar)) execFileSync("git", ["-C", ROOT, "archive", "--format=tar", "-o", tar, sha], { windowsHide: true });
  return tar;
}

/**
 * The commit as a tar file for the Windows build, with what the builder cannot get from git: the hub's own rojo.exe
 * (bin/rojo/, the rojo-multiplex build npm run prepare:rojo makes) and its rules.json (.release/, for the smoke start).
 */
function winArchive() {
  const tar = path.join(WORK, `src-win-${sha.slice(0, 12)}.tar`);
  if (fs.existsSync(tar)) return tar;
  const extras = [];
  const ownRojo = path.join(ROOT, "bin", "rojo", "rojo.exe");
  if (fs.existsSync(ownRojo)) extras.push("--prefix=bin/rojo/", `--add-file=${ownRojo}`);
  const rules = path.join(DATA_DIR, "rules.json");
  if (fs.existsSync(rules)) extras.push("--prefix=.release/", `--add-file=${rules}`);
  execFileSync("git", ["-C", ROOT, "archive", "--format=tar", "-o", tar, ...extras, ...(extras.length ? ["--prefix="] : []), sha], { windowsHide: true });
  return tar;
}

/** The zip and its sha256 a build printed (RELEASE_ZIP / RELEASE_SHA256). @param {string} out */
function builtZip(out) {
  const file = /RELEASE_ZIP:(.+)/.exec(out)?.[1]?.trim();
  const hash = /RELEASE_SHA256:([0-9a-f]{64})/.exec(out)?.[1];
  if (!file || !hash) throw new Error("the build printed no zip");
  return { file, hash };
}

/** The running hub app's exe, as npm run update finds it (wherever it was built), or null when the hub is not running. */
function hubExe() {
  if (!hubRunning()) return null;
  const out = spawnSync("powershell.exe", ["-NoProfile", "-Command", `(Get-Process -Name '${path.parse(EXE_NAME).name}' -ErrorAction SilentlyContinue | Where-Object Path | Select-Object -First 1).Path`], { encoding: "utf8", windowsHide: true }).stdout?.trim();
  if (out && fs.existsSync(out)) return out;
  const live = path.join(ROOT, "dist", "win-unpacked", EXE_NAME);
  return fs.existsSync(live) ? live : null;
}
function hubRunning() {
  try {
    const out = execFileSync("tasklist", ["/FI", `IMAGENAME eq ${EXE_NAME}`, "/FO", "CSV", "/NH"], { encoding: "utf8", windowsHide: true });
    return out.split(/\r?\n/).some((line) => line.includes(EXE_NAME));
  } catch { return false; }
}

/** Whether the hub at `exe` takes --release-build (its app.asar has src/machines/releaseBuild.js); an older one would only open its window. */
async function hubTakesReleaseBuilds(exe) {
  try {
    const asar = await import("@electron/asar");
    const list = (asar.listPackage ?? asar.default.listPackage)(path.join(path.dirname(exe), "resources", "app.asar"), { isPack: false });
    return list.some((f) => f.replace(/\\/g, "/") === "/src/machines/releaseBuild.js");
  } catch { return true; } // no app.asar to read (a dev run): it is this checkout's own code
}

/**
 * A build on a machine reached through its paired app: the running hub holds the device link, so this leaves it a request
 * in <data>/release-builds/ and starts its exe with --release-build (src/machines/releaseBuild.js does the build), then
 * prints the build's log as the hub writes it until the result is there, and checks the zip's SHA-256 like any build.
 * A hub that is not running, or too old to take the request, counts like an unreachable builder (unreachable: a Mac then
 * waits for the next run, as one asleep does).
 * @param {string} platform @param {{id: string}} machine @param {string} tar @param {string} zip @param {string} p
 */
async function buildThroughHub(platform, machine, tar, zip, p) {
  const exe = hubExe();
  if (!exe) throw Object.assign(new Error(`the hub app is not running on this PC, and '${machine.id}' builds through it (its app's device link). Start the hub, then run npm run release again`), { unreachable: true });
  if (!(await hubTakesReleaseBuilds(exe))) throw Object.assign(new Error(`the running hub (${exe}) is too old to build through a machine's app. Run npm run update, then npm run release again`), { unreachable: true });
  fs.mkdirSync(REQUESTS, { recursive: true });
  const name = `${V}-${platform}`;
  const result = path.join(REQUESTS, `${name}.json`);
  const log = path.join(REQUESTS, `${name}.log`);
  const request = path.join(REQUESTS, `${name}.request.json`);
  for (const f of [result, log]) fs.rmSync(f, { force: true });
  fs.writeFileSync(request, JSON.stringify({ version: V, sha, platform, machine: machine.id, tar, zip, result }));
  console.log(`${p} building on '${machine.id}' through its app (the hub's device link)`);
  spawn(exe, ["--release-build", request], { detached: true, stdio: "ignore", windowsHide: true, env: cleanEnv() }).unref();
  // The hub appends the build's log as it comes; it writes the result (whole, by a rename) once it is over.
  let offset = 0;
  let rest = "";
  const drain = (last = false) => {
    let fd;
    try { fd = fs.openSync(log, "r"); } catch { return; }
    try {
      const size = fs.fstatSync(fd).size;
      if (size > offset) {
        const buf = Buffer.alloc(size - offset);
        fs.readSync(fd, buf, 0, buf.length, offset);
        offset = size;
        const lines = (rest + buf.toString("utf8")).split(/\r?\n/);
        rest = lines.pop() ?? "";
        for (const line of lines) if (line.trim()) console.log(prefixLine(p, line));
      }
      if (last && rest.trim()) { console.log(prefixLine(p, rest)); rest = ""; }
    } finally { fs.closeSync(fd); }
  };
  for (let polls = 1; ; polls++) {
    drain();
    if (fs.existsSync(result)) break;
    // Every 5 s: a hub that stopped meanwhile writes no result.
    if (polls % 10 === 0 && !hubRunning() && !fs.existsSync(result)) { drain(true); throw new Error(`the hub app stopped during the build on '${machine.id}'; nothing came back`); }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  drain(true);
  const r = readJson(result);
  if (!r?.ok) throw Object.assign(new Error(r?.error ?? "the hub wrote no result"), { unreachable: r?.unreachable === true });
  if ((await sha256File(zip)) !== r.sha256) throw new Error(`the zip from '${machine.id}' changed on the way here (SHA-256 differs)`);
}

/**
 * Windows: scripts/release-build-win.mjs on the machine release-builders.json (or --win) names, through its app or over
 * SSH (buildRoute), or here when none is named or the named one is this PC (isThisPC). A named builder that cannot build
 * stops the release: it never falls back to this PC.
 */
async function buildWindows() {
  const p = "[win]";
  const t0 = Date.now();
  const zip = path.join(OUT, zipName(V, "win32-x64"));
  const tar = winArchive();
  const id = BUILDERS["win32-x64"];
  const machine = id ? machines().find((m) => m.id === id) : null;
  if (id && !machine) throw new Error(`the Windows builder '${id}' is not in machines.json (${BUILDERS_FILE} or --win names it)`);
  const route = buildRoute(machine);
  if (id && route === "here") console.log(`${p} '${id}' is this PC: building here`);
  if (route === "link") await buildThroughHub("win32-x64", machine, tar, zip, p);
  else if (route === "ssh") {
    const ssh = sshFor(machine);
    console.log(`${p} building on '${id}' over SSH`);
    const out = await run(ssh.command, [...ssh.args, winBuildCommand(V, sha)], { prefix: "", input: (stdin) => fs.createReadStream(tar).pipe(stdin) })
      .catch((error) => { throw error.exitCode === 255 ? new Error(`cannot reach the Windows builder '${id}' over SSH`) : error; });
    const { hash } = builtZip(out);
    const copy = spawn(ssh.command, [...ssh.args, winZipCommand(V)], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    copy.stderr.on("data", (c) => console.log(`${p} ${String(c).trim()}`));
    const exited = new Promise((resolve, reject) => { copy.on("error", reject); copy.on("close", resolve); });
    const [, code] = await Promise.all([pipeline(copy.stdout, fs.createWriteStream(zip)), exited]);
    if (code !== 0) throw new Error(`copying the zip from '${id}' failed (exit ${code})`);
    if ((await sha256File(zip)) !== hash) throw new Error(`the zip from '${id}' changed on the way here (SHA-256 differs)`);
  } else {
    // This PC: the same script in WORK/win (src/ keeps its node_modules between runs).
    const cache = path.join(WORK, "win");
    const incoming = path.join(cache, "incoming");
    fs.rmSync(incoming, { recursive: true, force: true });
    fs.mkdirSync(incoming, { recursive: true });
    execFileSync(TAR, ["-xf", tar, "-C", incoming], { windowsHide: true });
    const out = await run(process.execPath, [path.join(incoming, "scripts", "release-build-win.mjs"), V, sha], { cwd: incoming, prefix: "" });
    const { file, hash } = builtZip(out);
    fs.copyFileSync(file, zip);
    if ((await sha256File(zip)) !== hash) throw new Error("the zip changed while copying it (SHA-256 differs)");
  }
  console.log(`${p} ${path.basename(zip)} ${Math.round(fs.statSync(zip).size / 1e6)} MB in ${Math.round((Date.now() - t0) / 1000)} s`);
}

/**
 * The Mac: through its app (the hub's device link, buildThroughHub) or over the gateway's own SSH link (the commit streamed
 * in, built there, the zip streamed back), by its machines.json line.
 */
async function buildMac() {
  const p = "[mac]";
  const t0 = Date.now();
  const MAC_ID = BUILDERS["darwin-arm64"];
  const mac = macBuilder(machines(), MAC_ID);
  if (!mac) throw new Error(MAC_ID ? `no machine '${MAC_ID}' in machines.json` : `no Mac reached over SSH or through its app in machines.json (name one with --mac <id> or in ${BUILDERS_FILE}, or use --no-mac)`);
  const zip = path.join(OUT, zipName(V, "darwin-arm64"));
  if (isDevice(mac)) {
    await buildThroughHub("darwin-arm64", mac, archive(), zip, p);
    console.log(`${p} ${path.basename(zip)} ${Math.round(fs.statSync(zip).size / 1e6)} MB in ${Math.round((Date.now() - t0) / 1000)} s`);
    return;
  }
  const ssh = sshFor(mac);
  const remote = [
    "set -e",
    `C="${MAC_CACHE}"`,
    'mkdir -p "$C/src"',
    'cd "$C/src"',
    "find . -mindepth 1 -maxdepth 1 ! -name node_modules -exec rm -rf {} +",
    "tar -xf -",
    `exec sh scripts/release-build-mac.sh ${V} ${sha} "$C"`,
  ].join("; ");
  const tar = archive();
  // ssh itself exits 255 when it cannot reach the Mac (asleep, off the tailnet); the build never exits 255.
  const out = await run(ssh.command, [...ssh.args, remote], { prefix: p, input: (stdin) => fs.createReadStream(tar).pipe(stdin) })
    .catch((error) => { throw error.exitCode === 255 ? Object.assign(new Error(`cannot reach the Mac '${mac.id}' over SSH`), { unreachable: true }) : error; });
  const remoteZip = /RELEASE_ZIP:(.+)/.exec(out)?.[1]?.trim();
  const remoteHash = /RELEASE_SHA256:([0-9a-f]{64})/.exec(out)?.[1];
  if (!remoteZip || !remoteHash) throw new Error("the Mac build printed no zip");
  const copy = spawn(ssh.command, [...ssh.args, `cat '${remoteZip.replace(/'/g, "")}'`], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  copy.stderr.on("data", (c) => console.log(`${p} ${String(c).trim()}`));
  const exited = new Promise((resolve, reject) => { copy.on("error", reject); copy.on("close", resolve); });
  // pipeline resolves only once the file has every byte flushed (closing it on the child's exit cut the tail off).
  const [, code] = await Promise.all([pipeline(copy.stdout, fs.createWriteStream(zip)), exited]);
  if (code !== 0) throw new Error(`copying the zip from the Mac failed (exit ${code})`);
  if ((await sha256File(zip)) !== remoteHash) throw new Error("the Mac zip changed on the way here (SHA-256 differs)");
  console.log(`${p} ${path.basename(zip)} ${Math.round(fs.statSync(zip).size / 1e6)} MB in ${Math.round((Date.now() - t0) / 1000)} s`);
}

let manifest = stagedManifest;
if (todo.length) {
  // Last run's requests, logs and results (src/machines/releaseBuild.js) go before this run's builds write theirs.
  fs.rmSync(REQUESTS, { recursive: true, force: true });
  const builds = { "win32-x64": buildWindows, "darwin-arm64": buildMac };
  const results = await Promise.allSettled(todo.map((platform) => builds[platform]()));
  let failed = results.map((r, i) => [todo[i], r]).filter(([, r]) => r.status === "rejected");
  for (const [platform, r] of failed) console.error(`[release] ${platform} failed: ${r.reason?.message ?? r.reason}`);
  for (const t of [`src-${sha.slice(0, 12)}.tar`, `src-win-${sha.slice(0, 12)}.tar`]) fs.rmSync(path.join(WORK, t), { force: true });
  // A Mac that is asleep never holds up a deploy: Windows ships now, a later run on this commit adds the Mac (reuse).
  // A Mac that answers but fails to build stops the release, like any other failure.
  const asleep = failed.filter(([platform, r]) => platform.startsWith("darwin") && r.reason?.unreachable);
  if (asleep.length && asleep.length === failed.length && failed.length < todo.length && !DRY) {
    console.error(`[release] releasing without the Mac app; run npm run release again on this commit once the Mac is back (the Mac stays on its version until then)`);
    failed = [];
  }
  if (failed.length) die(`not released: ${failed.map(([p]) => p).join(", ")} did not build (${since()}). Nothing was tagged, staged or uploaded.`);
  manifest = await writeManifest(OUT, V, sha);
  say(`latest.json: ${manifest.assets.map((a) => `${a.platform} ${Math.round(a.size / 1e6)} MB`).join(", ")} (${since()})`);
  if (DRY) { say(`--dry-run: left in ${OUT}; no tag, no staging, no upload`); process.exit(0); }
} else {
  fs.rmSync(OUT, { recursive: true, force: true });
}

// ------------------------------------------------------------------ tag, stage, archive

/** Windows refuses to rename a folder while something holds a file in it (antivirus, a device downloading). */
async function renameWhenFree(from, to) {
  for (let attempt = 1; ; attempt++) {
    try { fs.renameSync(from, to); return; } catch (error) {
      if (error.code === "EXDEV") { fs.cpSync(from, to, { recursive: true }); fs.rmSync(from, { recursive: true, force: true }); return; } // another drive
      if (attempt >= 40 || !["EPERM", "EACCES", "EBUSY"].includes(error.code)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
}

/** The version the live hub build (dist/win-unpacked) says it is: what devices are offered until the next deploy, never pruned. */
async function liveHubVersion() {
  try {
    const asar = await import("@electron/asar");
    const extract = asar.extractFile ?? asar.default.extractFile;
    return JSON.parse(String(extract(path.join(ROOT, "dist", "win-unpacked", "resources", "app.asar"), "package.json"))).version;
  } catch { return null; }
}

const tag = `v${V}`;
if (!headVersion) {
  gitOk("tag", tag, sha);
  const push = git("push", "--quiet", "origin", `refs/tags/${tag}`);
  if (push.status !== 0) { git("tag", "-d", tag); die(`could not push ${tag} (${push.stderr.trim()}); nothing was staged. Run it again.`); }
  say(`tagged ${tag} on ${sha.slice(0, 7)} and pushed it`);
}

if (todo.length) {
  fs.mkdirSync(UPDATES_DIR, { recursive: true });
  const partial = `${staged}.partial`;
  fs.rmSync(partial, { recursive: true, force: true });
  await renameWhenFree(OUT, partial);
  if (fs.existsSync(staged)) await renameWhenFree(staged, `${staged}.old`);
  await renameWhenFree(partial, staged);
  fs.rmSync(`${staged}.old`, { recursive: true, force: true });
  say(`staged in ${staged}: the hub offers it to devices once it runs ${V} (npm run update stamps that from ${tag})`);
  for (const old of pruneList(fs.readdirSync(UPDATES_DIR), UPDATES_KEEP_VERSIONS, [V, await liveHubVersion()])) {
    fs.rmSync(path.join(UPDATES_DIR, old), { recursive: true, force: true });
    say(`removed the staged ${old}`);
  }
} else {
  say(`already staged in ${staged}`);
}

let uploaded = null;
const onGitHub = () => spawnSync("gh", ["release", "view", tag, "-R", UPDATES_REPO, "--json", "tagName"], { encoding: "utf8", windowsHide: true, timeout: 30_000 }).status === 0;
if (UPLOAD && !todo.length && onGitHub()) { say(`${tag} is already on GitHub`); uploaded = true; }
else if (UPLOAD) {
  const files = [...manifest.assets.map((a) => path.join(staged, a.name)), path.join(staged, "latest.json")];
  const notes = path.join(WORK, "notes.txt");
  fs.writeFileSync(notes, gitOk("log", "-1", "--format=%s", sha));
  const exists = onGitHub();
  const args = exists
    ? ["release", "upload", tag, ...files, "-R", UPDATES_REPO, "--clobber"]
    : ["release", "create", tag, ...files, "-R", UPDATES_REPO, "--title", `RAG ${V}`, "--notes-file", notes, "--verify-tag"];
  say(`archiving on GitHub Releases (${exists ? "adding to" : "creating"} ${tag})...`);
  try { await run("gh", args, { prefix: "[gh]" }); uploaded = true; }
  catch (error) { uploaded = false; console.error(`[release] the GitHub copy failed (${error.message}); devices do not need it, the hub serves the staged files. Run it again to retry.`); }
  fs.rmSync(notes, { force: true });
}
say(summaryLine({ action: plan.action, version: V, staged, uploaded, seconds: Math.round((Date.now() - started) / 1000) }));
