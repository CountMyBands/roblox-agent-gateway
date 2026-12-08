// npm run release - builds a release for devices on the hub and the Mac, with no GitHub Actions.
//
// Devices never talk to GitHub: they install what the hub serves from <data>/updates/<version>/
// (app/releases.js), and only the hub's own version (UPDATES_DEVICES_MATCH_HUB). So a release is:
//   1. a version: the commit's release tag, or one past the highest v<major.minor>.N tag;
//   2. the Windows zip, packed here from a clean copy of the commit (its own node_modules, kept
//      between runs) and smoke-started like npm run update does, and at the same time the Mac zip,
//      built on the Mac over the gateway's SSH link (scripts/release-build-mac.sh: background, nice);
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
//   npm run release -- --mac <id>      the Mac to build on (machines.json id; default the first Mac reached over SSH)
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
import { PLATFORMS, SHIPPABLE_PATHS, highestTagVersion, macBuilder, missingPlatforms, nextVersion, planRelease, pruneList, sshFor, summaryLine, tagVersion, zipName } from "./release-lib.mjs";
import { sha256File, writeManifest } from "./release-manifest.mjs";
import { fetchRojo } from "./fetch-rojo.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const option = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback; };
const DRY = flag("--dry-run");
const UPLOAD = !flag("--no-upload") && !DRY;
const MAC_ID = option("--mac", null);
const WANT = PLATFORMS.filter((p) => !(flag("--no-mac") && p.startsWith("darwin")) && !(flag("--no-win") && p.startsWith("win32")));
const FORCE = flag("--force");
const EXE_NAME = "Roblox Agent Gateway.exe";
const DATA_DIR = path.join(process.env.APPDATA || os.homedir(), DATA_FOLDER_NAME);
const UPDATES_DIR = path.join(DATA_DIR, "updates");
const WORK = path.join(process.env.LOCALAPPDATA || os.tmpdir(), "rag-release");
const MAC_CACHE = "$HOME/Library/Caches/rag-release";
const TAR = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe"); // bsdtar: Git Bash's GNU tar reads "C:" as a host
const started = Date.now();
const since = () => `${Math.round((Date.now() - started) / 1000)} s`;
const say = (m) => console.log(`[release] ${m}`);
const die = (m) => { console.error(`[release] ${m}`); process.exit(1); };

if (process.platform !== "win32") die("npm run release runs on the hub (Windows): it packs the Windows app there and the Mac app over SSH.");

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
    const show = (chunk) => { for (const line of String(chunk).split(/\r?\n/)) if (line.trim()) console.log(`${prefix} ${line}`); };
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
 * The production modules (package.json's dependencies and theirs) that the packed app.asar lacks
 * (npm run update checks the same; 2026-12-06 a pack held 22 of 98).
 * @param {string} asarFile @param {string} src
 */
async function missingPackedModules(asarFile, src) {
  const asar = await import("@electron/asar");
  const listed = new Set((asar.listPackage ?? asar.default.listPackage)(asarFile, { isPack: false }).map((p) => p.replace(/\\/g, "/")));
  const read = (name) => { try { return JSON.parse(fs.readFileSync(path.join(src, "node_modules", name, "package.json"), "utf8")); } catch { return null; } };
  const seen = new Set();
  const queue = Object.keys(JSON.parse(fs.readFileSync(path.join(src, "package.json"), "utf8")).dependencies ?? {});
  const missing = [];
  while (queue.length) {
    const name = queue.shift();
    if (seen.has(name)) continue;
    seen.add(name);
    const pkg = read(name);
    if (!pkg) continue;
    if (!listed.has(`/node_modules/${name}/package.json`)) missing.push(name);
    queue.push(...Object.keys(pkg.dependencies ?? {}));
  }
  return missing;
}

/** Windows, here: a clean copy of the commit beside the node_modules it keeps between runs. */
async function buildWindows() {
  const p = "[win]";
  const t0 = Date.now();
  const dir = path.join(WORK, "win");
  const src = path.join(dir, "src");
  fs.mkdirSync(src, { recursive: true });
  for (const name of fs.readdirSync(src)) if (name !== "node_modules") fs.rmSync(path.join(src, name), { recursive: true, force: true });
  execFileSync(TAR, ["-xf", archive(), "-C", src], { windowsHide: true });
  const lockHash = String(await sha256File(path.join(src, "package-lock.json")));
  const lockFile = path.join(dir, "lock.sha256");
  if (!fs.existsSync(path.join(src, "node_modules")) || (fs.existsSync(lockFile) ? fs.readFileSync(lockFile, "utf8") : "") !== lockHash) {
    console.log(`${p} npm ci (package-lock.json changed)`);
    fs.rmSync(lockFile, { force: true });
    await run("npm ci --no-audit --no-fund --loglevel=error", [], { cwd: src, prefix: p, shell: true });
    fs.writeFileSync(lockFile, lockHash);
  }
  const electron = path.join(src, "node_modules", "electron");
  const want = JSON.parse(fs.readFileSync(path.join(electron, "package.json"), "utf8")).version;
  const have = (() => { try { return fs.readFileSync(path.join(electron, "dist", "version"), "utf8").trim(); } catch { return null; } })();
  if (have !== want || !fs.existsSync(path.join(electron, "dist", "electron.exe"))) {
    console.log(`${p} fetching Electron ${want}`);
    await run("npx install-electron", [], { cwd: src, prefix: p, shell: true })
      .catch(() => run("npx install-electron", [], { cwd: src, prefix: p, shell: true, env: cleanEnv({ ELECTRON_MIRROR: "https://npmmirror.com/mirrors/electron/" }) }));
  }
  // Rojo comes with the app, so a hub installed from a release needs none of its own: the same rojo.exe this hub
  // runs (npm run prepare:rojo, the rojo-multiplex build) when there is one, else stock Rojo, pinned (scripts/fetch-rojo.mjs).
  const ownRojo = path.join(ROOT, "bin", "rojo", "rojo.exe");
  if (fs.existsSync(ownRojo)) {
    fs.mkdirSync(path.join(src, "bin", "rojo"), { recursive: true });
    fs.copyFileSync(ownRojo, path.join(src, "bin", "rojo", "rojo.exe"));
    // Which Rojo the zip carries, in the deploy log: the hub's own build depends on the checkout that builds the release.
    const said = spawnSync(ownRojo, ["--version"], { encoding: "utf8", windowsHide: true, timeout: 15_000 });
    const version = `${said.stdout ?? ""}`.trim().replace(/^rojo\s+/i, "") || "version unknown";
    console.log(`${p} [rojo] hub's rojo.exe ${version} sha256 ${(await sha256File(ownRojo)).slice(0, 12)} (${ownRojo})`);
  } else {
    await fetchRojo({ platform: "windows-x86_64", out: path.join(src, "bin", "rojo"), cache: path.join(WORK, "rojo"), log: (l) => console.log(`${p} ${l}`) });
  }
  const flags = [`-c.extraMetadata.version=${V}`, `-c.extraMetadata.buildCommit=${sha}`, "-c.extraMetadata.buildDirty=false", "-c.electronDist=node_modules/electron/dist"];
  await run(`npx electron-builder --win dir --x64 --publish never ${flags.map((f) => `"${f}"`).join(" ")}`, [], { cwd: src, prefix: p, shell: true });
  const unpacked = path.join(src, "dist", "win-unpacked");
  const asarFile = path.join(unpacked, "resources", "app.asar");
  const missing = await missingPackedModules(asarFile, src);
  if (missing.length) throw new Error(`the packed app lacks ${missing.length} module(s): ${missing.slice(0, 12).join(", ")}`);
  // The same check npm run update makes: its gateway must start from the packed app.asar (observe mode, spare ports).
  const smoke = spawnSync(path.join(unpacked, EXE_NAME), [path.join(src, "scripts", "smoke-start.mjs"), asarFile, path.join(DATA_DIR, "rules.json")], {
    cwd: src, encoding: "utf8", windowsHide: true, timeout: 90_000, env: cleanEnv({ ELECTRON_RUN_AS_NODE: "1" }),
  });
  const line = `${smoke.stdout ?? ""}`.split(/\r?\n/).find((l) => l.startsWith("SMOKE ")) ?? `no answer (exit ${smoke.status})`;
  if (!line.startsWith(`SMOKE OK ${V}`)) throw new Error(`the packed app did not start: ${line}`);
  console.log(`${p} ${line}`);
  const zip = path.join(OUT, zipName(V, "win32-x64"));
  execFileSync(TAR, ["-a", "-c", "-f", zip, "-C", unpacked, ...fs.readdirSync(unpacked)], { windowsHide: true });
  console.log(`${p} ${path.basename(zip)} ${Math.round(fs.statSync(zip).size / 1e6)} MB in ${Math.round((Date.now() - t0) / 1000)} s`);
}

/** The Mac, over the gateway's own SSH link: the commit streamed in, built there, the zip streamed back. */
async function buildMac() {
  const p = "[mac]";
  const t0 = Date.now();
  const machines = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "machines.json"), "utf8")).machines ?? [];
  const mac = macBuilder(machines, MAC_ID);
  if (!mac) throw new Error(MAC_ID ? `no machine '${MAC_ID}' in machines.json` : "no Mac reached over SSH in machines.json (name one with --mac <id>, or use --no-mac)");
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
  const zip = path.join(OUT, zipName(V, "darwin-arm64"));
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
  const builds = { "win32-x64": buildWindows, "darwin-arm64": buildMac };
  const results = await Promise.allSettled(todo.map((platform) => builds[platform]()));
  let failed = results.map((r, i) => [todo[i], r]).filter(([, r]) => r.status === "rejected");
  for (const [platform, r] of failed) console.error(`[release] ${platform} failed: ${r.reason?.message ?? r.reason}`);
  fs.rmSync(path.join(WORK, `src-${sha.slice(0, 12)}.tar`), { force: true });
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
