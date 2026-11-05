// Self-update for the app in device mode. The hub relays the newest GitHub
// release (lib/updates.js); this asks it for the version, downloads this
// platform's zip over the device port, checks its SHA-256, unpacks it, and
// hands the swap to a small detached script that waits for the app to exit,
// replaces it in place and starts it again.
const crypto = require("node:crypto");
const { execFile, spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");

const platformKey = () => `${process.platform}-${process.arch}`;

// 1.2.10 > 1.2.9; anything that is not x.y.z sorts as 0.0.0. (The hub's
// copy is in lib/updates.js, which is ESM.)
function compareVersions(a, b) {
  const parts = (value) => (/^v?(\d+)\.(\d+)\.(\d+)/.exec(String(value || "")) || [0, 0, 0, 0]).slice(1).map(Number);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i] ? 1 : -1;
  return 0;
}

const run = (command, args) => new Promise((resolve, reject) => {
  execFile(command, args, { windowsHide: true, timeout: 5 * 60 * 1000 }, (error, stdout, stderr) => {
    if (error) reject(new Error(String(stderr || error.message).trim()));
    else resolve(String(stdout));
  });
});

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    fs.createReadStream(file).on("error", reject).on("data", (chunk) => hash.update(chunk)).on("end", () => resolve(hash.digest("hex")));
  });
}

// What gets replaced: the .app bundle on a Mac, the app folder on Windows.
function installTarget(execPath = process.execPath, platform = process.platform) {
  if (platform === "darwin") {
    const bundle = execPath.split("/Contents/MacOS/")[0];
    return bundle.endsWith(".app") ? bundle : null;
  }
  return path.dirname(execPath);
}

// The unpacked new app inside staging: the .app bundle, or the folder that
// holds the exe.
function findUnpacked(staging, exeName, platform = process.platform) {
  const entries = fs.readdirSync(staging);
  if (platform === "darwin") {
    const bundle = entries.find((name) => name.endsWith(".app"));
    return bundle ? path.join(staging, bundle) : null;
  }
  if (entries.includes(exeName)) return staging;
  for (const name of entries) {
    if (fs.existsSync(path.join(staging, name, exeName))) return path.join(staging, name);
  }
  return null;
}

const shQuote = (text) => `'${String(text).replace(/'/g, `'\\''`)}'`;
const psQuote = (text) => `'${String(text).replace(/'/g, "''")}'`;

// The script that swaps the app once this process (pid) has exited. sign: on
// a Mac, { script, dir } to sign the new app with the Mac's own identity
// before it opens (electron/mac-signing.cjs), so its permissions carry over.
function swapScript({ platform, pid, unpacked, target, exe, log, sign = null }) {
  if (platform === "darwin") {
    const signing = sign ? `  sh ${shQuote(sign.script)} ${shQuote(target)} ${shQuote(sign.dir)} || echo "[$(date)] signing failed; the app signs itself when it starts"
` : "";
    return `#!/bin/sh
exec >>${shQuote(log)} 2>&1
echo "[$(date)] waiting for pid ${pid} to exit"
while kill -0 ${pid} 2>/dev/null; do sleep 0.5; done
old=${shQuote(`${target}.old`)}
rm -rf "$old"
if mv ${shQuote(target)} "$old" && ditto ${shQuote(unpacked)} ${shQuote(target)}; then
  rm -rf "$old"
  echo "[$(date)] updated ${target}"
${signing}else
  echo "[$(date)] update failed; putting the old app back"
  rm -rf ${shQuote(target)}
  mv "$old" ${shQuote(target)}
fi
open ${shQuote(target)}
`;
  }
  return `$ErrorActionPreference='Continue'
Start-Transcript -Append -LiteralPath ${psQuote(log)} | Out-Null
while (Get-Process -Id ${pid} -ErrorAction SilentlyContinue) { Start-Sleep -Milliseconds 500 }
Start-Sleep -Seconds 1
robocopy ${psQuote(unpacked)} ${psQuote(target)} /MIR /R:5 /W:2 /NFL /NDL /NJH /NP | Out-Null
"robocopy exit code $LASTEXITCODE"
Start-Process -FilePath ${psQuote(exe)} -WorkingDirectory ${psQuote(target)}
Stop-Transcript | Out-Null
`;
}

// Starts the swap script so that it outlives this process. On Windows a
// detached powershell.exe (no console) exits 0 without running its script, so
// a normal one hands the script to a Start-Process'd powershell and exits.
function startSwap(script) {
  if (process.platform === "darwin") {
    spawn("/bin/sh", [script], { detached: true, stdio: "ignore" }).unref();
    return Promise.resolve();
  }
  const relay = `Start-Process -FilePath powershell.exe -WindowStyle Hidden -ArgumentList '-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',${psQuote(`"${script}"`)}`;
  return run("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", relay]);
}

// options: app (Electron), hubOrigin (or a function returning the current one), token, dataRoot, log(line),
// quit() (quits the app cleanly), onUpdate({ version }) (tells the user).
function createUpdater({ app, hubOrigin, token, dataRoot, log = () => {}, quit, onUpdate = () => {}, signApp = null }) {
  const dir = path.join(dataRoot, "updates");
  let busy = false;
  let timers = [];
  const headers = { authorization: `Bearer ${token}` };
  const origin = () => (typeof hubOrigin === "function" ? hubOrigin() : hubOrigin);

  async function check() {
    if (busy || !app.isPackaged) return null;
    busy = true;
    try {
      const response = await fetch(`${origin()}/api/updates`, { headers, signal: AbortSignal.timeout(15000) });
      if (!response.ok) return null;
      const latest = (await response.json()).latest;
      if (!latest || compareVersions(latest.version, app.getVersion()) <= 0) return null;
      const asset = latest.assets.find((entry) => entry.platform === platformKey());
      if (!asset) return null;
      const target = installTarget();
      if (!target) { log(`update ${latest.version}: cannot tell where this app is installed (${process.execPath})`); return null; }
      log(`update ${latest.version} available (this is ${app.getVersion()}); downloading ${asset.name}`);

      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, asset.name);
      if (!fs.existsSync(file) || (await sha256File(file)) !== asset.sha256) {
        const download = await fetch(`${origin()}/api/updates/download/${encodeURIComponent(asset.name)}`, { headers, signal: AbortSignal.timeout(30 * 60 * 1000) });
        if (!download.ok || !download.body) throw new Error(`download failed (HTTP ${download.status})`);
        await pipeline(Readable.fromWeb(download.body), fs.createWriteStream(`${file}.tmp`));
        fs.renameSync(`${file}.tmp`, file);
        const hash = await sha256File(file);
        if (hash !== asset.sha256) { fs.rmSync(file, { force: true }); throw new Error(`${asset.name} does not match its SHA-256`); }
      }

      const staging = path.join(dir, `staging-${latest.version}`);
      fs.rmSync(staging, { recursive: true, force: true });
      fs.mkdirSync(staging, { recursive: true });
      if (process.platform === "darwin") await run("ditto", ["-x", "-k", file, staging]);
      else await run("tar", ["-xf", file, "-C", staging]);
      const exeName = path.basename(process.execPath);
      const unpacked = findUnpacked(staging, exeName);
      if (!unpacked) throw new Error(`${asset.name} does not hold the app`);

      const logFile = path.join(dir, "update.log");
      const script = path.join(dir, process.platform === "darwin" ? "swap.sh" : "swap.ps1");
      fs.writeFileSync(script, swapScript({ platform: process.platform, pid: process.pid, unpacked, target, exe: path.join(target, exeName), log: logFile, sign: signApp }), { mode: 0o755 });
      await startSwap(script);
      log(`installing ${latest.version}: the app restarts by itself`);
      onUpdate({ version: latest.version });
      await quit();
      return latest.version;
    } catch (e) {
      log(`update check failed: ${e.message}`);
      return null;
    } finally {
      busy = false;
    }
  }

  return {
    check,
    // First check soon after start, then every intervalMinutes.
    start(intervalMinutes = 15) {
      timers.push(setTimeout(() => void check(), 60 * 1000));
      timers.push(setInterval(() => void check(), intervalMinutes * 60 * 1000));
    },
    stop() { for (const timer of timers) clearTimeout(timer); timers = []; },
  };
}

module.exports = { createUpdater, compareVersions, installTarget, findUnpacked, swapScript, startSwap, platformKey };
