// Install (or update) the Roblox Agent Gateway app on another machine and
// pair it with this hub, over that machine's own SSH settings from config.json.
// The app there runs in device mode: it shows this hub's dashboard and keeps
// the machine's RAG client connected. See docs/DEVICES.md.
//
//   npm run install:device -- <machine> --pairing <device.json> [--no-build]
//   npm run install:device -- <machine> --no-pair [--no-build]
//
// Windows machines get dist/win-unpacked (from `npm run update` or `npm run
// pack`) in %LOCALAPPDATA%\Programs\Roblox Agent Gateway, with Start menu and
// Startup shortcuts. Macs build the app themselves (a Mac app cannot be built
// on Windows) into /Applications, with a login item (LaunchAgent).
// --no-build reuses the Mac's last build; --no-pair keeps the device's token.
// Pairing hands out a device token, so only the hub's own window can do it
// (lib/request-guard.js): Settings > Devices > <machine> > Pair saves the
// device.json that --pairing takes. The file is deleted once it is installed.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { backendOs } from "../lib/place-hosts.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const APP_NAME = "Roblox Agent Gateway";
const DATA_NAME = "roblox-agent-gateway";
const LAUNCH_LABEL = "com.robloxagentgateway.app";
// What a Mac needs to build the app.
const SOURCES = ["package.json", "package-lock.json", "electron", "public", "server.js", "config.json", "lib", "client", "reference"];

const args = process.argv.slice(2);
const noBuild = args.includes("--no-build");
const noPair = args.includes("--no-pair");
const pairingAt = args.indexOf("--pairing");
const pairingFile = pairingAt >= 0 ? args[pairingAt + 1] : null;
const name = args.find((arg, at) => !arg.startsWith("--") && args[at - 1] !== "--pairing");
if (!name || (pairingAt >= 0 && !pairingFile) || (!noPair && !pairingFile)) {
  console.error([
    "Usage: npm run install:device -- <machine> --pairing <device.json> [--no-build]",
    "       npm run install:device -- <machine> --no-pair [--no-build]",
    "Pair the device in the gateway window (Settings > Devices > <machine> > Pair), which saves device.json.",
  ].join("\n"));
  process.exit(1);
}

function hubConfig() {
  // The desktop app's data folder, then `npm run server`'s (data/ in the checkout).
  const files = [DATA_NAME, "studio-mcp-gateway"].map((dir) => path.join(process.env.APPDATA || "", dir, "config.json"));
  files.push(path.join(ROOT, "data", "config.json"));
  for (const file of files) {
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, "utf8"));
  }
  return JSON.parse(fs.readFileSync(path.join(ROOT, "config.json"), "utf8"));
}

const step = (message) => console.log(`\n== ${message}`);

// Run `remoteCommand` over the machine's ssh arguments. input: a Buffer, or
// a readable stream piped into it.
function ssh(machine, remoteCommand, { input = null, echo = false, timeoutMs = 30 * 60 * 1000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(machine.command, [...machine.args.slice(0, -1), remoteCommand], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => { child.kill(); reject(new Error(`ssh to ${machine.name} timed out`)); }, timeoutMs);
    child.stdout.on("data", (chunk) => { stdout += chunk; if (echo) process.stdout.write(chunk); });
    child.stderr.on("data", (chunk) => { stderr = (stderr + chunk).slice(-8000); if (echo) process.stderr.write(chunk); });
    child.stdin.on("error", () => {});
    child.once("error", (e) => { clearTimeout(timer); reject(e); });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(stdout);
      else reject(new Error(`${stderr.trim().split(/\r?\n/).filter((line) => !/CLIXML|<Objs /.test(line)).slice(-6).join("\n") || `exited with code ${code}`}`));
    });
    if (input && typeof input.pipe === "function") input.pipe(child.stdin);
    else child.stdin.end(input || undefined);
  });
}

// tar on this PC (Windows ships bsdtar), streamed into ssh.
function tarStream(cwd, entries) {
  const tar = spawn("tar", ["-czf", "-", ...entries], { cwd, windowsHide: true, stdio: ["ignore", "pipe", "inherit"] });
  return tar.stdout;
}

const powershell = (script) => `powershell -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(script, "utf16le").toString("base64")}`;
const psString = (text) => `'${String(text).replace(/'/g, "''")}'`;

// The pairing file the gateway window saved for this machine.
function pairingFromFile(file) {
  const paired = JSON.parse(fs.readFileSync(file, "utf8"));
  if (paired.device !== name) throw new Error(`${file} pairs '${paired.device}', not '${name}'.`);
  if (!paired.token || !paired.hubUrl || !Array.isArray(paired.routes)) throw new Error(`${file} is not a pairing file from the gateway window.`);
  return paired;
}

// ------------------------------------------------------------------ Windows

async function installWindows(machine, deviceJson) {
  const unpacked = path.join(ROOT, "dist", "win-unpacked");
  if (!fs.existsSync(path.join(unpacked, `${APP_NAME}.exe`))) throw new Error(`no Windows build at ${unpacked}; run npm run update (or npm run pack) first.`);

  step(`Stopping ${APP_NAME} on ${machine.name} if it runs`);
  await ssh(machine, powershell(`Get-Process -Name ${psString(APP_NAME)} -ErrorAction SilentlyContinue | Stop-Process -Force; Start-Sleep -Seconds 2; 'ok'`));

  step(`Copying the app to ${machine.name}`);
  // The SSH shell there is cmd, which hands tar its stdin as is.
  const dir = `%LOCALAPPDATA%\\Programs\\${APP_NAME}`;
  await ssh(machine, `(if exist "${dir}" rmdir /s /q "${dir}") & mkdir "${dir}" && tar -xzf - -C "${dir}"`, { input: tarStream(unpacked, ["."]) });

  step("Pairing, shortcuts and starting it");
  const script = `$ErrorActionPreference='Stop'
$app=Join-Path $env:LOCALAPPDATA ${psString(`Programs\\${APP_NAME}`)}
$exe=Join-Path $app ${psString(`${APP_NAME}.exe`)}
if(-not (Test-Path -LiteralPath $exe)){throw "the copy did not land: $exe is missing"}
${deviceJson ? `$data=Join-Path $env:APPDATA ${psString(DATA_NAME)}
New-Item -ItemType Directory -Force -Path $data | Out-Null
[IO.File]::WriteAllText((Join-Path $data 'device.json'), [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String(${psString(Buffer.from(JSON.stringify(deviceJson, null, 2)).toString("base64"))})))` : ""}
$shell=New-Object -ComObject WScript.Shell
foreach($spec in @(@([Environment]::GetFolderPath('Programs'),''),@([Environment]::GetFolderPath('Startup'),'--hidden'))){
  $lnk=$shell.CreateShortcut((Join-Path $spec[0] ${psString(`${APP_NAME}.lnk`)}))
  $lnk.TargetPath=$exe; $lnk.Arguments=$spec[1]; $lnk.WorkingDirectory=$app; $lnk.IconLocation="$exe,0"; $lnk.Description='RAG - Roblox Agent Gateway'
  $lnk.Save()
}
if(-not (Get-Process explorer -ErrorAction SilentlyContinue|?{$_.SessionId -gt 0})){'started: no (nobody is logged in; it starts at their next sign-in)';exit}
# Start it in the signed-in user's desktop session, not this SSH session.
$n='RAG-Start-'+[guid]::NewGuid().ToString('N')
$a=New-ScheduledTaskAction -Execute $exe
$u=New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive
$s=New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero)
Register-ScheduledTask -TaskName $n -Action $a -Principal $u -Settings $s -Force|Out-Null
try{Start-ScheduledTask -TaskName $n;Start-Sleep -Seconds 5}finally{Unregister-ScheduledTask -TaskName $n -Confirm:$false}
'started: yes'`;
  console.log((await ssh(machine, powershell(script))).trim());
}

// --------------------------------------------------------------------- Mac

async function installMac(machine, deviceJson) {
  const env = `export PATH="$PATH:/usr/local/bin:/opt/homebrew/bin"`;
  const build = `"$HOME/.rag/build"`;
  if (!noBuild) {
    step(`Copying the source to ${machine.name}`);
    await ssh(machine, `${env}; rm -rf ${build}/src && mkdir -p ${build}/src && tar -xzf - -C ${build}/src`, { input: tarStream(ROOT, SOURCES) });
    step(`Building the app on ${machine.name} (npm ci + electron-builder; the first run downloads Electron)`);
    // node_modules is kept between builds so later ones are quick.
    await ssh(machine, `${env}; set -e; cd ${build}/src; if [ -d ${build}/node_modules ]; then mv ${build}/node_modules node_modules; fi; npm ci --no-audit --no-fund; sh lib/recorder/build-mac-tools.sh bin/mac-tools; npx electron-builder --mac --dir --arm64 --publish never; mv node_modules ${build}/node_modules; codesign --force --deep --sign - "dist/mac-arm64/${APP_NAME}.app"; echo built`, { echo: true });
  }

  step(`Installing on ${machine.name}`);
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LAUNCH_LABEL}</string>
  <key>ProgramArguments</key><array><string>__APP__/Contents/MacOS/${APP_NAME}</string><string>--hidden</string></array>
  <key>RunAtLoad</key><true/>
  <key>ProcessType</key><string>Interactive</string>
  <key>LimitLoadToSessionType</key><string>Aqua</string>
</dict></plist>
`;
  const data = `"$HOME/Library/Application Support/${DATA_NAME}"`;
  const script = `${env}; set -e
built=${build}/src/dist/mac-arm64/"${APP_NAME}.app"
[ -d "$built" ] || { echo "no build at $built; run without --no-build" >&2; exit 1; }
# Quit the running app (it finishes cleanly), then make sure it is gone.
launchctl bootout gui/$(id -u)/${LAUNCH_LABEL} 2>/dev/null || true
osascript -e 'tell application "${APP_NAME}" to quit' >/dev/null 2>&1 || true
for i in 1 2 3 4 5 6 7 8 9 10; do pgrep -f "${APP_NAME}.app/Contents/MacOS" >/dev/null || break; sleep 1; done
pkill -f "${APP_NAME}.app/Contents/MacOS" 2>/dev/null || true
if [ -w /Applications ]; then dest="/Applications/${APP_NAME}.app"; else mkdir -p "$HOME/Applications"; dest="$HOME/Applications/${APP_NAME}.app"; fi
rm -rf "$dest"
ditto "$built" "$dest"
mkdir -p ${data}
# Signed with this Mac's own identity, so its privacy permissions survive
# updates (electron/mac/sign-app.sh; the app would do it on its first start).
sh ${build}/src/electron/mac/sign-app.sh "$dest" ${data}/signing || echo "signing failed; the app signs itself when it starts"
${deviceJson ? `printf '%s' '${Buffer.from(JSON.stringify(deviceJson, null, 2)).toString("base64")}' | base64 -D > ${data}/device.json
chmod 600 ${data}/device.json` : ""}
mkdir -p "$HOME/Library/LaunchAgents"
plist="$HOME/Library/LaunchAgents/${LAUNCH_LABEL}.plist"
printf '%s' '${Buffer.from(plist).toString("base64")}' | base64 -D | sed "s#__APP__#$dest#" > "$plist"
launchctl bootstrap gui/$(id -u) "$plist"
sleep 3
open "$dest"
echo "installed: $dest"`;
  console.log((await ssh(machine, script)).trim());
}

// -------------------------------------------------------------------- main

const config = hubConfig();
const machine = (config.backends || []).find((backend) => backend.name === name);
if (!machine) { console.error(`No machine named '${name}' in the hub's config.json.`); process.exit(1); }
if (!Array.isArray(machine.args) || machine.args.length < 2) { console.error(`'${name}' is not reached over SSH; the hub PC runs the hub itself.`); process.exit(1); }
const os = backendOs(machine, true);
if (!os) { console.error(`Cannot tell which OS '${name}' runs; set "os" on its backend in config.json.`); process.exit(1); }

try {
  let deviceJson = null;
  if (!noPair) {
    step(`Pairing ${name} with the hub`);
    const paired = pairingFromFile(pairingFile);
    deviceJson = { hubUrl: paired.hubUrl, device: name, token: paired.token, routes: paired.routes };
    console.log(`hub: ${paired.hubUrl}; routes: ${paired.routes.map((route) => route.kind).join(", ")}`);
  }
  if (os === "windows") await installWindows(machine, deviceJson);
  else await installMac(machine, deviceJson);
  // The token now lives on the device; leave no copy of it here.
  if (pairingFile) { try { fs.rmSync(pairingFile); } catch {} }

  step("Waiting for it to connect");
  const port = Number(config.port) || 4747;
  for (let i = 0; i < 60; i++) {
    const devices = await fetch(`http://127.0.0.1:${port}/api/devices`).then((r) => r.json()).catch(() => null);
    const device = devices?.devices?.find((entry) => entry.name === name);
    if (device?.state === "connected") {
      console.log(`${name} is connected via ${device.route}: app ${device.app || "?"}, client ${device.client?.version}.`);
      process.exit(0);
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  console.log(`${name} has not connected yet; check the app there (its log is desktop.log in its data folder).`);
  process.exit(2);
} catch (e) {
  console.error(`\nInstall on ${name} failed: ${e.message}`);
  process.exit(1);
}
